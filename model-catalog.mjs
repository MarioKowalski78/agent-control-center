import { readFile, readdir, stat } from "node:fs/promises";
import path from "node:path";

const news = "https://www.anthropic.com/news/models";

export function releaseNames(html) {
  // News is informational only. It must never supply a command-line argument.
  const latest = new Map();
  for (const [, family, version] of html.matchAll(/\bClaude ([A-Z][a-z]{2,20}) (\d{1,2}\.\d{1,2})\b/g)) {
    if (!latest.has(family)) latest.set(family, family + " " + version);
  }
  return [...latest.values()].slice(0, 15);
}

export async function publishedModels(fetchPage = fetch) {
  try {
    const response = await fetchPage(news, { signal: AbortSignal.timeout(8000), redirect: "error" });
    if (!response.ok) return [];
    return releaseNames(await response.text());
  } catch { return []; }
}

async function claudeModels(home) {
  const dir = path.join(home, ".claude/cache/model-catalog");
  const files = (await readdir(dir, { withFileTypes: true }))
    .filter(entry => entry.isFile() && entry.name.endsWith("-cc.json"));
  const ordered = await Promise.all(files.map(async entry => {
    const file = path.join(dir, entry.name);
    return { file, time: (await stat(file)).mtimeMs };
  }));
  for (const { file } of ordered.sort((a, b) => b.time - a.time)) {
    const data = await readFile(file, "utf8").then(JSON.parse).catch(() => null);
    const models = data?.catalog?.config?.models;
    if (!Array.isArray(models)) continue;
    const main = models.filter(m => m?.section === "main" && /^claude-[a-z]+-\d+(?:-\d+)*$/.test(m.id));
    if (!main.length) continue;
    return {
      ids: main.filter(m => !m.billing && !m.disabled).map(m => m.id),
      paid: main.filter(m => m.billing === "usage_credits").map(m => m.id),
      fetchedAt: data.fetchedAt || null
    };
  }
  return null;
}

async function codexModels(home) {
  const data = JSON.parse(await readFile(path.join(home, ".codex/models_cache.json"), "utf8"));
  return data.models.filter(m => m?.visibility === "list" && /^gpt-[0-9]+(?:\.[0-9]+)?-[a-z0-9-]+$/.test(m.slug))
    .map(m => m.slug);
}

export async function localModels(home) {
  const [claude, codex] = await Promise.all([
    claudeModels(home).catch(() => null), codexModels(home).catch(() => [])
  ]);
  return { claude, codex };
}

export function modelOptionsFor(base, { claude, codex }) {
  const openai = [...new Set([...base.codexModel, ...codex])];
  const anthropic = [...new Set([...base.claudeModel, ...(claude?.ids || [])])]
    .filter(id => !claude?.paid.includes(id));
  return { ...base, codexModel: openai, chatgptModel: openai, claudeModel: anthropic, claudePlanModel: anthropic };
}
