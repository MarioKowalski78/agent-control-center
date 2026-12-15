import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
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
