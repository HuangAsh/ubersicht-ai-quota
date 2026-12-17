import { spawn } from "node:child_process";
import { existsSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const home = homedir();
const outputPath = join(home, ".codex-quota.json");
const codexCandidates = [
  process.env.CODEX_BIN,
  join(home, ".local/bin/codex"),
  "/Applications/Codex.app/Contents/Resources/codex",
  "/opt/homebrew/bin/codex",
  "/usr/local/bin/codex",
].filter(Boolean);

const codex = codexCandidates.find((path) => existsSync(path));
if (!codex) throw new Error("找不到 Codex CLI");

const child = spawn(codex, ["app-server"], {
  env: {
    ...process.env,
    LOG_FORMAT: "json",
    RUST_LOG: "warn",
    CODEX_INTERNAL_ORIGINATOR_OVERRIDE: "Übersicht quota widget",
    CODEX_SQLITE_HOME: join(home, ".codex/sqlite"),
  },
  stdio: ["pipe", "pipe", "pipe"],
});

let buffer = "";

const pending = new Map();

child.stderr.resume();

child.stdout.on("data", (chunk) => {
  buffer += chunk.toString("utf8");
  for (;;) {
    const newline = buffer.indexOf("\n");
    if (newline < 0) break;
    const line = buffer.slice(0, newline).trim();
    buffer = buffer.slice(newline + 1);
    if (!line) continue;
    try {
      const message = JSON.parse(line);
      const settle = pending.get(message.id);
      if (settle) {
        pending.delete(message.id);
        settle(message);
      }
    } catch {
      // Ignore non-protocol output and keep waiting for the JSON response.
    }
  }
});

function request(method, params, id) {
  child.stdin.write(`${JSON.stringify({ id, method, params })}\n`);
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      pending.delete(id);
      reject(new Error(`${method} 超时`));
    }, 20_000);
    pending.set(id, (message) => {
      clearTimeout(timeout);
      if (message.error) reject(new Error(`${method} failed`));
      else resolve(message.result);
    });
  });
}

function resetTime(epochSeconds) {
  if (!Number.isFinite(epochSeconds)) return "--:--";
  return new Intl.DateTimeFormat("zh-CN", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(new Date(epochSeconds * 1000));
}

function resetDate(epochSeconds) {
  if (!Number.isFinite(epochSeconds)) return "--";
  const date = new Date(epochSeconds * 1000);
  return `${date.getMonth() + 1}.${date.getDate()} 重置`;
}

function windowData(window, resetFormatter) {
  const used = Number(window?.usedPercent);
  const resetsAt = Number(window?.resetsAt);
  return {
    remaining_percent: Number.isFinite(used) ? Math.max(0, Math.min(100, 100 - used)) : -1,
    reset: resetFormatter(resetsAt),
  };
}

function windowForDuration(snapshot, minimumMinutes, maximumMinutes) {
  return [snapshot?.primary, snapshot?.secondary].find((window) => {
    const minutes = Number(window?.windowDurationMins);
    return minutes >= minimumMinutes && minutes <= maximumMinutes;
  }) ?? null;
}

try {
  await request(
    "initialize",
    {
      clientInfo: {
        name: "ai-quota-updater",
        title: "Übersicht Codex Quota Updater",
        version: "1.0.0",
      },
      capabilities: { experimentalApi: true, optOutNotificationMethods: [] },
    },
    "initialize",
  );

  const result = await request("account/rateLimits/read", null, "rate-limits");
  const snapshot = result.rateLimitsByLimitId?.codex ?? result.rateLimits;
  const fiveHour = windowData(windowForDuration(snapshot, 240, 360), resetTime);
  const weekly = windowData(windowForDuration(snapshot, 10_000, Number.POSITIVE_INFINITY), resetDate);
  const data = {
    hourly: { label: "5小时", remaining_percent: fiveHour.remaining_percent, reset_time: fiveHour.reset },
    weekly: { label: "本周", remaining_percent: weekly.remaining_percent, reset_date: weekly.reset },
    updated_at: new Date().toISOString(),
  };

  const temporaryPath = `${outputPath}.tmp`;
  writeFileSync(temporaryPath, `${JSON.stringify(data)}\n`, { mode: 0o600 });
  renameSync(temporaryPath, outputPath);
  console.log(`Codex 额度已更新：5小时 ${fiveHour.remaining_percent}%｜本周 ${weekly.remaining_percent}%`);
} finally {
  child.kill();
}
