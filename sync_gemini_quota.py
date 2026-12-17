#!/usr/bin/env python3
"""Sync the Gemini chat subscription quota into the Übersicht cache."""

import argparse
from datetime import datetime, timezone
from decimal import Decimal, ROUND_HALF_UP
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
from tempfile import NamedTemporaryFile
from zoneinfo import ZoneInfo


CACHE = Path.home() / "Library/Application Support/Übersicht/gemini-quota.json"
LOCAL_TIME = ZoneInfo("Asia/Shanghai")


def codexbar_path():
    """Pick the newest installed CodexBarCLI-<version> directory, so upgrades need no edits."""
    root = CACHE.parent
    found = []
    for candidate in root.glob("CodexBarCLI-*/CodexBarCLI"):
        parts = candidate.parent.name.replace("CodexBarCLI-", "").split(".")
        if all(p.isdigit() for p in parts):
            found.append((tuple(int(p) for p in parts), candidate))
    if found:
        return max(found)[1]
    return shutil.which("codexbar") or shutil.which("CodexBarCLI") or "codexbar"


CODEXBAR = codexbar_path()


class SyncError(Exception):
    pass


def failure_reason(result):
    # Never forward raw CLI diagnostics. They may identify an account or session.
    message = (result.stdout + "\n" + result.stderr).casefold()
    if "unknown" in message and ("source" in message or "argument" in message):
        return "CodexBar does not support the requested Gemini web source or CLI options."
    if "keychain" in message or "safe storage" in message:
        return "CodexBar could not access the browser session through macOS Keychain."
    if any(s in message for s in ("no google session", "no browser session", "signed out", "sign in", "session cookie", "unauthorized")):
        return "CodexBar found no usable signed-in Google browser session for Gemini."
    if any(s in message for s in ("/sorry", "captcha", "verification challenge")):
        return "Google requires browser verification before Gemini usage can be checked."
    if any(s in message for s in ("timed out", "network", "connection", "internet", "dns")):
        return "CodexBar could not reach Gemini or the request timed out."
    if any(s in message for s in ("usage response changed", "field does not exist", "validation_error", "parse")):
        return "Google changed the Gemini usage response and this CodexBar build cannot parse it yet. Waiting for a CodexBar release that updates the Gemini app query."
    if any(s in message for s in ("validation", "query rejected", "graphql", "persisted query")):
        return "Google rejected the Gemini usage query. Check the installed CodexBar version."
    return f"Gemini web query failed (CodexBar exit code {result.returncode})."


def load_usage():
    result = subprocess.run(
        [CODEXBAR, "usage", "--provider", "gemini", "--source", "web", "--format", "json", "--pretty"],
        capture_output=True, text=True, timeout=70, check=False,
    )
    if result.returncode:
        raise SyncError(failure_reason(result))
    try:
        payload = json.loads(result.stdout)
    except ValueError:
        raise SyncError("CodexBar did not return valid JSON.") from None
    rows = payload if isinstance(payload, list) else [payload]
    matches = [row for row in rows if isinstance(row, dict) and row.get("provider") == "gemini"]
    if len(matches) != 1:
        raise SyncError("Expected exactly one Gemini result from CodexBar.")
    row = matches[0]
    if row.get("error"):
        raise SyncError(failure_reason(result))
    source = str(row.get("source") or "").strip().casefold()
    if source not in {"web", "gemini-web", "gemini app"}:
        raise SyncError("CodexBar did not identify this result as the Gemini App web source.")
    if not isinstance(row.get("usage"), dict):
        raise SyncError(failure_reason(result))
    return row["usage"]


def convert(usage):
    output = {}
    evidence = {}
    for slot, name, minutes in (("primary", "hourly", 300), ("secondary", "weekly", 10080)):
        window = usage.get(slot)
        if not isinstance(window, dict) or window.get("windowMinutes") != minutes:
            raise SyncError(f"Gemini web did not report the expected {minutes}-minute {slot} window.")
        used = window.get("usedPercent")
        if type(used) not in (int, float) or not 0 <= used <= 100:
            raise SyncError(f"Gemini web reported an invalid used percentage for the {slot} window.")
        raw_reset = window.get("resetsAt")
        try:
            reset = datetime.fromisoformat(raw_reset.replace("Z", "+00:00"))
            if reset.tzinfo is None:
                raise ValueError
            reset = reset.astimezone(LOCAL_TIME)
        except (AttributeError, ValueError, OverflowError):
            raise SyncError(f"Gemini web did not report a valid reset time for the {slot} window.") from None
        clock = reset.strftime("%H:%M")
        used_integer = int(Decimal(str(used)).quantize(Decimal("1"), rounding=ROUND_HALF_UP))
        output[name] = {
            "remaining_percent": 100 - used_integer,
            "reset": clock if name == "hourly" else f"{reset.month}.{reset.day} 重置",
            "reset_detail": clock if name == "hourly" else f"{reset.month}月{reset.day}日{clock}",
        }
        evidence[name] = {"used_percent": used, "window_minutes": minutes, "reset_from_codexbar": raw_reset}
    output = {"updated_at": datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z"), **output}
    return output, evidence


def write_cache(snapshot):
    temp = None
    try:
        with NamedTemporaryFile(mode="w", encoding="utf-8", dir=CACHE.parent, prefix=".gemini-quota-", delete=False) as handle:
            temp = Path(handle.name)
            json.dump(snapshot, handle, ensure_ascii=False, separators=(",", ":"))
            handle.write("\n")
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(temp, CACHE)
    finally:
        if temp is not None:
            temp.unlink(missing_ok=True)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--check", action="store_true", help="Compare raw quota fields and conversion without modifying the cache")
    args = parser.parse_args()
    try:
        snapshot, evidence = convert(load_usage())
        if args.check:
            print(json.dumps({"codexbar": evidence, "converted": snapshot}, ensure_ascii=False))
        else:
            write_cache(snapshot)
            print(json.dumps(snapshot, ensure_ascii=False), flush=True)
        return 0
    except SyncError as error:
        detail = str(error)
    except subprocess.TimeoutExpired:
        detail = "CodexBar Gemini web query timed out after 70 seconds."
    except OSError as error:
        detail = f"Local command or cache I/O failed (errno {error.errno})."
    print(f"{datetime.now(LOCAL_TIME).isoformat(timespec='seconds')} Gemini quota sync: {detail} Cache preserved.", file=sys.stderr)
    return 1


if __name__ == "__main__":
    sys.exit(main())
