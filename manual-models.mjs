import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { userInfo } from "node:os";
import { createHash, randomUUID } from "node:crypto";

const exec = promisify(execFile);
export const providers = ["openai", "anthropic", "local-openai", "local-anthropic"];
export const keyService = provider => "org.agentcontrolcenter.agent-control-center.api." + provider;
export const serverKeyId = url => "server-" + createHash("sha256").update(new URL(url).origin).digest("hex").slice(0, 24);
export const manualKey = value => typeof value === "string" && /^manual:[0-9a-f-]{36}$/.test(value);

export function newManualModel(input) {
  const { provider } = input || {};
  const model = String(input?.model || "").trim();
  if (!providers.includes(provider) || !/^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,199}$/.test(model)) {
    throw new Error("Anbieter und gültige Modell-ID angeben.");
  }
  let baseUrl;
  if (provider.startsWith("local-")) {
    let url;
    try { url = new URL(input.baseUrl); } catch { throw new Error("Lokale Basis-URL angeben."); }
    const loopback = ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
    if (!["http:", "https:"].includes(url.protocol) || (!loopback && url.protocol === "http:" && input.allowHttp !== true) ||
        url.username || url.password || url.search || url.hash || url.pathname === "/") {
      throw new Error("API-URL mit Pfad angeben. Entferntes HTTP muss ausdrücklich erlaubt werden.");
    }
    baseUrl = url.href.replace(/\/$/, "");
    const requiresKey = !loopback || input.requiresKey === true;
    return { key: "manual:" + randomUUID(), provider, model, baseUrl,
      ...(requiresKey ? { serverKey: serverKeyId(baseUrl) } : {}) };
  }
  return { key: "manual:" + randomUUID(), provider, model, ...(baseUrl ? { baseUrl } : {}) };
}

export function compatibleManual(entry, actor) {
  return ["claude", "claude-code"].includes(actor)
    ? ["anthropic", "local-anthropic"].includes(entry.provider)
    : ["openai", "local-openai"].includes(entry.provider);
}

export async function readApiKey(provider, signal) {
  if (process.platform !== "darwin") throw new Error("API-Schlüssel im macOS-Schlüsselbund einrichten.");
  try {
    const { stdout } = await exec("/usr/bin/security", ["find-generic-password", "-a", userInfo().username,
      "-s", keyService(provider), "-w"], { signal, timeout: 5000, maxBuffer: 4096 });
    if (stdout.trim()) return stdout.trim();
  } catch { /* Never expose keychain output. */ }
  const message = "API-Schlüssel für " + provider + " fehlt im Schlüsselbund.";
  throw Object.assign(new Error(message), { failure: { kind: "auth", message, retryAt: null } });
}

export async function modelEnvironment(env, cli, openai, signal, subscriptionEnvironment, readKey = readApiKey) {
  const clean = await subscriptionEnvironment(env, cli.access ? { } : cli, openai, signal);
  if (!cli.access) return clean;
  const { provider } = cli.access;
  if (provider.startsWith("local-")) {
    const key = cli.access.serverKey ? await readKey(cli.access.serverKey, signal) : "local";
    if (openai) clean.OPENAI_API_KEY = key;
    else { clean.ANTHROPIC_BASE_URL = cli.access.baseUrl; clean.ANTHROPIC_AUTH_TOKEN = key; }
  } else {
    const key = await readKey(provider, signal);
    if (openai) clean.OPENAI_API_KEY = key;
    else clean.ANTHROPIC_API_KEY = key;
  }
  if (!openai) {
    clean.CLAUDE_CODE_SUBPROCESS_ENV_SCRUB = "1";
    clean.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC = "1";
  }
  return clean;
}

export function codexApiConfig(access) {
  if (!access) return [];
  const url = access.provider === "local-openai" ? access.baseUrl : "https://api.openai.com/v1";
  return ["-c", 'model_provider="acc_api"',
    "-c", `model_providers.acc_api={name="Agent Control Center",base_url=${JSON.stringify(url)},wire_api="responses",env_key="OPENAI_API_KEY"}`,
    "-c", 'shell_environment_policy.exclude=["OPENAI_API_KEY","ANTHROPIC_API_KEY","ANTHROPIC_AUTH_TOKEN","CLAUDE_CODE_OAUTH_TOKEN"]'];
}
