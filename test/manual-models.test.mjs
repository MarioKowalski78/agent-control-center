import test from "node:test";
import assert from "node:assert/strict";
import { codexApiConfig, compatibleManual, modelEnvironment, newManualModel, serverKeyId } from "../manual-models.mjs";
import { subscriptionEnvironment } from "../pilot.mjs";

test("manuelle Modelle erlauben explizite Server und schützen Schlüssel", async () => {
  const local = newManualModel({ provider: "local-openai", model: "hf:team/Qwen-35B", baseUrl: "http://127.0.0.1:10100/inference/v1" });
  assert.equal(local.serverKey, undefined);
  assert.ok(compatibleManual(local, "codex"));
  assert.ok(!compatibleManual(local, "claude"));
  assert.throws(() => newManualModel({ provider: "local-openai", model: "--bad", baseUrl: local.baseUrl }));
  const remote = { provider: "local-anthropic", model: "qwen", baseUrl: "http://server.local:10100/inference/anthropic" };
  assert.throws(() => newManualModel(remote));
  const entry = newManualModel({ ...remote, allowHttp: true });
  assert.equal(entry.serverKey, serverKeyId(remote.baseUrl));
  assert.equal(entry.serverKey, serverKeyId("http://server.local:10100/inference/v1"));
  const env = await modelEnvironment({ ANTHROPIC_API_KEY: "old", CLAUDE_CODE_OAUTH_TOKEN: "old" },
    { access: entry }, false, undefined, subscriptionEnvironment, async key => {
      assert.equal(key, entry.serverKey); return "test-secret";
    });
  assert.equal(env.ANTHROPIC_AUTH_TOKEN, "test-secret");
  assert.equal(env.ANTHROPIC_API_KEY, undefined);
  assert.equal(env.CLAUDE_CODE_OAUTH_TOKEN, undefined);
  assert.equal(env.CLAUDE_CODE_SUBPROCESS_ENV_SCRUB, "1");
  assert.ok(codexApiConfig(local).join(" ").includes(local.baseUrl));
});
