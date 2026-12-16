import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { localModels, modelOptionsFor, publishedModels, sortClaudeModels } from "../model-catalog.mjs";

test("Claude models follow release dates and new announcements, not capability", () => {
  assert.deepEqual(sortClaudeModels(["opus", "sonnet", "claude-haiku-5-5"]),
    ["claude-haiku-5-5", "sonnet", "opus"]);
  assert.deepEqual(sortClaudeModels(["opus", "claude-sonnet-6-0", "sonnet"], ["Sonnet 6.0", "Sonnet 5.5"]),
    ["claude-sonnet-6-0", "sonnet", "opus"]);
});

test("release lookup uses public news only, never enables a model by its announcement", async () => {
  const page = await publishedModels(async url => {
    assert.equal(url, "https://www.anthropic.com/news/models");
    return new Response("Claude Opus 5.5 Claude Fable 5.2 Claude Mythos 5.2 Claude Opus 4.7");
  });
  assert.deepEqual(page, ["Opus 5.5", "Fable 5.2", "Mythos 5.2"]);
  assert.deepEqual(await publishedModels(async () => { throw Error("offline"); }), []);
});

test("restarting discovers new CLI entries without paid, hidden, invalid or legacy choices", async t => {
  const root = await mkdtemp(path.join(tmpdir(), "acc-models-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const base = { claudeModel: ["sonnet", "opus"], codexModel: ["gpt-6-luna"] };
  const initial = modelOptionsFor(base, await localModels(root));
  assert.deepEqual(initial.codexModel, base.codexModel);
  const dir = path.join(root, ".claude/cache/model-catalog");
  await mkdir(dir, { recursive: true });
  await mkdir(path.join(root, ".codex"));
  await writeFile(path.join(root, ".codex/models_cache.json"), JSON.stringify({ models: [
    { slug: "gpt-6.2-astra", visibility: "list" }, { slug: "gpt-reserve", visibility: "hide" }
  ] }));
  const update = id => writeFile(path.join(dir, "test-cc.json"), JSON.stringify({ catalog: { config: { models: [
    { id, section: "main" }, { id: "claude-fable-5-2", section: "main", billing: "usage_credits" },
    { id: "--invalid", section: "main" }, { id: "claude-opus-4-7", section: "overflow" }
  ] } } }));
  for (const id of ["claude-sonnet-5-5", "claude-opus-5-5"]) {
    await update(id);
    const data = await localModels(root);
    const choices = modelOptionsFor(base, data);
    assert.deepEqual(new Set(choices.claudeModel), new Set(["sonnet", "opus", id]));
    assert.deepEqual(choices.claudePlanModel, choices.claudeModel);
    assert.deepEqual(data.claude.paid, ["claude-fable-5-2"]);
    assert.deepEqual(choices.chatgptModel, ["gpt-6-luna", "gpt-6.2-astra"]);
    assert.deepEqual(choices.codexModel, choices.chatgptModel);
  }
  assert.deepEqual(base.claudeModel, ["sonnet", "opus"]);
});
