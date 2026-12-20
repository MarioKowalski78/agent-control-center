import test from "node:test";
import assert from "node:assert/strict";
import { access, writeFile } from "node:fs/promises";
import { checkModelAccess } from "../model-access.mjs";

test("Modellprüfung verwendet nur einen festen Prompt in einem leeren temporären Ordner", async () => {
  let temporary;
  const connections = { claude: { cwd: "/private/project" } };
  const result = await checkModelAccess("claude", "sonnet", connections, async (actor, phase, prompt, options) => {
    assert.equal(actor, "claude");
    assert.equal(phase, "access-check");
    assert.equal(prompt, "Antworte ausschließlich mit OK.");
    assert.equal(options.model, "sonnet");
    assert.notEqual(options.coding.claude.cwd, connections.claude.cwd);
    temporary = options.coding.claude.cwd;
    await writeFile(temporary + "/test", "test");
    return "OK";
  });
  assert.deepEqual(result, { ok: true, kind: "verified" });
  await assert.rejects(access(temporary));
  assert.equal(connections.claude.cwd, "/private/project");
});

test("Modellprüfung unterscheidet Anmeldung und unklare Antworten", async () => {
  const failed = await checkModelAccess("codex", "gpt", {}, async () => {
    throw Object.assign(new Error("not logged in"), { failure: { kind: "auth", message: "Anmelden" } });
  });
  assert.deepEqual(failed, { ok: false, kind: "auth", error: "Anmelden" });
  const unclear = await checkModelAccess("codex", "gpt", {}, async () => "Vielleicht");
  assert.equal(unclear.kind, "response");
});
