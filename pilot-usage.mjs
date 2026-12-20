import {spawnCli} from "./cli-launch.mjs";
import { execFile, spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const maxAge = { codex: 2 * 60_000, claude: 15 * 60_000 };
const execFileAsync = promisify(execFile);
const claudeUsageTool = fileURLToPath(new URL("./tools/claude-usage.py", import.meta.url));
export const claudeSetupTokenReason = "Das Setup-Token liefert über /usage keine Abo-Limits. Der Wert kommt mit dem nächsten Claude-Lauf.";
const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function resetTime(value) {
  return Number.isFinite(value) && value > 0 && value <= 8.64e12 ? value * 1000 : null;
}

function windowLabel(minutes) {
  if (minutes === 300) return "5 Stunden";
  if (minutes === 10080) return "7 Tage";
  if (Number.isFinite(minutes) && minutes > 0) return `${minutes} Minuten`;
  return "Kontingent";
}

export function codexUsageWindows(response, now = Date.now()) {
  const limits = response?.rateLimitsByLimitId || {};
  const account = response?.rateLimits;
  const buckets = Object.entries(limits);
  const accountId = account?.limitId || "codex";
  if (account && !Object.hasOwn(limits, accountId)) buckets.push([accountId, account]);
  return buckets.flatMap(([bucket, snapshot]) => ["primary", "secondary"].flatMap(key => {
    const window = snapshot?.[key];
    if (!window || !Number.isFinite(window.usedPercent) || window.usedPercent < 0 || window.usedPercent > 100) return [];
    return [{
      bucket, general: bucket === "codex" || bucket === accountId,
      label: windowLabel(window.windowDurationMins), remaining: Math.round(100 - window.usedPercent),
      resetsAt: resetTime(window.resetsAt), observedAt: now
    }];
  }));
}

export function readCodexRateLimits(bin, env) {
  return new Promise(resolve => {
    let child;
    try { child=spawnCli(bin, ["app-server", "--listen", "stdio://"], { env, stdio: ["pipe", "pipe", "ignore"] }); } catch { resolve(null); return; }
    const output = createInterface({ input: child.stdout });
    let completed = false;
    function finish(value) {
      if (completed) return;
      completed = true;
      clearTimeout(timeout);
      output.close();
      child.stdin.destroy();
      child.kill();
      resolve(value);
    }
    const timeout = setTimeout(() => finish(null), 8000);
    const send = rpc => child.stdin.write(JSON.stringify(rpc) + "\n");
    child.once("error", () => finish(null));
    child.once("close", () => finish(null));
    child.stdin.on("error", () => finish(null));
    output.on("line", line => {
      let event;
      try { event = JSON.parse(line); } catch { return; }
      if (event.id === 1) {
        if (event.error || !event.result) return finish(null);
        send({ method: "initialized" });
        send({ id: 2, method: "account/rateLimits/read" });
      }
      if (event.id === 2) finish(event.error ? null : event.result);
    });
    send({ id: 1, method: "initialize", params: { clientInfo: { name: "agent_control_center", title: "Agent Control Center", version: "0.1.0" } } });
  });
}

export function claudeUsageFromTerminal(output, now = Date.now()) {
  const windows = [["five_hour", /Current\s*session/i], ["seven_day", /Current\s*week\s*\(\s*all\s*models\s*\)/i]];
  const date = new Date(now);
  return windows.flatMap(([rateLimitType, heading]) => {
    const index = output.search(heading);
    if (index < 0) return [];
    const header = heading.exec(output.slice(index))[0];
    const body = output.slice(index + header.length, index + header.length + 380).split(/Current\s*(?:session|week)/i, 1)[0];
    const percent = /\b(\d{1,3})\s*%\s*used/i.exec(body);
    if (!percent || Number(percent[1]) > 100) return [];
    const time = /R?e?sets\s*(?:(\w{3})\s*(\d{1,2})\s*at\s*)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)\s*\((?:Etc\/)?UTC\)/i.exec(body);
    let resetsAt;
    if (time) {
      const [, month, day, hour, minute = "0", meridiem] = time;
      const monthIndex = month ? months.findIndex(label => label.toLowerCase() === month.toLowerCase()) : date.getUTCMonth();
      if (monthIndex >= 0 && +hour > 0 && +hour <= 12 && +minute < 60 && (!day || +day >= 1 && +day <= 31)) {
        const hour24 = +hour % 12 + (meridiem.toLowerCase() === "pm" ? 12 : 0);
        let next = Date.UTC(date.getUTCFullYear(), monthIndex, day ? +day : date.getUTCDate(), hour24, +minute);
        if (next <= now) next = month ? Date.UTC(date.getUTCFullYear() + 1, monthIndex, +day, hour24, +minute) : next + 86_400_000;
        if (next - now <= 8 * 86_400_000) resetsAt = next / 1000;
      }
    }
    const utilization = Number(percent[1]) / 100;
    return [{ rateLimitType, status: utilization === 1 ? "rejected" : "allowed", utilization, resetsAt }];
  });
}

export async function readClaudeTerminalUsage(bin, env) {
  if (process.platform !== "darwin") return [];
  const { stdout } = await execFileAsync("/usr/bin/python3", [claudeUsageTool, bin], { env, timeout: 10_000, maxBuffer: 150_000 });
  return claudeUsageFromTerminal(stdout);
}

