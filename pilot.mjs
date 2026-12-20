import {execCli, spawnPromptCli} from "./cli-launch.mjs";
import { providerTransport } from "./providers.mjs";
import { execFile, spawn } from "node:child_process";
import { createMachine, createActor } from "xstate";
import { createHash, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { link, lstat, mkdir, readFile, realpath, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { claudeSetupTokenReason, readClaudeTerminalUsage, readCodexRateLimits } from "./pilot-usage.mjs";
import { isClaudeAboToken } from "./claude-abo.mjs";
import { codexApiConfig, modelEnvironment } from "./manual-models.mjs";
import { browserMcp } from "./browser-mcp.mjs";

const execFileAsync = promisify(execFile);

export const pilotNames = { chatgpt: "ChatGPT", claude: "Claude", codex: "Codex", "claude-code": "Claude Code" };
export const maxPlanRounds = 10;
export const planReportGuidance = "Gib den Plan vollständig in der Antwort aus. Die Dateiablage übernimmt das Agent Control Center. Berichte über den Plan, die Befunde und nötige Entscheidungen.";
export const reportBriefGuidance = "Beginne einen Bericht direkt nach dem gegebenenfalls vorgeschriebenen Statuswort mit einer einzigen Zeile KURZ FÜR DICH: und höchstens drei kurzen Sätzen in einfacher Sprache. Sag, was erledigt oder offen ist, wie es weitergeht und ob der Nutzer etwas tun muss. Falls eine Entscheidung nötig ist, nenne die konkrete Frage und die wichtigste Folge. Lass Dateinamen, Befehle und Fachbegriffe aus dieser Zeile weg. Gib darunter den vollständigen Fachbericht. Bei einer reinen Testanforderung bleibt es bei der einzelnen Testzeile.";
const legacyRoles = {
  plan: ["chatgpt", "claude"],
  planReview: ["claude", "chatgpt"],
  implementation: ["codex", "claude-code"],
  codeReview: ["claude-code", "codex"]
};
const instructions = {
  plan: "Erstelle oder überarbeite einen umsetzbaren Plan mit konkreten Prüfkriterien. Entscheide die technischen Details selbst und gib die vollständige aktuelle Fassung zurück. Für einen dauerhaften Projektvermerk füge am Ende eine eigene Zeile VERMERK: und danach den Vermerk hinzu. Der Dienst speichert Plan und Vermerke nach der Planbestätigung.",
  planReview: "Prüfe unabhängig anhand des Auftrags, ob die vorgeschlagene Umsetzung fachlich tragfähig und vom Auftrag gedeckt ist. Nutze Lesewerkzeuge für konkrete Belege. Antworte in der ersten Zeile exakt BESTÄTIGT für einen tragfähigen Plan im Auftrag, ÄNDERUNG mit konkretem Vorschlag für einen fachlichen Einwand oder ENTSCHEIDUNG mit der konkreten Frage, wenn eine Entscheidung des Projektowners wirklich nötig ist. BESTÄTIGT löst die Umsetzung aus. Bei Zustimmung kannst du mit einer eigenen Zeile VERMERK: einen Vermerk beitragen.",
  implementation: "Setze ausschließlich den bestätigten Plan um. Berücksichtige einen vorliegenden Prüfbefund. Prüfe den vorhandenen Arbeitsstand vor Änderungen, führe passende Tests aus und berichte über Diff, ausgeführte Tests und offene Punkte. Ist die Umsetzung vollständig und ein abschließender Docker-Test der einzige offene Punkt, beginne den vollständigen Bericht mit UMSETZUNG FERTIG und setze die Testanforderung ans Ende. Bei einem passenden bestandenen Ergebnis schickt der Dienst den Bericht direkt zur unabhängigen Codeprüfung.",
  codeReview: "Prüfe Arbeit und vorhandene Testergebnisse am aktuellen Diff. Arbeite lesend. Wenn eine schreibende Rolle im bestätigten Plan etwas korrigieren muss, löse mit ÄNDERUNG die direkte Rückgabe an den Autor aus. Nenne Befund, Korrektur und Prüfkriterium. Deine eigene Lesebeschränkung ist kein Blocker. Beginne mit BESTÄTIGT, ÄNDERUNG, NEUPLANUNG oder BLOCKIERT. Belege Beanstandungen am Code oder Test. Verwende BLOCKIERT, wenn ein Pflichtnachweis wegen einer konkreten fehlenden technischen Voraussetzung mit den verfügbaren Mitteln nicht erhoben werden kann. Nenne die Voraussetzung und die fehlenden Nachweise. Verwende ENTSCHEIDUNG ausschließlich für eine konkrete Entscheidung des Projektowners. Bei BESTÄTIGT kannst du eine belegte Erkenntnis in einer Zeile mit ERKENNTNIS: festhalten. Wenn im vereinbarten Auftrag ein konkreter weiterer Arbeitsschritt offen ist, nenne genau einen als eigene Zeile NÄCHSTER SCHRITT: mit Ziel und Beleg. Der Agent lässt ihn neu planen und unabhängig prüfen."
};
const maxRetries = 1;
const dockerTestNames = ["regression", "browser"];
const repeatedTestPause = "Dieser Test ist für die aktuelle Rolle bereits protokolliert. Setze den Schritt mit dem Ergebnis fort.";
const maxDockerRunsPerTurn = 4;
const maxReportTurnsPerTurn = 3;
const subscriptionOverrides = [
  "OPENAI_API_KEY", "CODEX_API_KEY", "OPENAI_BASE_URL",
  "ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_BASE_URL", "ANTHROPIC_PROFILE",
  "ANTHROPIC_FEDERATION_RULE_ID", "ANTHROPIC_ORGANIZATION_ID", "ANTHROPIC_IDENTITY_TOKEN_FILE",
  "CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_USE_VERTEX", "CLAUDE_CODE_USE_FOUNDRY",
  "CLAUDE_CODE_USE_GATEWAY", "CLAUDE_CODE_OAUTH_TOKEN"
];

export function pilotActor(state) {
  return pilotRoles(state)[state.phase];
}

export function pilotRoles(state, legacy = !state.roles) {
  if (state.roles) return state.roles;
  const index = (state.step - 1) % 2;
  return Object.fromEntries(Object.entries(legacyRoles).map(([phase, actors]) =>
    [phase, actors[legacy || phase.startsWith("plan") ? index : 1 - index]]));
}

export function pilotFailure(text, retryAt = null) {
  if (/was read as a value of --allowedTools|stopped before granting tools|unknown option|invalid MCP configuration/i.test(text)) {
    return { kind: "configuration", message: "Der CLI-Start hat die Werkzeugkonfiguration abgewiesen.", retryAt: null };
  }
  if (/interactive approval is unavailable in exec mode|MCP tool call requires approval|user cancelled MCP tool call/i.test(text)) {
    return { kind: "permission", message: "Die CLI konnte die MCP-Werkzeugfreigabe im Hintergrund nicht einholen.", retryAt: null };
  }
  const match = /resets?\s+(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\s*\(([^)]+)\)/i.exec(text);
  if (!retryAt && match) {
    const [, hour, minute = "00", period, zone] = match;
    const targetHour = period ? Number(hour) % 12 + (period.toLowerCase() === "pm" ? 12 : 0) : Number(hour);
    try {
      const format = new Intl.DateTimeFormat("en-GB", { timeZone: zone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
      let candidate = Math.floor(Date.now() / 60_000) * 60_000 + 60_000;
      const end = candidate + 26 * 60 * 60_000;
      for (; candidate < end; candidate += 60_000) {
        if (format.format(candidate) === String(targetHour).padStart(2, "0") + ":" + minute) {
          retryAt = new Date(candidate).toISOString();
          break;
        }
      }
    } catch { /* An unknown timezone leaves the retry time unspecified. */ }
  }
  if (/rate.?limit|usage.?limit|insufficient_quota|quota|\d+[- ]hour limit|hit your .*limit|\b429\b/i.test(text)) {
    return { kind: "limit", message: "Nutzungslimit erreicht.", retryAt };
  }
  if (/permission denied|operation not permitted|EACCES|EPERM|permission_required/i.test(text)) {
    return { kind: "permission", message: "Ausführungsrecht fehlt. Prüfe die Werkzeugrechte der Rolle.", retryAt: null };
  }
  if (/unauthori[sz]ed|not logged in|please (?:run \/login|log in)|login (?:expired|reached its time limit)|invalid.api.key|authentication|failed to authenticate|oauth (?:session|token).*expired|could not be refreshed|Anmeldung oder Zugriffsberechtigung prüfen|\b40[13]\b/i.test(text)) {
    return { kind: "auth", message: "Anmeldung oder Zugriffsberechtigung prüfen.", retryAt: null };
  }
  if (/model[_ ]not[_ ]found|(?:selected|requested|specified) model.*(?:unavailable|not found|not exist|not available)|model.*(?:not supported|not available|not found|not exist).*|issue with the selected model|unknown model/i.test(text)) {
    return { kind: "model", message: "Das gewählte Modell ist über diesen Zugang nicht verfügbar. Prüfe die Modellauswahl.", retryAt: null };
  }
  if (/ECONNREFUSED|connection refused|connection error|failed to connect|ENOTFOUND|connection reset|fetch failed/i.test(text)) {
    return { kind: "connection", message: "Der Modellserver ist nicht erreichbar. Prüfe Adresse und Serverstatus.", retryAt: null };
  }
  return { kind: "error", message: "Die Instanz hat keinen verwertbaren Abschluss geliefert.", retryAt: null };
}

export function failureGuidance(failure) {
  switch (failure?.kind) {
    case "configuration": return "CLI-Argumente und MCP-Konfiguration prüfen, den Dienst mit korrigierter Konfiguration neu laden und den gespeicherten Schritt fortsetzen.";
    case "permission": return "Die Freigabe des betroffenen Werkzeugs für diese Rolle prüfen. Bei MCP die ausdrücklich erlaubten Werkzeuge konfigurieren und dann fortsetzen.";
    case "limit": return failure.retryAt ? "Nach dem gemeldeten Reset fortsetzen." : "Kontingent prüfen und nach Verfügbarkeit fortsetzen.";
    case "auth": return "Den Zugang des betroffenen Modells erneut anmelden und anschließend fortsetzen.";
    case "model": return "Ein verfügbares Modell für die betroffene Rolle auswählen und fortsetzen.";
    case "connection": return "Serveradresse und Erreichbarkeit prüfen, den Dienst wiederherstellen und fortsetzen.";
    default: return "Das Laufprotokoll und die letzte CLI-Fehlermeldung prüfen, die Ursache beheben und den gespeicherten Schritt fortsetzen.";
  }
}

function failed(failure) {
  return Object.assign(new Error(failure.message), { failure });
}

function usesCodex(actor) {
  return actor === "chatgpt" || actor === "codex";
}

export function pilotConnections(coding) {
  return Object.fromEntries(Object.keys(pilotNames).map(actor => {
    const cli = coding[actor];
    const isPlan = actor === "chatgpt" || actor === "claude";
    const tool = usesCodex(actor) ? "Codex CLI" : "Claude Code CLI";
    return [actor, { configured: existsSync(cli.bin), transport: [tool, isPlan && "Planung", cli.access && "API"].filter(Boolean).join(" · "),
      model: cli.model, selection: cli.selection || cli.model, access: Boolean(cli.access) }];
  }));
}

export async function subscriptionEnvironment(env, cli, openai, signal) {
  const result = { ...env };
  for (const key of subscriptionOverrides) delete result[key];
  if (!openai && cli.readAboToken) {
    try {
      const token = await cli.readAboToken(signal);
      if (isClaudeAboToken(token)) result.CLAUDE_CODE_OAUTH_TOKEN = token;
    } catch (error) {
      if (signal?.aborted) throw error;
      throw failed({ kind: "auth", retryAt: null, message: error.message });
    }
  }
  return result;
}

async function ensureSubscription(cli, openai, env, signal) {
  let subscribed = false;
  try {
    const args = openai ? ["login", "status"] : ["auth", "status"];
    const { stdout, stderr } = await execCli(cli.bin, args, { env, signal, timeout: 8000, maxBuffer: 32_768 });
    if (openai) subscribed = /^Logged in using ChatGPT\s*$/m.test(stdout + "\n" + stderr);
    else {
      const status = JSON.parse(stdout);
      subscribed = status.loggedIn === true && status.apiProvider === "firstParty"
        && (env.CLAUDE_CODE_OAUTH_TOKEN ? status.authMethod === "oauth_token"
          : status.authMethod === "claude.ai" && Boolean(status.subscriptionType));
    }
  } catch (error) {
    if (signal.aborted) throw error;
  }
  if (!subscribed) throw failed({ kind: "auth", retryAt: null, message: openai
    ? "Codex CLI mit dem ChatGPT-Abo anmelden."
    : env.CLAUDE_CODE_OAUTH_TOKEN ? "Claude-Code-CLI erkennt den Abo-Token aus dem Schlüsselbund nicht."
      : "Claude Code mit einem Claude-Abo anmelden." });
}

export async function pilotConnectionStatus(coding) {
  const links = pilotConnections(coding);
  const checks = new Map();
  await Promise.all(Object.keys(links).map(async actor => {
    if (!links[actor].configured) { links[actor].status = "CLI fehlt"; return; }
    if (coding[actor].access) { links[actor].status = "API konfiguriert · Modell einzeln prüfen"; return; }
    const provider = usesCodex(actor);
    if (!checks.has(provider)) checks.set(provider, (async () => {
      try {
        const signal = AbortSignal.timeout(14_000);
        const env = await subscriptionEnvironment(process.env, coding[actor], provider, signal);
        await ensureSubscription(coding[actor], provider, env, signal);
        return env.CLAUDE_CODE_OAUTH_TOKEN ? "Abo-Token aus Schlüsselbund geladen" : "Abo-Anmeldung bestätigt";
      } catch (error) { return error?.failure?.message?.includes("Schlüsselbund")
        ? error.failure.message : "Abo-Anmeldung nicht bestätigt"; }
    })());
    links[actor].status = await checks.get(provider);
  }));
  return links;
}

export async function pilotCodexUsage(cli) {
  const signal = AbortSignal.timeout(8500);
  const env = await subscriptionEnvironment(process.env, cli, true, signal);
  await ensureSubscription(cli, true, env, signal);
  return readCodexRateLimits(cli.bin, env);
}

export async function pilotClaudeUsage(cli) {
  const signal = AbortSignal.timeout(14_000);
  const env = await subscriptionEnvironment(process.env, cli, false, signal);
  // A setup-token is limited to inference, so /usage can never show its plan limits.
  if (env.CLAUDE_CODE_OAUTH_TOKEN) return { windows: [], reason: claudeSetupTokenReason };
  await ensureSubscription(cli, false, env, signal);
  return readClaudeTerminalUsage(cli.bin, env);
}

export async function pilotTransport(actor, phase, prompt, { coding, signal, onChild, onUsage, onActivity, model, env = process.env }) {
  const cli = coding[actor];
  if (cli.provider) return providerTransport(cli.provider, phase, prompt, {cwd:cli.cwd, signal, onActivity});
  const openai = usesCodex(actor);
  if (!existsSync(cli.bin)) {
    throw failed({ kind: "configuration", retryAt: null, message: "CLI fehlt. Prüfe die lokale Installation." });
  }
  const childEnv = await modelEnvironment(env, cli, openai, signal, subscriptionEnvironment);
  if (!cli.access) await ensureSubscription(cli, openai, childEnv, signal);
  const write = phase === "implementation";
  const planning = phase === "plan" || phase === "planReview";
  const codexPermissions = ["--sandbox", write ? "workspace-write" : "read-only"];
  const claudeTools = write ? "Read,Glob,Grep,Edit,Write,Bash" : planning ? "Read,Glob,Grep" : "Read,Glob,Grep,Bash";
  const claudeAllowed = planning ? "Read,Glob,Grep"
    : write ? "Edit,Write,Bash(npm test),Bash(git diff*),Bash(git status*)" : "Bash(git diff*),Bash(git status*)";
  const accessCheck = phase === "access-check";
  const browser = browserMcp(write ? "implementation" : "inspect");
  const args = openai
    ? ["--ask-for-approval", "never", "exec", "--json", "--ephemeral", "--ignore-user-config",
        ...(accessCheck ? ["--skip-git-repo-check"] : []),
        "--model", model || cli.model, "-c", `model_reasoning_effort=${JSON.stringify(cli.effort)}`,
        ...codexApiConfig(cli.access), ...codexPermissions, ...(accessCheck ? [] : browser.codexArgs), prompt]
    : ["-p", "--model", model || cli.model, "--effort", cli.effort, "--permission-mode", write ? "acceptEdits" : "plan",
        "--restricted", ...(accessCheck ? ["--strict-mcp-config"] : browser.claudeArgs), "--disable-slash-commands", "--no-session-persistence",
        "--tools", accessCheck ? "" : claudeTools, ...(accessCheck ? [] : ["--allowedTools", `${claudeAllowed},${browser.claudeTools}`]),
        "--verbose", "--output-format", "stream-json", "--", prompt];
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const child = spawnPromptCli(cli.bin, args, { cwd: cli.cwd, env: childEnv, detached: process.platform !== "win32", stdio: ["ignore", "pipe", "pipe"] });
    const processSignal = name => {
      if (!child.pid) return;
      if(process.platform === "win32"){ const killer=spawn("taskkill",["/PID",String(child.pid),"/T","/F"],{windowsHide:true,stdio:"ignore"});killer.on("error",()=>{});return; }
      try { process.kill(-child.pid, name); } catch { /* The process may already have exited. */ }
    };
    let killTimer;
    const stop = () => {
      processSignal("SIGTERM");
      killTimer ??= setTimeout(() => processSignal("SIGKILL"), 3500);
      killTimer.unref();
    };
    const timeout = setTimeout(stop, 12 * 60_000);
    timeout.unref();
    signal.addEventListener("abort", stop, { once: true });
    const registered = Promise.resolve(onChild(child.pid)).catch(error => { stop(); return error; });
    if (signal.aborted) stop();
    let buffer = "", report = "", errors = "", stderr = "", failedResult = false, turnFailed = false, rejection;
    function line(raw) {
      let event;
      try { event = JSON.parse(raw); } catch { return; }
      if (event.is_api_error_message || event.isApiErrorMessage || event.error === "authentication_failed" || event.api_error_status >= 400) {
        const content = Array.isArray(event.message?.content) ? event.message.content : [];
        const detail = content.filter(part => part.type === "text").map(part => part.text).join(" ");
        errors = [errors, event.error, event.api_error_status, detail].filter(Boolean).join(" ").slice(-12000);
        failedResult = true;
      }
      // Expose only tool categories and lifecycle, never command arguments or output.
      if (!openai && event.type === "assistant") {
        for (const part of event.message?.content || []) {
          if (part.type === "tool_use") onActivity?.({tool: ["Read","Glob","Grep","Edit","Write","Bash"].includes(part.name) ? part.name : "Werkzeug", status:"running"});
        }
      }
      if (!openai && event.type === "user") {
        for (const part of event.message?.content || []) {
          if (part.type === "tool_result") onActivity?.({tool:"Werkzeug",status:part.is_error ? "failed" : "finished"});
        }
      }
      const item = event.item;
      const tool = item?.type === "command_execution" ? "Shell" :
        item?.type === "file_change" ? "Dateiänderung" :
        item?.type === "mcp_tool_call" ? "MCP" :
        event.type === "tool_use" ? "Werkzeug" : null;
      if (tool && ["item.started","item.completed","tool_use"].includes(event.type)) {
        onActivity?.({tool, status:event.type === "item.completed" ? "finished" : "running"});
      }
      if (!openai && event.type === "rate_limit_event") {
        onUsage?.(model || cli.model, event.rate_limit_info);
        if (event.rate_limit_info?.status === "rejected") rejection = event.rate_limit_info;
      }
      if (event.type === "result") {
        report = event.result || "";
        failedResult ||= event.is_error === true || /^error/.test(event.subtype || "");
        if (failedResult) errors = `${errors}\n${report}\n${(event.errors || []).join(" ")}`.slice(-12000);
      }
      if (event.type === "item.completed" && event.item?.type === "agent_message") report = event.item.text || "";
      if (event.type === "error" || event.type === "turn.failed") errors = (errors + raw).slice(-12000);
      if (event.type === "turn.failed") turnFailed = true;
    }
    child.stdout.setEncoding("utf8").on("data", chunk => {
      const lines = (buffer + chunk).split("\n");
      buffer = lines.pop();
      lines.forEach(line);
    });
    child.stderr.setEncoding("utf8").on("data", chunk => { stderr = (stderr + chunk).slice(-12000); });
    child.once("error", reject);
    child.once("close", async code => {
      clearTimeout(timeout);
      clearTimeout(killTimer);
      signal.removeEventListener("abort", stop);
      if (buffer) line(buffer);
      const registrationError = await registered;
      if (registrationError) return reject(registrationError);
      if (signal.aborted) return reject(signal.reason);
      if (code !== 0 || !report.trim() || turnFailed || failedResult || rejection) {
        const reset = rejection?.resetsAt;
        const retryAt = Number.isFinite(reset) && reset > 0 && reset <= 8.64e12 ? new Date(reset * 1000).toISOString() : null;
        const failure = pilotFailure(rejection ? "rate_limit" : `${errors}\n${stderr}`, retryAt);
        if (!openai && !rejection && failure.kind === "limit") {
          onUsage?.(model || cli.model, { status: "rejected", resetsAt: Date.parse(failure.retryAt) / 1000 });
        }
        if (failure.kind === "auth" && cli.access) failure.message = "API-Zugang abgewiesen. Prüfe den Schlüssel für diesen Anbieter oder Server.";
        else if (failure.kind === "auth") failure.message = childEnv.CLAUDE_CODE_OAUTH_TOKEN
          ? "Anthropic hat den Claude-Abo-Token abgewiesen. Richte den gemeinsamen Abo-Token neu ein."
          : `${pilotNames[actor]} ist über die CLI angemeldet, aber der Modellaufruf wurde abgewiesen. Versuche den Schritt erneut.`;
        return reject(failed(failure));
      }
      resolve(report);
    });
  });
}

function newStep(previous, topic, autoRetry) {
  const state = {
    step: (previous?.step || 0) + 1, revision: 1, phase: "plan", status: "running",
    topic, topicAt: new Date().toISOString(), plan: "", review: "", result: "", planRounds: 0, codeRounds: 0,
    evidence: previous?.evidence || [], autoRetry, automaticAttempts: 0, failure: null, pid: null,
    testResults: previous?.testResults?.filter(result => !result.reused && ["passed", "failed"].includes(result.status)).slice(-32) || []
  };
  state.roles = pilotRoles(state, false);
  return state;
}

function reviewMark(answer) {
  const body = (answer || "").split(/^VERMERK:[ \t]*$/m, 1)[0];
  const supported = ["BESTÄTIGT", "ÄNDERUNG", "NEUPLANUNG", "ENTSCHEIDUNG", "BLOCKIERT"];
  const canonical = value => value === "BESTÄTIGT FOLGESCHRITT SICHER"
    ? "BESTÄTIGT" : supported.find(mark => mark === value) || null;
  const candidates = [];
  const firstLine = (body.split(/\r?\n/, 1)[0] || "").trim().replace(/^\*+|\*+$/g, "");
  const leading = /^(BESTÄTIGT FOLGESCHRITT SICHER|BESTÄTIGT|ÄNDERUNG|NEUPLANUNG|ENTSCHEIDUNG|BLOCKIERT)(?=$|[\s:.*])/i.exec(firstLine)?.[1]?.toUpperCase();
  if (leading) candidates.push(canonical(leading));
  for (const rawLine of body.split(/\r?\n/)) {
    const line = rawLine.trim().replace(/^\*\*(.*)\*\*$/, "$1").replace(/^\*+|\*+$/g, "").toUpperCase();
    const mark = canonical(line);
    if (mark) candidates.push(mark);
  }
  const found = [...new Set(candidates.filter(Boolean))];
  return found.length === 1 ? found[0] : null;
}

const planReviewMark = reviewMark;

export function mayConfirmPilotPlan(state) {
  return Boolean(state?.plan && state.status === "approval");
}

// Persisted status values remain compatible with existing tasks.
const statusEvents = { running:"RUN", paused:"PAUSE", decision:"DECIDE", approval:"APPROVE", done:"FINISH" };
const statusMachine = createMachine({
  initial:"running",
  states:{
    running:{on:{PAUSE:"paused",DECIDE:"decision",APPROVE:"approval",FINISH:"done"}},
    paused:{on:{RUN:"running",APPROVE:"approval",DECIDE:"decision"}},
    decision:{on:{RUN:"running",PAUSE:"paused"}},
    approval:{on:{RUN:"running",PAUSE:"paused"}},
    done:{on:{RUN:"running"}}
  }
});
export function transitionStatus(state, target) {
  if (state.status === target) return;
  if (!statusEvents[target] || !statusEvents[state.status]) throw new Error("Unbekannter Pilotstatus");
  const actor = createActor(statusMachine, { snapshot: statusMachine.resolveState({value:state.status,context:{}}) }).start();
  actor.send({type:statusEvents[target]});
  const next=actor.getSnapshot().value;
  actor.stop();
  if (next !== target) throw new Error("Unzulässiger Statuswechsel: " + state.status + " → " + target);
  state.status=next;
}

function pauseForReview(state, message) {
  transitionStatus(state, "paused");
  state.failure = { kind: "review", message, retryAt: null };
}

// The persisted phase remains compatible with existing tasks. XState validates
// every phase transition, including revisions and return to the author.
const phaseMachine = createMachine({
  initial: "plan",
  states: {
    plan: { on: { PLAN_REVIEW: "planReview" } },
    planReview: { on: { PLAN: "plan", IMPLEMENT: "implementation" } },
    implementation: { on: { PLAN: "plan", CODE_REVIEW: "codeReview" } },
    codeReview: { on: { PLAN: "plan", IMPLEMENT: "implementation" } }
  }
});
function transitionPhase(state, target) {
  if (state.phase === target) return;
  const event = { plan:"PLAN", planReview:"PLAN_REVIEW", implementation:"IMPLEMENT", codeReview:"CODE_REVIEW" }[target];
  const actor = createActor(phaseMachine, { snapshot: phaseMachine.resolveState({value:state.phase,context:{}}) }).start();
  actor.send({type:event});
  const next = actor.getSnapshot().value;
  actor.stop();
  if (next !== target) throw new Error("Unzulässiger Phasenwechsel: " + state.phase + " → " + target);
  state.phase = next;
}

function advance(state, answer) {
  const mark = state.phase === "codeReview" ? reviewMark(answer)
    : answer.trim().replace(/^\*+/, "").split(/[\s:.*]/, 1)[0].toUpperCase();
  state.failure = null;
  if (state.phase === "plan") {
    state.plan = answer;
    transitionPhase(state, "planReview");
  } else if (state.phase === "planReview") {
    state.review = answer;
    state.planRounds++;
    const review = planReviewMark(answer);
    if (review?.startsWith("BESTÄTIGT")) {
      transitionPhase(state, "implementation");
    } else if (review === "ENTSCHEIDUNG") {
      transitionStatus(state, "decision");
    } else if (review === "ÄNDERUNG" && state.planRounds < maxPlanRounds) {
      delete state.userApprovedPlan;
      transitionPhase(state, "plan");
    } else {
      if (review === "ÄNDERUNG") transitionPhase(state, "plan");
      pauseForReview(state, review === "ÄNDERUNG"
        ? "Die Planprüfung hat nach zehn Runden noch einen fachlichen Einwand. Der Stand ist gespeichert."
        : "Die Planprüfung hat kein eindeutiges Ergebnis geliefert. Der Stand ist gespeichert.");
    }
  } else if (state.phase === "implementation") {
    state.result = answer;
    transitionPhase(state, "codeReview");
  } else {
    state.review = answer;
    state.codeRounds++;
    if (mark === "BESTÄTIGT") {
      transitionStatus(state, "done");
      const finding = /^ERKENNTNIS:[ \t]*(.+)$/m.exec(answer)?.[1];
      if (finding) state.evidence = [...state.evidence, finding].slice(-8);
    } else if (mark === "NEUPLANUNG") {
      transitionPhase(state, "plan");
      delete state.adviceHandoff;
      state.noteFile = null;
      state.planRounds = 0;
      state.codeRounds = 0;
      delete state.lastFindingChecksum;
    } else if (mark === "ÄNDERUNG") {
      // Without a source hash, compare the actual correction and finding together.
      const key = state.sourceChecksum || "reports:" + createHash("sha256")
        .update(JSON.stringify([state.result, answer])).digest("hex");
      if (state.lastFindingChecksum === key) {
        pauseForReview(state, state.sourceChecksum
          ? "Zwei aufeinanderfolgende Codebefunde betreffen denselben Quellstand. Prüfe den fehlenden Fortschritt."
          : "Umsetzungsbericht und Prüfbefund wiederholen sich unverändert. Prüfe den fehlenden Fortschritt.");
        state.failure.stalled = true;
      } else {
        transitionPhase(state, "implementation");
        state.lastFindingChecksum = key;
      }
    }
    else if (mark === "BLOCKIERT") {
      // A missing test is work for the implementer. Preserve the review as
      // feedback and return to implementation to find and verify a test path.
      transitionPhase(state, "implementation");
      state.testRequests = [];
      state.testTurnRuns = 0;
      delete state.failure;
    } else if (mark === "ENTSCHEIDUNG") transitionStatus(state, "decision");
    else pauseForReview(state, "Die Codeprüfung hat kein eindeutiges Ergebnis geliefert. Der Prüfbefund ist gespeichert.");
  }
  state.automaticAttempts = 0;
}

function proposedNote(answer) {
  return /^VERMERK:[ \t]*\n([\s\S]+)$/m.exec(answer)?.[1].trim();
}

function confirmedPlanFile(task, state, reviewer) {
  const author = pilotRoles(state).plan;
  const notes = [[author, proposedNote(state.plan)], [reviewer, proposedNote(state.review)]]
    .filter(([, text]) => text).map(([actor, text]) => `## ${pilotNames[actor]}\n\n${text}`);
  return {
    name: `${task.id}-${state.step}-${state.revision}.md`,
    content: [
      `# ${state.topic}\n\nFachlich bestätigt von ${pilotNames[reviewer]}.`,
      `## Plan\n\n${state.plan}`,
      ...notes
    ].join("\n\n") + "\n"
  };
}

export async function writePilotNote(projectPath, note) {
  if (!/^[\w-]+\.md$/.test(note.name)) throw new Error("Ungültiger Vermerkname.");
  const root = await realpath(projectPath);
  const directory = path.join(root, "Agenten-Vermerke");
  await mkdir(directory).catch(error => { if (error.code !== "EEXIST") throw error; });
  if (!(await lstat(directory)).isDirectory() || await realpath(directory) !== directory) {
    throw new Error("Der Vermerkordner muss ein direktes Verzeichnis im Projekt sein.");
  }
  const filename = path.join(directory, note.name);
  const temp = path.join(directory, `.${randomUUID()}.tmp`);
  await writeFile(temp, note.content, { flag: "wx" });
  try {
    try { await link(temp, filename); }
    catch (error) {
      if (error.code !== "EEXIST" || !(await lstat(filename)).isFile() ||
          await readFile(filename, "utf8") !== note.content) throw error;
    }
  } finally { await unlink(temp); }
  return path.join("Agenten-Vermerke", note.name);
}

function userClarifications(task) {
  return (task.discussion || []).filter(entry => entry.role === "Du" && !entry.pilotApproval && !entry.storageAction && !entry.directedAdvice).map(entry => entry.text);
}

function matchingTest(state, name) {
  if (!state.sourceChecksum || state.testEnvironment === null) return;
  return state.testResults?.findLast(result => result.name === name && ["passed", "failed"].includes(result.status) &&
    result.checksum === state.sourceChecksum && (state.testEnvironment === undefined || result.environment === state.testEnvironment));
}

function completeTestedImplementation(state, report, result) {
  if (state.phase !== "implementation" || result.status !== "passed" ||
      !result.checksum || result.checksum !== state.sourceChecksum ||
      !/^UMSETZUNG FERTIG(?:\r?\n|$)/.test(report || "")) return false;
  const evidence = `${result.name} bestanden, Quellstand sha256:${result.checksum}, Protokoll ${result.log || "nicht erfasst"}.`;
  advance(state, `${report}\n\n[Testnachweis des Dienstes: ${evidence}]`);
  state.testRequests = [];
  state.testTurnRuns = 0;
  state.testTurnEvidence = [];
  state.reportTurns = 0;
  for (const key of ["pendingReport", "testReportOnly", "reportSourceChecksum", "reportOnlyTest", "reportOnlyChanged"]) delete state[key];
  return true;
}

function promptFor(task, state, clarifications, availableTests, serviceStatus, testCommands) {
  const latestReview = state.phase === "codeReview" && !state.codeRounds ? "" : state.review;
  const currentResult = state.phase === "plan" && state.result || state.phase === "codeReview" && state.result;
  const results = state.testResults || [];
  const formatTest = result => {
    const location = result.scope === "live-target" ? "Prüfbereich: laufendes M4-Testsystem, Identität im Protokoll"
      : `Quellstand: ${result.checksum ? `sha256:${result.checksum} (${result.entries ?? "?"} Einträge)` : "nicht erfasst"}`;
    return `${result.actor} · ${result.name} · ${result.status} · ${result.at}\nProjekt: ${result.source || "unbekannt"}\nBefehl: ${result.command || "nicht gestartet"}\n${location}\nProtokoll: ${result.log || "unbekannt"}\n${result.tail || ""}`;
  };
  const ownTests = (state.testRequests || []).map(name =>
    results.findLast(result => result.name === name && result.actor === pilotNames[pilotActor(state)])).filter(Boolean);
  const latestTests = [...new Set([results.at(-1), ...ownTests])].filter(Boolean);
  const recentTests = results.slice(-4).filter(result => !latestTests.includes(result));
  const verified = dockerTestNames.map(name => matchingTest(state, name)).filter(Boolean);
  const required = [
    `Du arbeitest als ${pilotNames[pilotActor(state)]} im Agent Control Center. ${instructions[state.phase]}`,
    ["plan", "planReview"].includes(state.phase) && planReportGuidance,
    reportBriefGuidance,
    "Der Auftrag hat Vorrang. Identifiziere und behebe das Problem und teste das Ergebnis am geforderten System. Im freigegebenen Testsystem darfst du Dienste, Testdaten und Testwerkzeuge für den Auftrag ändern. Dokumentiere Änderungen und räume temporäre Ressourcen auf. Wähle selbst einen verfügbaren Browserweg, einschließlich Chrome DevTools MCP oder Docker Playwright. Prüfe Werkzeuge im aktuellen Lauf und richte einen fehlenden Testweg im freigegebenen Bereich selbst ein. Bei einem Fehlschlag untersuche die Ursache, korrigiere und teste erneut. Erledige unabhängige Schritte weiter. Melde Erfolg erst mit belegtem Ergebnis. Bei einem echten externen Hindernis benenne die konkret fehlende Voraussetzung; frage nur, wenn eine Entscheidung oder neue Berechtigung tatsächlich nötig ist.",
    "Prüfe die Gleichwertigkeit eines Tests pro Pflichtfall anhand von Prüfling und Quellstand, Ausgangszustand, Aktion und Reihenfolge, Beobachtung und Soll-Ergebnis. Bei freigegebener Werkzeugwahl wähle selbst einen verfügbaren Weg mit denselben Nachweisen. Die jüngste ausdrückliche Nutzerentscheidung ersetzt ältere Vorgaben zur Methode. Beispielsweise kann ein automatisierter Browser dieselben UI- und Netzwerkereignisse belegen wie eine manuelle Browserprüfung. Ein Ersatz, der nur einen Teil belegt, zählt genau für diesen Teil. Eine vorgeschriebene Umgebung und ein beobachtbares Verhalten bleiben verbindlich.",
    testCommands && (Object.keys(testCommands).length
      ? `Eingerichtete Docker-Testbefehle für dieses Projekt: ${Object.entries(testCommands).map(([name, command]) => `${name} = ${command}`).join(", ")}.`
      : "Im Docker-Testdienst ist für dieses Projekt kein Testbefehl eingerichtet. Fordere keinen Docker-Test an. Nutze andere verfügbare, erlaubte Nachweise und benenne die danach noch fehlenden Pflichtnachweise."),
    availableTests.length && `Falls zusätzlich nötig, fordere einen verfügbaren Docker-Test in deiner Modellantwort als letzte eigene Zeile an: ${availableTests.map(name => `TEST AUSFÜHREN: ${name}`).join(" oder ")}. Der Agentendienst liest diese Zeile und führt den Test aus. Ein Shell-Befehl oder separates Modellwerkzeug ist dafür nicht nötig.`,
    ownTests.length && `Bereits für diese Rolle ausgeführt: ${ownTests.map(result => result.name).join(", ")}. Verwende die Ergebnisse im Abschlussbericht. Fordere diese Tests für denselben Quellstand nicht erneut an; nach einer Codeänderung darfst du sie für den neuen Quellstand erneut anfordern.`,
    state.testReportOnly && "Liefere jetzt den Abschlussbericht deiner Rolle anhand der vorhandenen Nachweise. Falls ein Nachweis fehlt, benenne ihn im Bericht.",
    state.sourceChecksum && `Aktueller Quellstand: sha256:${state.sourceChecksum}.`,
    `Passende Testnachweise für diesen Quellstand und diese Testumgebung: ${verified.map(result => `${result.name} (${result.status}, ${result.at}, Protokoll ${result.log || "nicht erfasst"})`).join("; ") || "keine"}.`,
    serviceStatus && `Direkt vom Agentendienst gemessen: erreichbar, gestartet am ${serviceStatus.startedAt}, Prozess ${serviceStatus.pid}, beim Start geladene Programmfassung ${serviceStatus.runtimeRevision}. Der aktuelle Projektquellstand oben ist ein eigener Messwert. Nutze diesen Dienststatus auch dann, wenn deine isolierte Rolle den lokalen Port nicht abfragen kann.`,
    "Beachte die Regeln des angegebenen Projekts. Beschränke Änderungen auf den freigegebenen Schritt und seinen Projektordner. Bewahre fremde Änderungen, Aufgabenverläufe und Zugangsdaten. Führe keine Pushes aus. Commits und Dienstneustarts brauchen einen Auftrag oder eine bereits erteilte Dauerfreigabe für den konkreten Dienst. Frühere Beiträge sind Kontext. Halte den Bericht unter 20.000 Zeichen.",
    `Projekt: ${task.projectPath}\nAuftrag: ${task.description || task.title}\nAktueller Schritt: ${state.topic}`,
    latestTests.length && `Letzter gespeicherter Testlauf dieses Arbeitsschritts und Nachweise deiner Rolle:\n${latestTests.map(formatTest).join("\n\n")}`,
    `Planberatung endet bei Konsens, spätestens nach ${maxPlanRounds} vollständigen Runden. Ein offener fachlicher Einwand stoppt den betroffenen Schritt.`,
    clarifications.length && `Vollständige Nutzerklarstellungen in zeitlicher Reihenfolge, die neuere Klarstellung gilt bei Konflikten:\n${clarifications.join("\n\n")}`,
    "Der Nutzer ist Projektowner und erteilt den Auftrag. Der Agent ist für technische Entscheidungen, Planung, Umsetzung und Tests verantwortlich. Die unabhängige Bestätigung startet den ersten und jeden weiteren Arbeitsschritt im erteilten Auftrag. Hole eine Entscheidung des Projektowners nur für eine wesentliche Abweichung vom gewünschten Ergebnis oder Umfang, neue Rechte oder irreversible Aktionen ein. Produktänderungen, die der Nutzer bereits beauftragt hat, sind Teil des Auftrags. Formuliere bei einer notwendigen Frage die konkrete Entscheidung und ihre Folgen.",
    state.plan && `Maßgeblicher vollständiger Plan:\n${state.plan}`,
    task.pauseContext && `Gespeicherter Fortsetzungspunkt (mit aktuellem Stand abgleichen):\n${task.pauseContext}`,
    state.takeover && state.phase !== state.takeover.review && `Die Gegenrolle hat ein Anbieterlimit. Übernimm jetzt die noch offenen Arbeiten im bestätigten Umfang. Prüfe den tatsächlichen Stand, schließe Lücken und dokumentiere die Nachweise. Keine Selbstabnahme. Bei vollständig erledigtem Umfang genügt der aktualisierte Bericht.\n${state.takeover.topic}\nBisheriger Bericht: ${state.result || state.plan || "keiner"}`,
    state.adviceHandoff && `Technischer Korrekturauftrag aus der Beratung im bestehenden Plan. Prüfe den Befund und die Grenzen des bestätigten Auftrags selbst. Bei einer erforderlichen neuen Entscheidung keine Änderung ausführen. Belege das Ergebnis der Korrektur anhand des Prüfkriteriums.\n${state.adviceHandoff}`,
    latestReview && `Vollständiger Prüfbefund:\n${latestReview}`,
    currentResult && `Vollständiger Umsetzungsbericht:\n${currentResult}`
  ].filter(Boolean).join("\n\n");
  const fits = text => text.length <= 60_000 && Buffer.byteLength(text) <= 120_000;
  const status = task.statusReport?.text;
  const memory = [state.pendingReport && `Dein vorheriger Bericht vor der Testanforderung:\n${state.pendingReport}`,
    status && `Letzte Statusprüfung zum Originalauftrag (historischer Beleg):\n${status.slice(0, 4000)}`,
    recentTests.length && `Frühere Testläufe dieses Arbeitsschritts:\n${recentTests.map(formatTest).join("\n\n")}`,
    task.projectMemory?.slice(-5000), ...state.evidence].filter(Boolean).join("\n");
  const omitted = memory ? "\n\n[Früherer Kontext ausgelassen. Pflichtinhalte sind vollständig. Ein vorheriger Testbericht kann ausgelassen sein.]" : "";
  if (!fits(required + omitted)) {
    const size = required + omitted;
    throw failed({ kind: "context", retryAt: null, message: `Der vollständige Pflichtkontext ist zu groß (${size.length} Zeichen, ${Buffer.byteLength(size)} Bytes; erlaubt sind 60000 Zeichen und 120000 Bytes). Der Stand ist gesichert. Bitte den Schritt eingrenzen.` });
  }
  if (!memory) return required;
  const shortened = status?.length > 4000 || task.projectMemory?.length > 5000;
  const extended = `${required}\n\nBestätigter früherer Kontext:\n${shortened ? "[Früherer Kontext gekürzt. Pflichtinhalte sind vollständig.]\n" : ""}${memory}`;
  return fits(extended) ? extended : required + omitted;
}

export function canHandOff(task) {
  if (task.pendingDecision || task.pendingPlanApproval || task.pausedBefore || task.stopRequested) return false;
  const state = task.pilot;
  if (!state) return task.status === "Fertig" && Boolean(task.approvedPlan?.trim() && task.approvedPlanAt);
  if (!state.plan?.trim() || state.pausedBefore || state.pendingTest || state.pendingNote || state.failure?.stalled ||
      !["implementation", "codeReview"].includes(state.phase)) return false;
  return state.status === "done" || (state.status === "paused" && ["budget", "tests", "review"].includes(state.failure?.kind));
}

export function adviceFinding(answer) {
  const text = answer.trim();
  if (/^(?:ENTSCHEIDUNG|BLOCKIERT|NEUPLANUNG|ÄNDERUNGSVORSCHLAG)\b/im.test(text)) return null;
  const lines = text.split(/\r?\n/).map(line => line.trim());
  if (lines.filter(line => line === "UMSETZUNG ANFORDERN").length !== 1 ||
      lines.at(-4) !== "UMSETZUNG ANFORDERN" || lines.filter(line => line.startsWith("```")).length % 2) return null;
  const fields = lines.slice(-3);
  return ["BEFUND", "KORREKTUR", "PRÜFUNG"].every((key, index) =>
    fields[index].startsWith(key + ": ") && fields[index].length <= 2000) ? fields.join("\n") : null;
}

function takeOver(task, state, topic = "") {
  const failure = state.failure;
  if (failure?.kind !== "limit" || state.status !== "paused" || state.pausedBefore ||
      state.pendingTest || state.pendingNote || task.pendingDecision || task.stopRequested ||
      state.takeover || failure.actor !== pilotActor(state)) return false;
  const roles = { ...pilotRoles(state) };
  const author = state.phase.startsWith("plan") ? "plan" : "implementation";
  const review = author === "plan" ? "planReview" : "codeReview";
  if (topic && state.phase !== "codeReview") return false;
  if (state.phase === review && !(author === "plan" ? state.plan : state.result)) return false;
  if (state.phase === author) {
    // A previous contributor must never become the independent reviewer.
    if (author === "implementation" && (state.result || state.codeRounds || !state.unchangedAtLimit)) return false;
    if (author === "plan" && (state.plan || state.planRounds)) return false;
    [roles[author], roles[review]] = [roles[review], roles[author]];
  }
  if (roles[author] === roles[review]) return false;
  state.takeover = { startedAt: Date.now(), failure: { ...failure }, review, topic };
  transitionStatus(state, "running");
  Object.assign(state, { roles, phase: author, failure: null, pid: null,
    liveResultsFrom: state.testResults?.length || 0, testRequests: [], testTurnRuns: 0,
    testTurnEvidence: [], blockedTestRequests: [], reportTurns: 0, pendingReport: "" });
  for (const key of ["testReportOnly","reportSourceChecksum","reportOnlyTest","reportOnlyChanged"]) delete state[key];
  const at = new Date().toISOString();
  if (topic) (task.discussion ??= []).push({ at, role: "Du", text: topic });
  (task.discussion ??= []).push({ at, role: "System", text:
    "Anbieterlimit bei " + pilotNames[failure.actor] + ". " + pilotNames[roles[author]] +
    " übernimmt die offene Arbeit. Die unabhängige Prüfung durch " + pilotNames[roles[review]] + " bleibt offen." });
  return true;
}

export function createPilot({ active, persist, isBusy, processAlive, selection, effortSelection = () => ({}), transport, runTest, checksumSource, writeNote, serviceStatus, testEnvironment, readUsage }) {
  async function run(task, state, controller) {
    try {
      while (state.status === "running") {
        controller.signal.throwIfAborted();
        if (state.pendingTest) {
          const { name, onlyIfPassed, report } = state.pendingTest;
          if (!runTest) throw failed({ kind: "tests", message: "Der Docker-Testdienst ist nicht verfügbar.", retryAt: null });
          const actor = pilotNames[pilotActor(state)];
          const environment = testEnvironment ? await testEnvironment() : undefined;
          const result = await runTest({ task, name, signal: controller.signal, environment });
          (state.metrics ??= { modelCalls: 0, dockerRuns: 0, modelMs: 0 }).dockerRuns++;
          (task.discussion ??= []).push({ at: result.at, role: "System", text: `Docker-Test ${name} · ${actor}: ${
            result.status === "passed" ? "bestanden" : result.status === "failed" ? "fehlgeschlagen" : "nicht ausführbar"}.\n${
            result.scope === "live-target" ? "Prüfbereich: laufendes M4-Testsystem, Identität im Protokoll" : `Quellstand: ${result.checksum ? `sha256:${result.checksum} (${result.entries ?? "?"} Einträge)` : "nicht erfasst"}`}\n${result.log || ""}\n${result.tail || ""}` });
          (state.testResults ??= []).push({ ...result, actor, ...(result.scope === "live-target" ? { step: state.step } : {}) });
          state.pendingReport = state.pendingTest.report || state.pendingReport || "";
          state.testTurnRuns = (state.testTurnRuns || 0) + 1;
          state.lastTestSourceChecksum = result.checksum || state.pendingTest.requestedChecksum || null;
          const testedKey = `${name}:${state.lastTestSourceChecksum || "unavailable"}`;
          const requestedKey = `${name}:${state.pendingTest.requestedChecksum || "unavailable"}`;
          state.testTurnEvidence = [...new Set([...(state.testTurnEvidence || []), testedKey, requestedKey])];
          if (state.pendingTest.reportOnlyAfter) {
            state.testReportOnly = true;
            state.reportSourceChecksum = state.lastTestSourceChecksum;
            state.reportOnlyTest = name;
          }
          if (result.status === "blocked") {
            state.blockedTestRequests ??= [];
            state.blockedTestRequests.push(`${name}:${state.pendingTest.requestedChecksum || "unavailable"}`);
          }
          delete state.pendingTest;
          state.revision++;
          if (!controller.signal.aborted) completeTestedImplementation(state, report, result);
          if (onlyIfPassed && result.status !== "passed" && !controller.signal.aborted) {
            pauseForReview(state, "Der Docker-Test ist nicht bestanden. Der Prüfbefund und das Testprotokoll sind gespeichert.");
          }
          await persist(task);
          continue;
        }
        if (state.pendingNote) {
          try { state.noteFile = await writeNote(task.projectPath, state.pendingNote); }
          catch {
            throw failed({ kind: "notes", message: "Der bestätigte Plan konnte im Projektordner Agenten-Vermerke nicht gespeichert werden. Prüfe den Ordner und setze den Schritt fort.", retryAt: null });
          }
          state.pendingNote = null;
          transitionStatus(state, state.phase === "implementation" ? "running" : "approval");
          state.revision++;
          await persist(task);
          continue;
        }
        if (state.takeover?.review === state.phase) {
          const { failure: saved, startedAt } = state.takeover;
          const due = Date.parse(saved.retryAt);
          let ready = due <= Date.now();
          if (!Number.isFinite(due) && readUsage) {
            const usage = await Promise.resolve().then(readUsage).catch(() => null);
            const windows = usesCodex(saved.actor) ? usage?.codex : usage?.claude;
            ready = Boolean(windows?.length && windows.every(w => w.observedAt >= startedAt &&
              w.remaining > 0 && (!w.resetsAt || w.resetsAt > Date.now())));
          }
          controller.signal.throwIfAborted();
          delete state.takeover;
          if (!ready) {
            transitionStatus(state, "paused");
            state.failure = saved;
            state.revision++;
            await persist(task);
            return;
          }
        }
        const actor = pilotActor(state);
        if (state.testActor !== actor) {
          state.testActor = actor;
          state.blockedTestRequests = [];
          state.testTurnEvidence = [];
          state.reportTurns = 0;
        }
        const clarifications = userClarifications(task);
        if (checksumSource) {
          try {
            const source = await checksumSource(task.projectPath, task);
            state.sourceChecksum = typeof source === "string" ? source : source?.checksum || null;
          } catch { state.sourceChecksum = null; }
        }
        if (testEnvironment) {
          const hasCandidate = state.testResults?.some(result => result.checksum && result.checksum === state.sourceChecksum && result.environment);
          state.testEnvironment = hasCandidate ? (await testEnvironment())?.key || null : null;
        }
        const reportOnlyTest = state.reportOnlyTest || state.testRequests?.at(-1);
        const sameReportOnlySource = state.testReportOnly && state.reportSourceChecksum === state.sourceChecksum;
        const testTurnEvidence = new Set(state.testTurnEvidence || []);
        for (const key of state.blockedTestRequests || []) testTurnEvidence.add(key);
        const hasReusableResult = name => Boolean(matchingTest(state, name));
        let testCommands = runTest?.commandsFor ? await runTest.commandsFor(task.projectPath, task).catch(() => ({})) : undefined;
        const configuredTests = () => testCommands ? Object.keys(testCommands) : ["regression", "browser"];
        let availableTests = runTest && (state.testTurnRuns || 0) < maxDockerRunsPerTurn
          ? configuredTests().filter(name => !(sameReportOnlySource && name === reportOnlyTest) &&
            !hasReusableResult(name) &&
            !testTurnEvidence.has(`${name}:${state.sourceChecksum || "unavailable"}`) &&
            (state.sourceChecksum || !state.testRequests?.includes(name))) : [];
        const promptSourceChecksum = state.sourceChecksum;
        const metrics = state.metrics ??= { modelCalls: 0, dockerRuns: 0, modelMs: 0 };
        const modelPrompt = promptFor(task, state, clarifications, availableTests, serviceStatus, testCommands);
        const callStarted = Date.now();
        metrics.modelCalls++;
        await persist(task);
        delete state.unchangedAtLimit;
        let answer = (await transport(actor, state.phase, modelPrompt, {
          signal: controller.signal,
          onChild: async pid => { state.pid = pid || null; await persist(task); },
          model: state.models?.[actor],
          effort: state.efforts?.[actor],
          task
        }).catch(async error => {
          if (error?.failure?.kind === "limit" && state.phase === "implementation" && promptSourceChecksum && checksumSource) {
            const now = await Promise.resolve().then(() => checksumSource(task.projectPath, task)).catch(() => null);
            state.unchangedAtLimit = (now?.checksum || now) === promptSourceChecksum;
          }
          throw error;
        }).finally(() => { metrics.modelMs += Date.now() - callStarted; })).trim();
        if (controller.signal.aborted) throw controller.signal.reason;
        if (checksumSource) {
          try {
            const source = await checksumSource(task.projectPath, task);
            state.sourceChecksum = typeof source === "string" ? source : source?.checksum || null;
          } catch { state.sourceChecksum = null; }
        }
        state.receivedClarifications = clarifications.length;
        // A verdict issued without the latest input cannot close the task.
        if (state.phase === "codeReview" && reviewMark(answer) === "BESTÄTIGT" &&
            userClarifications(task).length !== clarifications.length) {
          (task.discussion ??= []).push({ at: new Date().toISOString(), role: pilotNames[actor], pilotActor: actor,
            text: "Zwischenstand vor der letzten Klarstellung. Prüfung wird aktualisiert.\n" + answer });
          state.pid = null;
          state.revision++;
          await persist(task);
          continue;
        }
        const sourceChangedSincePrompt = state.sourceChecksum !== promptSourceChecksum;
        if (state.testReportOnly && state.reportSourceChecksum !== state.sourceChecksum &&
            (state.testTurnRuns || 0) < maxDockerRunsPerTurn) {
          delete state.testReportOnly;
          delete state.reportSourceChecksum;
          delete state.reportOnlyTest;
          state.reportOnlyChanged = true;
        }
        // A model can change files during its turn. Recalculate availability against
        // that post-turn source so a failed/blocked test on A does not block testing B.
        if (sourceChangedSincePrompt || state.reportOnlyChanged) {
          if (runTest?.commandsFor) testCommands = await runTest.commandsFor(task.projectPath, task).catch(() => ({}));
          availableTests = runTest && (state.testTurnRuns || 0) < maxDockerRunsPerTurn
            ? configuredTests().filter(name => !hasReusableResult(name) &&
              !testTurnEvidence.has(`${name}:${state.sourceChecksum || "unavailable"}`) &&
              (state.sourceChecksum || !state.testRequests?.includes(name))) : [];
        }
        if (!answer || answer.length > 20_000) throw failed({ kind: "error", message: "Die Antwort fehlt oder überschreitet 20.000 Zeichen.", retryAt: null });
        const lines = answer.split(/\r?\n/);
        const lastNonempty = lines.findLastIndex(line => line.trim());
        const requestMatch = lastNonempty >= 0 && lines[lastNonempty].trim().replace(/^\*\*(.*)\*\*$/, "$1").replace(/^`(.*)`$/, "$1").match(/^TEST AUSFÜHREN: (regression|browser)$/i);
        let test = requestMatch?.[1]?.toLowerCase();
        const reusableForPrompt = test && matchingTest(state, test);
        const reportTurnLimitReached = test && (
          (state.testTurnRuns || 0) >= maxDockerRunsPerTurn && !availableTests.includes(test) ||
          (state.reportTurns || 0) >= maxReportTurnsPerTurn &&
            (!availableTests.includes(test) || Boolean(reusableForPrompt))
        );
        const repeatedReportOnlyTest = test && (reportTurnLimitReached || Boolean(lines.slice(0, lastNonempty).join("\n").trim()) &&
          state.testReportOnly && state.reportSourceChecksum === state.sourceChecksum &&
          test === (state.reportOnlyTest || state.testRequests?.at(-1)));
        if (test && repeatedReportOnlyTest) {
          const report = lines.slice(0, lastNonempty).join("\n").trim();
          if (report) {
            answer = report;
            test = null;
          } else if (state.phase === "implementation") {
            const evidence = (state.testResults || []).filter(result => result.actor === pilotNames[actor])
              .map(result => `${result.name}: ${result.status}${result.checksum ? ` (sha256:${result.checksum})` : ""}`).join(", ");
            answer = state.pendingReport
              ? `[Bericht vor der Testanforderung]\n${state.pendingReport}\n\n[Testnachweise des Dienstes: ${evidence || "keine"}.]`
              : `[Kein Modellbericht geliefert. Ersatzbericht des Dienstes; Testnachweise: ${evidence || "keine"}.]`;
            test = null;
          } else {
            throw failed({ kind: "tests", message: "Der Berichtszug lieferte keinen Bericht; der Dienst erfindet in dieser Phase keinen Plan oder Prüfspruch.", retryAt: null });
          }
        }
        if (test && runTest) {
          if (state.testReportOnly && !repeatedReportOnlyTest) {
            delete state.testReportOnly;
            delete state.reportSourceChecksum;
            delete state.reportOnlyTest;
          }
          const verdict = ["planReview", "codeReview"].includes(state.phase) ? reviewMark(answer) : "";
          const finding = ["ÄNDERUNG", "NEUPLANUNG", "ENTSCHEIDUNG", "BLOCKIERT"].includes(verdict);
          if (finding) {
            const report = lines.slice(0, lastNonempty).join("\n").trim();
            const findingText = report || answer;
            (task.discussion ??= []).push({ at: new Date().toISOString(), role: pilotNames[actor], pilotActor: actor, text: findingText });
            state.pendingReport = "";
            const phase = state.phase;
            state.pid = null;
            advance(state, findingText);
            delete state.testReportOnly;
            delete state.reportSourceChecksum;
            delete state.reportOnlyTest;
            delete state.reportOnlyChanged;
            state.revision++;
            if (state.phase !== phase) {
              state.testRequests = [];
              state.testTurnRuns = 0;
              delete state.testReportOnly;
              delete state.reportSourceChecksum;
              delete state.reportOnlyTest;
            }
            await persist(task);
            continue;
          }
          const report = lines.slice(0, lastNonempty).join("\n").trim();
          if (report) (task.discussion ??= []).push({ at: new Date().toISOString(), role: pilotNames[actor], pilotActor: actor, text: report });
          if (checksumSource) {
            try {
              const source = await checksumSource(task.projectPath, task);
              state.sourceChecksum = typeof source === "string" ? source : source?.checksum || null;
            } catch { state.sourceChecksum = null; }
          }
          const requestedChecksum = state.sourceChecksum;
          const turnEvidenceKey = `${test}:${requestedChecksum || "unavailable"}`;
          const alreadyDelivered = testTurnEvidence.has(turnEvidenceKey);
          const reusable = matchingTest(state, test);
          if (alreadyDelivered) {
            state.reportTurns = (state.reportTurns || 0) + 1;
            state.testReportOnly = true;
            state.pendingReport = report || state.pendingReport || "";
            state.reportSourceChecksum = requestedChecksum;
            state.reportOnlyTest = test;
            state.revision++;
            await persist(task);
            continue;
          }
          if (reusable) {
            if (completeTestedImplementation(state, report, reusable)) {
              state.revision++;
              await persist(task);
              continue;
            }
            state.reportTurns = (state.reportTurns || 0) + 1;
            (state.testResults ??= []).push({ ...reusable, actor: pilotNames[actor], reused: true });
            state.testTurnEvidence = [...new Set([...(state.testTurnEvidence || []), turnEvidenceKey])];
            state.pendingReport = report || state.pendingReport || "";
            state.testReportOnly = true;
            state.reportSourceChecksum = requestedChecksum;
            state.reportOnlyTest = test;
            state.revision++;
            await persist(task);
            continue;
          }
          if (!availableTests.includes(test)) {
            state.reportTurns = (state.reportTurns || 0) + 1;
            state.testReportOnly = true;
            state.pendingReport = report || state.pendingReport || "";
            state.reportSourceChecksum = requestedChecksum;
            state.reportOnlyTest = test;
            state.revision++;
            await persist(task);
            continue;
          }
          const blockedKey = `${test}:${requestedChecksum || "unavailable"}`;
          const sameBlocked = (state.blockedTestRequests || []).includes(blockedKey);
          if (sameBlocked) {
            state.reportTurns = (state.reportTurns || 0) + 1;
            state.testReportOnly = true;
            state.pendingReport = report || state.pendingReport || "";
            state.reportSourceChecksum = requestedChecksum;
            state.reportOnlyTest = test;
            state.revision++;
            await persist(task);
            continue;
          }
          state.testRequests ??= [];
          state.testRequests.push(test);
          state.pendingTest = { name: test, report, requestedChecksum, reportOnlyAfter: state.reportOnlyChanged === true };
          delete state.reportOnlyChanged;
          state.pid = null;
          state.revision++;
          await persist(task);
          continue;
        }
        delete state.pendingReport;
        delete state.testReportOnly;
        delete state.reportSourceChecksum;
        delete state.reportOnlyTest;
        delete state.reportOnlyChanged;
        (task.discussion ??= []).push({ at: new Date().toISOString(), role: pilotNames[actor], pilotActor: actor, text: answer });
        state.pid = null;
        const phase = state.phase;
        if (phase === "plan") state.planMessageCount = clarifications.length;
        if (phase === "planReview" && (state.planMessageCount ?? clarifications.length) !== userClarifications(task).length) {
          state.review = answer;
          delete state.userApprovedPlan;
          transitionPhase(state, "plan");
          state.revision++;
          await persist(task);
          continue;
        }
        const previousPhase = state.phase;
        advance(state, answer);
        if (state.phase !== previousPhase) {
          state.testRequests = [];
          state.testTurnRuns = 0;
          state.testTurnEvidence = [];
          state.pendingReport = "";
          delete state.testReportOnly;
          delete state.reportSourceChecksum;
          delete state.reportOnlyTest;
        }
        state.revision++;
        if (writeNote && phase === "planReview" && state.phase === "implementation") {
          state.pendingNote = confirmedPlanFile(task, state, actor);
          transitionStatus(state, "running");
        }
        if (state.status === "done") {
          metrics.elapsedMs = Math.max(0, Date.now() - Date.parse(state.topicAt || new Date().toISOString()));
          const totals = task.pilotMetrics ??= [];
          const previous = totals.findIndex(entry => entry.step === state.step);
          if (previous < 0) totals.push({ step: state.step, ...metrics });
          else totals[previous] = { step: state.step, ...metrics };
          delete state.adviceHandoff;
          task.discussion.push({ at: new Date().toISOString(), role: "System",
            text: `Schritt ${state.step} abgeschlossen. ${metrics.modelCalls} Modellaufrufe und ${metrics.dockerRuns} Docker-Läufe in ${Math.round(metrics.elapsedMs / 1000)} Sekunden.` });
        }
        await persist(task);
        const nextTopic = state.status === "done" && /^NÄCHSTER SCHRITT:[ \t]*(.+)$/m.exec(answer)?.[1]?.trim();
        if (nextTopic) {
          const revision = state.revision + 1;
          state = newStep(state, nextTopic, state.autoRetry);
          state.models = selection();
          state.efforts = effortSelection();
          state.revision = revision;
          task.pilot = state;
          await persist(task);
        }
      }
    } catch (error) {
      state.pid = null;
      transitionStatus(state, "paused");
      state.failure = controller.signal.aborted ? { kind: "stopped", message: "Arbeitsschritt gestoppt.", retryAt: null }
        : error?.failure || { kind: "error", message: "Die Verbindung zur Instanz wurde unterbrochen.", retryAt: null };
      state.failure.suggestion ??= failureGuidance(state.failure);
      state.failure.actor = pilotActor(state);
      if (state.failure.kind === "limit" && !state.bridged && !controller.signal.aborted &&
          !(Date.parse(state.failure.retryAt) <= Date.now()) && takeOver(task, state)) {
        state.bridged = true;
        state.revision++;
        await persist(task);
        return run(task, state, controller);
      }
      state.revision++;
      await persist(task);
    }
  }

  // Only the internal advisor transition can request a direct implementation.
  const fromAdvice = Symbol("advisor handoff");
  async function act(task, input, previousEvidence = []) {
    const current = task.pilot;
    if (input.action === "stop") {
      const controller = active.get(task.id)?.controller;
      if (!controller) return "Der Pilot arbeitet gerade nicht.";
      controller.abort();
      return null;
    }
    if (isBusy(task)) return "In diesem Projekt arbeitet bereits eine Instanz.";
    if (current && input.revision !== current.revision) return "Der Schritt hat sich geändert. Bitte aktualisieren.";
    if (current?.pid && processAlive(current.pid)) return "Der frühere Arbeitsprozess läuft noch. Bitte zuerst beenden.";
    let state = current;
    if (input.action === "takeover") {
      const topic = typeof input.topic === "string" && input.topic.trim();
      if (!current || !topic || topic.length > 20000 || !takeOver(task, current, topic)) return "Keine offene Prüfung mit Anbieterlimit.";
      state.bridged = true;
    } else if (input.action === fromAdvice) {
      if (!canHandOff(task)) return "Der aktuelle Schritt erlaubt keine direkte Korrektur.";
      state = { ...current, phase: "implementation", adviceHandoff: input.finding,
        liveResultsFrom: current.testResults?.length || 0,
        testRequests: [], testTurnRuns: 0, testTurnEvidence: [], blockedTestRequests: [], pendingReport: "" };
      for (const key of ["testReportOnly", "reportSourceChecksum", "reportOnlyTest", "reportOnlyChanged"]) delete state[key];
      const roles = pilotRoles(state);
      (task.discussion ??= []).push({ at: new Date().toISOString(), role: "System",
        text: `Beratung übergibt die Korrektur an ${pilotNames[roles.implementation]}. Anschließend prüft ${pilotNames[roles.codeReview]} das Ergebnis.` });
    } else if (input.action === "start" && (!current || current.status === "done")) {
      const topic = typeof input.topic === "string" ? input.topic.trim() : "";
      if (topic.length > 20_000 || (!topic && current)) return "Bitte ein Thema mit maximal 20.000 Zeichen für den nächsten Schritt angeben.";
      state = newStep(current, topic || task.title, input.autoRetry === true);
      if (!current) state.evidence = [...new Set(previousEvidence)].slice(-8);
      state.models = selection();
      state.efforts = effortSelection();
      state.revision = (current?.revision || 0) + 1;
    } else if (["recheck-approval", "approve"].includes(input.action) && mayConfirmPilotPlan(current)) {
      transitionPhase(state, "planReview");
    } else if (input.action === "test-review" && runTest && current?.phase === "codeReview" && current.status === "paused" &&
        ["tests", "review"].includes(current.failure?.kind)) {
      const commands = await runTest.commandsFor?.(task.projectPath, task).catch(() => ({}));
      const name = "regression";
      if (isBusy(task)) return "In diesem Projekt arbeitet bereits eine Instanz.";
      if (name === "regression" && (current.failure.kind !== "review" || commands && !commands.regression)) {
        return "Für dieses Projekt ist kein Docker-Regressionstest eingerichtet.";
      }
      state.pendingTest = { name, ...(name === "regression" ? { onlyIfPassed: true } : {}) };
      delete state.testRequests;
      state.testTurnRuns = 0;
      state.testTurnEvidence = [];
      state.blockedTestRequests = [];
    } else if (input.action === "revise" && (["approval", "decision"].includes(current?.status) ||
        current?.status === "paused" && ["context", "review"].includes(current.failure?.kind))) {
      const direction = typeof input.topic === "string" ? input.topic.trim() : "";
      if (direction.length > 20_000) return "Der Text darf höchstens 20.000 Zeichen lang sein.";
      if (!direction) return "Bitte die Entscheidung oder Korrektur angeben.";
      if (state.failure?.kind !== "context" || task.discussion?.at(-1)?.role !== "Du" ||
          task.discussion.at(-1).text !== direction) {
        (task.discussion ??= []).push({ at: new Date().toISOString(), role: "Du", text: direction, messageId: input.messageId });
      }
      state.reportTurns = 0;
      if (state.status === "paused") {
        // Narrow the step: keep the oversized state as a checkpoint and plan the smaller part anew.
        const { topic, phase, plan, review, result } = state;
        (task.pilotCheckpoints ??= []).push({ at: new Date().toISOString(), step: state.step, topic, phase, plan, review, result });
        Object.assign(state, { topic: direction, phase: "plan", plan: "", review: "", result: "" });
        delete state.pausedBefore;
      }
      delete state.userApprovedPlan;
      if (state.phase === "planReview") transitionPhase(state, "plan");
      else if (state.phase === "codeReview") transitionPhase(state, "plan");
      state.noteFile = null;
      delete state.adviceHandoff;
      delete state.lastFindingChecksum;
      state.planRounds = 0;
      state.codeRounds = 0;
    } else if (["resume", "auto"].includes(input.action) && current?.status === "paused") {
      const due = Date.parse(current.failure?.retryAt);
      if (due > Date.now()) return "Die gemeldete Rücksetzzeit ist noch nicht erreicht.";
      if (input.action === "resume" && state.failure?.kind !== "budget") {
        state.testTurnEvidence = [];
        state.reportTurns = 0;
      }
      if (input.action === "auto") {
        if (!current.autoRetry || !Number.isFinite(due) || current.automaticAttempts >= maxRetries) return "Automatischer Versuch ist nicht verfügbar.";
        state.automaticAttempts++;
      }
      if (state.pausedBefore) {
        transitionStatus(state, state.pausedBefore);
        state.revision++;
        delete state.pausedBefore;
        await persist(task);
        return null;
      }
      if (state.failure?.kind === "review") {
        state.planRounds = 0;
        state.codeRounds = 0;
        delete state.lastFindingChecksum;
      }
      if (state.failure?.kind === "tests") {
        state.blockedTestRequests = [];
        state.testTurnRuns = 0;
        delete state.testReportOnly;
        delete state.reportSourceChecksum;
        delete state.reportOnlyTest;
        delete state.reportOnlyChanged;
      }
      if (state.failure?.kind === "tests" && state.failure.message === repeatedTestPause) {
        state.testRequests = [...new Set((state.testResults || [])
          .filter(result => result.actor === pilotNames[pilotActor(state)]).map(result => result.name))];
        state.testReportOnly = true;
        state.reportSourceChecksum = state.sourceChecksum || null;
      }
    } else return "Diese Aktion ist für den aktuellen Schritt nicht verfügbar.";
    if (input.action !== "auto" && state.failure?.kind !== "budget") state.reportTurns = 0;
    transitionStatus(state, "running");
    state.failure = null;
    state.pid = null;
    state.revision++;
    task.pilot = state;
    const controller = new AbortController();
    active.set(task.id, { task, controller, pilot: true });
    try {
      await persist(task);
    } catch (error) {
      active.delete(task.id);
      throw error;
    }
    void run(task, state, controller).catch(error => console.error("Pilot konnte nicht gespeichert werden:", error.code || "storage"))
      .finally(() => active.delete(task.id));
    return null;
  }

  return { act, handOff: (task, finding, revision) => act(task, { action: fromAdvice, finding, revision }) };
}
