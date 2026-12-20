import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { pilotClaudeUsage } from "../pilot.mjs";
import { claudeUsageFromTerminal, createPilotUsage, readCodexRateLimits } from "../pilot-usage.mjs";

const limit = { limitId: "codex",
  primary: { usedPercent: 41, windowDurationMins: 300, resetsAt: 1800 },
  secondary: { usedPercent: 65, windowDurationMins: 10080, resetsAt: 3500 } };

test("usage snapshots share account windows, keep unknown values and expire after reset", async () => {
  let now = 1_000_000;
  let requests = 0;
  const usage = createPilotUsage(async () => { requests++; return { rateLimits: limit, rateLimitsByLimitId: { codex: limit } }; }, () => now);
  usage.recordClaude("sonnet", { status: "allowed_warning", utilization: 0.41, rateLimitType: "five_hour", resetsAt: 1800 });
  usage.recordClaude("sonnet", { status: "allowed", rateLimitType: "seven_day_sonnet" });
  usage.recordClaude("opus", { status: "rejected", resetsAt: 4000 });
  const [snapshot] = await Promise.all([usage.read(), usage.read()]);
  assert.equal(requests, 1);
  assert.deepEqual(snapshot.codex.map(window => [window.label, window.remaining]), [["5 Stunden", 59], ["7 Tage", 35]]);
  assert.ok(snapshot.codex.every(window => window.general));
  assert.deepEqual(snapshot.claude.map(window => [window.model, window.remaining]), [[null, 59], ["sonnet", null], ["opus", 0]]);
  now += 1_000;
  usage.recordClaude("sonnet", { status: "allowed", rateLimitType: "five_hour", resetsAt: 1800 });
  assert.deepEqual((await usage.read()).claude[0], snapshot.claude[0], "a missing percentage does not overwrite the measurement");
  usage.recordClaude("sonnet", { status: "allowed", rateLimitType: "five_hour" });
  assert.deepEqual((await usage.read()).claude[0], snapshot.claude[0], "a status without a percentage or reset does not overwrite or refresh the measurement");
  now = 1_801_000;
  const expired = await usage.read();
  assert.equal(requests, 2);
  assert.deepEqual(expired.codex.map(window => window.remaining), [35]);
  assert.deepEqual(expired.claude.map(window => window.remaining), [null, 0]);
  now = 4_001_000;
  assert.deepEqual((await usage.read()).claude, []);
});

