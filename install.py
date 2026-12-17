"""Install for the current macOS user; no sudo required."""
from pathlib import Path
import argparse
import os
import plistlib
import shutil
import subprocess
import sys

src = Path(__file__).resolve().parent
root = Path.home() / "Library/Application Support/Übersicht"
agents = Path.home() / "Library/LaunchAgents"
domain = f"gui/{os.getuid()}"
parser = argparse.ArgumentParser()
parser.add_argument("--dry-run", action="store_true")
args = parser.parse_args()
node = shutil.which("node")
if not node or sys.version_info < (3, 9):
    sys.exit("需要 Node.js 和 Python 3.9+")
jobs = []
for provider, runtime, script, interval in [
    ("codex", node, "sync_codex.mjs", 60),
    ("gemini", sys.executable, "sync_gemini_quota.py", 300),
]:
    label = "io.github.huangash.ai-quota." + provider
    plist = agents / (label + ".plist")
    config = dict(Label=label, RunAtLoad=True, StartInterval=interval,
                  ProgramArguments=[runtime, str(root / script)],
                  EnvironmentVariables={"PATH": "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"},
                  StandardErrorPath=str(root / (provider + "-sync.err")))
    jobs.append((plist, plistlib.dumps(config), label))
    print(label, interval, "s")
if args.dry_run:
    sys.exit(0)
agents.mkdir(parents=True, exist_ok=True)
(root / "widgets").mkdir(parents=True, exist_ok=True)
for script in ("sync_codex.mjs", "sync_gemini_quota.py", "widgets/ai-quota.jsx"):
    shutil.copyfile(src / Path(script).name, root / script)
for plist, content, label in jobs:
    if subprocess.run(["launchctl", "print", domain + "/" + label],
                      stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL).returncode == 0:
        subprocess.run(["launchctl", "bootout", domain + "/" + label], check=True)
    plist.write_bytes(content)
    subprocess.run(["launchctl", "bootstrap", domain, str(plist)], check=True)