// Claude Code reports every window in unifiedWindows; older versions put one utilization on the event itself.
function claudeLimitWindows(model, info) {
  const unified = Object.entries(info?.unifiedWindows || {}).flatMap(([rateLimitType, window]) => {
    if (!window || typeof window !== "object") return [];
    const family = /^seven_day_(\w+)$/.exec(rateLimitType)?.[1];
    if (family ? !String(model || "").toLowerCase().includes(family) : !/^(five_hour|seven_day)$/.test(rateLimitType)) return [];
    return [{ status: "allowed", ...window, rateLimitType }];
  });
  if (!unified.length) return [info];
  const own = unified.find(window => window.rateLimitType === info.rateLimitType);
  if (own) {
    own.status = info.status;
    own.utilization ??= info.utilization;
    own.resetsAt ??= info.resetsAt;
  } else if (info.rateLimitType || info.status === "rejected") unified.unshift(info);
  return unified;
}

export function createPilotUsage(readCodex, now = Date.now, { initialClaude = [], onClaudeChange, readClaude } = {}) {
  let codex = [];
  let queriedAt = -Infinity;
  let refreshing;
  let claudeQueriedAt = -Infinity;
  let refreshingClaude;
  let claudeReason = null;
  const cached = Array.isArray(initialClaude) ? initialClaude : [];
  const claude = new Map(cached.filter(window => window &&
    typeof window.bucket === "string" && typeof window.label === "string" &&
    (window.model === null || typeof window.model === "string") &&
    (window.remaining === null || Number.isFinite(window.remaining) && window.remaining >= 0 && window.remaining <= 100) &&
    (window.resetsAt === null || Number.isFinite(window.resetsAt)) &&
    Number.isFinite(window.observedAt) && window.observedAt <= now()).map(window => [window.bucket, window]));

  function recordClaude(model, info) {
    let changed = false;
    for (const window of claudeLimitWindows(model, info)) changed = recordClaudeWindow(model, window) || changed;
    if (changed) onClaudeChange?.([...claude.values()]);
  }

  function recordClaudeWindow(model, info) {
    if (!["allowed", "allowed_warning", "rejected"].includes(info?.status)) return false;
    const type = typeof info.rateLimitType === "string" ? info.rateLimitType : "";
    const typed = /^(five_hour|seven_day)$/i.test(type);
    const bucket = typed ? type.toLowerCase() : `${model || "claude"}:${type || "session"}`;
    const reset = resetTime(info.resetsAt);
    const remaining = info.status === "rejected" ? 0
      : Number.isFinite(info.utilization) && info.utilization >= 0 && info.utilization <= 1
        ? Math.round((1 - info.utilization) * 100) : null;
    const previous = claude.get(bucket);
    if (remaining === null && previous?.remaining > 0 && (!reset || previous.resetsAt === reset) &&
      (previous.resetsAt ? previous.resetsAt > now() : now() - previous.observedAt <= maxAge.claude)) return false;
    const label = /^five_hour/.test(type) ? "5 Stunden" : /^seven_day/.test(type) ? "7 Tage" : "Letzte Limitmeldung";
    const resetsAt = reset || (previous?.resetsAt > now() ? previous.resetsAt : null);
    claude.set(bucket, { bucket, model: typed ? null : model || null, label, remaining, resetsAt, observedAt: now() });
    return true;
  }

  async function read() {
    if (!refreshing && now() - queriedAt >= 60_000) {
      queriedAt = now();
      refreshing = Promise.resolve().then(readCodex).then(value => {
        if (value) codex = codexUsageWindows(value, now());
      }).catch(() => {}).finally(() => { refreshing = null; });
    }
    if (readClaude && !refreshingClaude && now() - claudeQueriedAt >= 3 * 60_000) {
      claudeQueriedAt = now();
      refreshingClaude = Promise.resolve().then(readClaude).then(result => {
        const windows = Array.isArray(result) ? result : result?.windows || [];
        for (const window of windows) recordClaude(null, window);
        claudeReason = result?.reason || (windows.length ? null : "Claude Code hat über /usage keine Abo-Limits angezeigt.");
      }).catch(error => {
        claudeReason = error?.failure?.message || "Der Claude-Verbrauch konnte nicht abgerufen werden.";
      }).finally(() => { refreshingClaude = null; });
    }
    await Promise.all([refreshing, refreshingClaude]);
    const timestamp = now();
    const fresh = (window, provider) => {
      if (window.resetsAt && window.resetsAt <= timestamp) return false;
      // A Claude measurement stays visible with its age until its window resets.
      if (provider === "claude" && window.resetsAt) return true;
      return timestamp - window.observedAt <= maxAge[provider];
    };
    for (const [bucket, window] of claude) if (!fresh(window, "claude")) claude.delete(bucket);
    const complete = ["five_hour", "seven_day"].every(bucket => Number.isFinite(claude.get(bucket)?.remaining));
    return { codex: codex.filter(window => fresh(window, "codex")), claude: [...claude.values()],
      claudeReason: complete ? null : claudeReason || "Der Wert kommt mit dem nächsten Claude-Lauf." };
  }

  return { read, recordClaude };
}
