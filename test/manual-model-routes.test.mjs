import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";

test("manuelle Modelle werden gespeichert und über den gewählten Transport geprüft", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "acc-manual-"));
  const probe = net.createServer();
  await new Promise(resolve => probe.listen(0, "127.0.0.1", resolve));
  const port = probe.address().port;
  await new Promise(resolve => probe.close(resolve));
  const cli = path.join(dir, "cli");
  await writeFile(cli, `#!${process.execPath}
const fs = require("node:fs");
const args = process.argv.slice(2);
fs.appendFileSync(process.env.TEST_CALLS, JSON.stringify({ args, local: process.env.OPENAI_API_KEY === "local", anthropic: process.env.ANTHROPIC_AUTH_TOKEN === "local" }) + "\\n");
console.log(JSON.stringify(args.includes("-p") ? { type: "result", result: "OK" } : { type: "item.completed", item: { type: "agent_message", text: "OK" } }));
`, { mode: 0o755 });
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const child = spawn(process.execPath, ["server.mjs"], { cwd: root, stdio: "ignore",
    env: { ...process.env, ACC_DATA_DIR: dir, PORT: String(port), CODEX_BIN: cli, CLAUDE_BIN: cli, TEST_CALLS: path.join(dir, "calls") } });
  const exited = new Promise(resolve => child.once("exit", resolve));
  const base = "http://127.0.0.1:" + port;
  const post = async (route, data) => {
    const r = await fetch(base + route, { method: "POST", headers: { origin: base, "content-type": "application/json" }, body: JSON.stringify(data) });
    assert.ok(r.ok, await r.clone().text());
    return r.json();
  };
  try {
    for (let i = 0; i < 100; i++) {
      if (await fetch(base + "/api/health").then(r => r.ok, () => false)) break;
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    for (const [provider, actor, field, url] of [
      ["local-openai", "codex", "codexModel", "http://127.0.0.1:10100/inference/v1"],
      ["local-anthropic", "claude-code", "claudeModel", "http://127.0.0.1:10100/inference/anthropic"]
    ]) {
      const { entry } = await post("/api/model-registry", { provider, model: "test/model", baseUrl: url });
      await post("/api/models", { [field]: entry.key });
      assert.equal((await post("/api/models/check", { actor, model: entry.key })).ok, true);
    }
    const calls = (await readFile(path.join(dir, "calls"), "utf8")).trim().split("\n").map(JSON.parse);
    assert.ok(calls[0].local && calls[0].args.some(a => a.includes("model_providers.acc_api")));
    assert.ok(calls[1].anthropic);
    assert.ok(calls.every(c => c.args.includes("test/model")));
  } finally { child.kill("SIGTERM"); await exited; await rm(dir, { recursive: true, force: true }); }
});