test("Codex usage uses only the read-only app-server RPC", {skip:process.platform==="win32" && "POSIX executable fixture"}, async () => {
  const temp = await mkdtemp(path.join(tmpdir(), "acc-usage-"));
  try {
    const cli = path.join(temp, "codex");
    await writeFile(cli, `#!${process.execPath}
const readline = require("node:readline");
const seen = [];
readline.createInterface({input:process.stdin}).on("line", line => {
  const rpc = JSON.parse(line);
  seen.push(rpc.method);
  if (rpc.method === "initialize") console.log(JSON.stringify({ id:rpc.id, result:{} }));
  if (rpc.method === "account/rateLimits/read") console.log(JSON.stringify({ id:rpc.id, result:{ seen } }));
});
`, { mode: 0o755 });
    const data = await readCodexRateLimits(cli, process.env);
    assert.deepEqual(data.seen, ["initialize", "initialized", "account/rateLimits/read"]);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});

test("Claude's native usage is shared, refreshes on a timer and reports both reset windows", async () => {
  let now = Date.parse("2026-12-03T07:00:00Z");
  let reads = 0;
  const nativeScreen = "Current session\r█████ 19% used\rResets10:40am(UTC)\rCurrentweek(allmodels)\r█████54%used\rResets Dec 4 at 10pm (UTC)\rCurrent week (Sonnet only)\r90% used";
  const usage = createPilotUsage(async () => null, () => now, { readClaude: async () => {
    reads++;
    return claudeUsageFromTerminal(nativeScreen, now);
  } });
  const [snapshot] = await Promise.all([usage.read(), usage.read()]);
  assert.equal(reads, 1);
  assert.deepEqual(snapshot.claude.map(({ label, model, remaining, resetsAt }) => [label, model, remaining, resetsAt]), [
    ["5 Stunden", null, 81, Date.parse("2026-12-03T10:40:00Z")],
    ["7 Tage", null, 46, Date.parse("2026-12-04T22:00:00Z")]
  ]);
  now += 60_000;
  await usage.read();
  assert.equal(reads, 1);
  now += 120_000;
  await usage.read();
  assert.equal(reads, 2);
  assert.deepEqual(claudeUsageFromTerminal("Disconnected · 23% used", now), []);
});

test("a shared Claude limit survives a service restart and clears at the reported reset", async () => {
  let now = 1_000_000;
  const reset = 3_000;
  let latest;
  const current = createPilotUsage(async () => null, () => now, { onClaudeChange: windows => { latest = windows; } });
  current.recordClaude("sonnet", { status: "rejected", rateLimitType: "five_hour", resetsAt: reset });
  const reopened = createPilotUsage(async () => null, () => now, { initialClaude: JSON.parse(JSON.stringify(latest)) });
  now += 1_500_000;
  const { claude } = await reopened.read();
  assert.equal(claude.length, 1);
  assert.equal(claude[0].model, null);
  assert.equal(claude[0].remaining, 0);
  assert.equal(claude[0].label, "5 Stunden");
  now = reset * 1000;
  assert.deepEqual((await reopened.read()).claude, []);
});

// Shape observed from Claude Code 2.1.340 with a setup-token; reset times are epoch seconds.
const streamedLimit = { status: "allowed", resetsAt: 1797770400, rateLimitType: "five_hour", overageStatus: "rejected",
  overageDisabledReason: "org_level_disabled", isUsingOverage: false, unifiedWindows: {
    five_hour: { utilization: 0.19, resetsAt: 1797770400, status: "allowed" },
    seven_day: { utilization: 0.16, resetsAt: 1798236000, status: "allowed" } } };
const streamedAt = Date.parse("2026-12-20T11:13:50Z");

test("a streamed Claude event fills both windows and keeps each value until its own reset", async () => {
  let now = streamedAt;
  let saves = 0;
  const usage = createPilotUsage(async () => null, () => now, { onClaudeChange: () => { saves++; } });
  usage.recordClaude("claude-sonnet-5-5", streamedLimit);
  assert.equal(saves, 1, "one event is stored once");
  const first = await usage.read();
  assert.deepEqual(first.claude, [
    { bucket: "five_hour", model: null, label: "5 Stunden", remaining: 81, resetsAt: 1797770400000, observedAt: streamedAt },
    { bucket: "seven_day", model: null, label: "7 Tage", remaining: 84, resetsAt: 1798236000000, observedAt: streamedAt }
  ]);
  assert.equal(first.claudeReason, null);
  now += 60 * 60_000;
  usage.recordClaude("claude-sonnet-5-5", { status: "allowed", rateLimitType: "five_hour", resetsAt: 1797770400 });
  assert.deepEqual((await usage.read()).claude, first.claude, "an event without a percentage keeps the older measurement and its time");
  now = 1797770400000;
  const later = await usage.read();
  assert.deepEqual(later.claude.map(window => window.bucket), ["seven_day"]);
  assert.match(later.claudeReason, /nächsten Claude-Lauf/);
  now = 1798236000000;
  assert.deepEqual((await usage.read()).claude, []);
});

test("streamed windows respect rejection, implausible values and model-specific limits", async () => {
  const usage = createPilotUsage(async () => null, () => streamedAt);
  usage.recordClaude("claude-sonnet-5-5", { status: "rejected", rateLimitType: "five_hour", resetsAt: 1797770400, unifiedWindows: {
    five_hour: { resetsAt: 1797770400, status: "rejected" },
    seven_day: { utilization: 16, resetsAt: 1798236000, status: "allowed" },
    seven_day_sonnet: { utilization: 0.5, resetsAt: 1798236000, status: "allowed" },
    seven_day_opus: { utilization: 0.9, resetsAt: 1798236000, status: "allowed" },
    unexpected: { utilization: 0.1 }, seven_day_empty: null } });
  const { claude } = await usage.read();
  assert.deepEqual(claude.map(window => [window.bucket, window.model, window.remaining]), [
    ["five_hour", null, 0], ["seven_day", null, null],
    ["claude-sonnet-5-5:seven_day_sonnet", "claude-sonnet-5-5", 50]]);
});

test("a setup-token skips the terminal query and explains the missing value", async () => {
  const cli = { bin: "/nonexistent/claude", readAboToken: async () => "sk-ant-oat01-" + "x".repeat(24) };
  const result = await pilotClaudeUsage(cli);
  assert.deepEqual(result.windows, []);
  const usage = createPilotUsage(async () => null, () => streamedAt, { readClaude: () => pilotClaudeUsage(cli) });
  assert.match((await usage.read()).claudeReason, /Setup-Token.*nächsten Claude-Lauf/);
  usage.recordClaude("claude-sonnet-5-5", streamedLimit);
  assert.equal((await usage.read()).claudeReason, null);
});

test("a failed Claude query reports a safe reason", async () => {
  const usage = createPilotUsage(async () => null, () => streamedAt, { readClaude: async () => { throw new Error("Command failed: /private/path"); } });
  const { claudeReason } = await usage.read();
  assert.match(claudeReason, /nicht abgerufen/);
  assert.doesNotMatch(claudeReason, /private/);
});
