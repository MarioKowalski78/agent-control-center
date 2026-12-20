import nodeTest from "node:test";
// These integration fixtures require POSIX executables, modes or archive semantics.
const test = (name, options, fn) => {
  if (typeof options === "function") { fn=options; options={}; }
  return nodeTest(name, {...options, ...(process.platform === "win32" ? {skip:"POSIX integration fixture"} : {})}, fn);
};
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { execFileSync, spawn } from "node:child_process";
import net from "node:net";
import { fileURLToPath } from "node:url";

const project = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const realTasks = path.join(project, "data", "tasks.json");

async function freePort() {
  const probe = net.createServer();
  await new Promise((resolve, reject) => probe.listen(0, "127.0.0.1", resolve).once("error", reject));
  const { port } = probe.address();
  await new Promise((resolve, reject) => probe.close(error => error ? reject(error) : resolve()));
  return port;
}

const sha256 = value => createHash("sha256").update(value).digest("hex");

test("Alle vier Chat-Empfänger erreichen ihre Rolle in beiden Abläufen", async () => {
  const dataDir = await mkdtemp(path.join(tmpdir(), "acc-recipients-"));
  const mock = path.join(dataDir, "mock-cli");
  const calls = path.join(dataDir, "calls.jsonl");
  await writeFile(mock, `#!${process.execPath}
const fs = require("node:fs");
const args = process.argv.slice(2);
fs.appendFileSync(process.env.ACC_TEST_CALLS, JSON.stringify({model:args[args.indexOf("--model")+1], claude:args.includes("-p")}) + "\\n");
console.log(JSON.stringify({type:"result",result:"Testantwort"}));
`, { mode: 0o755 });
  const baseTask = { title:"Test", description:"Test", projectPath:dataDir, status:"neu", discussion:[], logs:[], reports:[], createdAt:new Date().toISOString() };
  await writeFile(path.join(dataDir, "tasks.json"), JSON.stringify([
    {...baseTask,id:"legacy"}, {...baseTask,id:"pilot",pilot:{status:"done",phase:"codeReview",step:1,plan:""}},
    {...baseTask,id:"queued",pilot:{status:"done",phase:"codeReview",step:1,plan:""},
      discussion:[{role:"Du",text:"Was ist offen?",messageId:"queued-question",recipient:"claude-code",advice:true,directedAdvice:true,queuedAdvisor:true,at:new Date().toISOString()}]}
  ]));
  const port = await freePort();
  const child = spawn(process.execPath, [path.join(project, "server.mjs")], {
    cwd:project, env:{...process.env,ACC_DATA_DIR:dataDir,PORT:String(port),CLAUDE_BIN:mock,CODEX_BIN:mock,ACC_TEST_CALLS:calls}, stdio:"ignore"
  });
  const exited = new Promise(resolve => child.once("exit", resolve));
  try {
    const base = `http://127.0.0.1:${port}`;
    let ready = false;
    for (let i=0; i<60 && !ready; i++) {
      ready = await fetch(base + "/api/health").then(r=>r.ok,()=>false);
      if (!ready) await new Promise(resolve=>setTimeout(resolve,50));
    }
    assert.ok(ready);
    const roles = ["chatgpt","claude","codex","claude-code"];
    for (const id of ["legacy","pilot"]) {
      for (const model of roles) {
        const response = await fetch(`${base}/api/tasks/${id}/chat`, {
          method:"POST", headers:{"content-type":"application/json"},
          body:JSON.stringify({model,message:id==="pilot" ? "Starte eine Erklärung des Stands" : "Was ist der Stand?",
            directRecipient:id==="pilot",messageId:id+"-"+model})
        });
        assert.equal(response.status,200, await response.text());
      }
    }
    let tasks;
    for (let i=0;i<100;i++) {
      tasks = await (await fetch(base+"/api/tasks")).json();
      if (tasks.find(t=>t.id==="queued")?.discussion.some(e=>e.answerTo==="queued-question")) break;
      await new Promise(resolve=>setTimeout(resolve,100));
    }
    const invocations = (await readFile(calls,"utf8")).trim().split("\n").map(JSON.parse);
    assert.equal(invocations.length,9);
    assert.equal(invocations.filter(c=>c.claude).length,5);
    for (const task of tasks.filter(t=>t.id!=="queued")) assert.deepEqual(task.discussion.filter(e=>e.role==="Beratung").map(e=>e.advisorRole),roles);
    assert.equal(tasks.find(t=>t.id==="queued").discussion.find(e=>e.answerTo==="queued-question").advisorRole,"claude-code");
  } finally {
    child.kill("SIGTERM");
    await exited;
    await rm(dataDir,{recursive:true,force:true});
  }
});

test("Claude-Prüfung erkennt einen Anmeldefehler im Assistant-Ereignis", async () => {
  const dataDir = await mkdtemp(path.join(tmpdir(), "acc-claude-check-"));
  const mock = path.join(dataDir, "claude");
  await writeFile(mock, `#!${process.execPath}
console.log(JSON.stringify({type:"assistant",is_api_error_message:true,error:"authentication_failed",message:{content:[{type:"text",text:"Failed to authenticate: OAuth session expired"}]}}));
console.log(JSON.stringify({type:"result",subtype:"error_during_execution",is_error:true,errors:[]}));
`, { mode: 0o755 });
  const port = await freePort();
  const child = spawn(process.execPath, [path.join(project, "server.mjs")], {
    cwd: project, env: { ...process.env, ACC_DATA_DIR: dataDir, PORT: String(port), CLAUDE_BIN: mock }, stdio: "ignore"
  });
  const exited = new Promise(resolve => child.once("exit", resolve));
  try {
    const base = `http://127.0.0.1:${port}`;
    let ready = false;
    for (let i = 0; i < 60 && !ready; i++) {
      ready = await fetch(base + "/api/health").then(r => r.ok, () => false);
      if (!ready) await new Promise(resolve => setTimeout(resolve, 50));
    }
    assert.ok(ready);
    const response = await fetch(base + "/api/claude/check", { method: "POST" });
    assert.equal(response.status, 502);
    assert.match((await response.json()).error, /Anmeldung/);
  } finally {
    child.kill("SIGTERM");
    await exited;
    await rm(dataDir, { recursive: true, force: true });
  }
});

test("health reports process state using an isolated data directory", async () => {
  const originalHash = await readFile(realTasks).then(sha256, error => { if (error.code === "ENOENT") return null; throw error; });
  const dataDir = await mkdtemp(path.join(tmpdir(), "acc-health-data-"));
  const port = await freePort();
  const child = spawn(process.execPath, [path.join(project, "server.mjs")], {
    cwd: project,
    env: { ...process.env, ACC_DATA_DIR: dataDir, PORT: String(port) },
    stdio: "ignore"
  });
  try {
    let response;
    let lastError;
    for (let attempt = 0; attempt < 50; attempt++) {
      if (child.exitCode !== null) throw new Error(`Server exited with ${child.exitCode}`);
      try {
        response = await fetch(`http://127.0.0.1:${port}/api/health`);
        break;
      } catch (error) {
        lastError = error;
        await new Promise(resolve => setTimeout(resolve, 100));
      }
    }
    if (!response) throw lastError || new Error("Health endpoint did not become available");
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.deepEqual(Object.keys(body).sort(), ["activeRuns", "ok", "pid", "runtimeRevision", "startedAt", "tasks"]);
    assert.match(body.runtimeRevision, /^[a-f0-9]{64}$/);
    assert.equal(body.ok, true);
    assert.equal(typeof body.startedAt, "string");
    assert.ok(Number.isInteger(body.pid) && body.pid > 0);
    assert.equal(body.tasks, 0);
    assert.equal(body.activeRuns, 0);
    assert.doesNotMatch(JSON.stringify(body), /tasks\.json|\/private\/tmp|title|conversation/i);
    assert.equal(await readFile(realTasks).then(sha256, error => { if (error.code === "ENOENT") return null; throw error; }), originalHash, "real task store changed during test");
  } finally {
    child.kill("SIGTERM");
    await new Promise(resolve => child.once("exit", resolve));
    await rm(dataDir, { recursive: true, force: true });
  }
});

test("health clears activeRuns after a completed or stopped advisor call", async () => {
  const dataDir = await mkdtemp(path.join(tmpdir(), "acc-health-runs-"));
  const mockCli = path.join(dataDir, "mock-codex.sh");
  const port = await freePort();
  await writeFile(mockCli, `#!/bin/sh\ncat <<'EOF'\n{"type":"result","result":"Testantwort"}\nEOF\n`);
  await chmod(mockCli, 0o755);
  const child = spawn(process.execPath, [path.join(project, "server.mjs")], {
    cwd: project,
    env: { ...process.env, ACC_DATA_DIR: dataDir, PORT: String(port), CODEX_BIN: mockCli },
    stdio: "ignore"
  });
  const base = `http://127.0.0.1:${port}`;
  async function waitForHealth(predicate) {
    let last;
    for (let attempt = 0; attempt < 60; attempt++) {
      if (child.exitCode !== null) throw new Error(`Server exited with ${child.exitCode}`);
      try {
        last = await (await fetch(`${base}/api/health`)).json();
        if (predicate(last)) return last;
      } catch {}
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    throw new Error(`Health state did not match; last response: ${JSON.stringify(last)}`);
  }
  async function makeTask(title) {
    const response = await fetch(`${base}/api/tasks`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ title, projectPath: project })
    });
    assert.equal(response.status, 201);
    return response.json();
  }
  async function ask(task) {
    return fetch(`${base}/api/tasks/${task.id}/chat`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "codex", message: "Prüfung" })
    });
  }
  try {
    await waitForHealth(state => state.ok);

    const completedTask = await makeTask("Abgeschlossener Testlauf");
    const completed = await ask(completedTask);
    assert.equal(completed.status, 200);
    assert.equal((await completed.json()).ok, true);
    assert.equal((await waitForHealth(state => state.activeRuns === 0)).activeRuns, 0);
    assert.equal((await waitForHealth(state => state.activeRuns === 0)).activeRuns, 0);

    await writeFile(mockCli, "#!/bin/sh\nexec sleep 30\n");
    await chmod(mockCli, 0o755);
    const stoppedTask = await makeTask("Abgebrochener Testlauf");
    const pending = ask(stoppedTask);
    await waitForHealth(state => state.activeRuns === 1);
    const stopped = await fetch(`${base}/api/tasks/${stoppedTask.id}/stop`, { method: "POST" });
    assert.equal(stopped.status, 202);
    const aborted = await pending;
    assert.equal(aborted.status, 502);
    assert.equal((await waitForHealth(state => state.activeRuns === 0)).activeRuns, 0);
  } finally {
    child.kill("SIGTERM");
    await new Promise(resolve => child.once("exit", resolve));
    await rm(dataDir, { recursive: true, force: true });
  }
});

test("consultation preserves long requests and model replies in both directions", async () => {
  const dataDir = await mkdtemp(path.join(tmpdir(), "acc-consult-"));
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const mockCli = path.join(dataDir, "mock-advisor");
  const callsFile = path.join(dataDir, "calls.jsonl");
  const fullText = (head, end, size = 20_000) => head + "ä".repeat(size - head.length - end.length) + end;
  const original = fullText("Startauftrag\n", "\nEnde des Startauftrags", 4500);
  const request = fullText("Aktuelle Anforderung\n", "\nLetzte Nutzeranforderung");
  const plan = fullText("Plan\n", "\nSchritt 6 und Variante C");
  const critique = fullText("ÄNDERUNGSVORSCHLAG\n", "\nLetzte Ergänzung");
  const revised = fullText("Aktualisierter Plan\n", "\nLetztes Prüfkriterium");
  const tooLong = fullText("Plan\n", "\nEnde", 20_001);
  const repliesFile = path.join(dataDir, "replies.json");
  await writeFile(repliesFile, JSON.stringify(["Verstanden.", "Verstanden.", plan, critique, revised, "KONSENS\nPlan vollständig.", tooLong]));
  await writeFile(mockCli, `#!${process.execPath}
const fs = require("node:fs");
const callsFile = process.env.ACC_TEST_CALLS;
const prompt = process.argv.at(-1);
const index = fs.existsSync(callsFile) ? fs.readFileSync(callsFile, "utf8").trimEnd().split("\\n").length : 0;
const result = JSON.parse(fs.readFileSync(process.env.ACC_TEST_REPLIES, "utf8"))[index];
fs.appendFileSync(callsFile, JSON.stringify(prompt) + "\\n");
console.log(JSON.stringify({ type: "result", result }));
`, { mode: 0o755 });
  const child = spawn(process.execPath, [path.join(project, "server.mjs")], {
    cwd: project,
    env: { ...process.env, ACC_DATA_DIR: dataDir, PORT: String(port), CLAUDE_BIN: mockCli, CODEX_BIN: mockCli,
      ACC_TEST_CALLS: callsFile, ACC_TEST_REPLIES: repliesFile },
    stdio: "ignore"
  });
  const exited = new Promise(resolve => child.once("exit", resolve));
  const post = (url, body) => fetch(base + url, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body)
  });
  const clarification = "Frühere Klarstellung bleibt gültig. " + "x".repeat(1500) + " Letzter Satz der Klarstellung.";
  try {
    let ready = false;
    for (let attempt = 0; attempt < 60 && !ready; attempt++) {
      if (child.exitCode !== null) throw new Error(`Server exited with ${child.exitCode}`);
      ready = await fetch(base + "/api/health").then(response => response.ok, () => false);
      if (!ready) await new Promise(resolve => setTimeout(resolve, 50));
    }
    assert.ok(ready);
    const created = await post("/api/tasks", { title: "Beratungstest", description: original, projectPath: project });
    assert.equal(created.status, 201);
    const endpoint = `/api/tasks/${(await created.json()).id}`;
    const oversized = await post(endpoint + "/chat", { model: "claude", message: request + "!" });
    assert.equal(oversized.status, 400);
    assert.match((await oversized.json()).error, /20\.000 Zeichen/);
    assert.equal((await post(endpoint + "/chat", { model: "codex", message: clarification })).status, 200);
    assert.equal((await post(endpoint + "/chat", { model: "claude", message: request })).status, 200);

    const consultation = await post(endpoint + "/consult");
    assert.equal(consultation.status, 200);
    assert.deepEqual(await consultation.json(), { ok: true, rounds: 2, canImplement: true, consensus: true });
    const readCalls = async () => (await readFile(callsFile, "utf8")).trimEnd().split("\n").map(line => JSON.parse(line));
    const calls = await readCalls();
    assert.equal(calls.length, 6);
    for (const prompt of calls.slice(2)) {
      assert.ok(prompt.length <= 60_000);
      assert.ok(prompt.includes(original));
      assert.ok(prompt.includes(request));
      assert.ok(prompt.includes(clarification));
    }
    assert.ok(calls[3].includes(plan), "Codex receives the entire Claude plan");
    assert.ok(calls[4].includes(critique), "Claude receives the entire Codex critique");
    assert.ok(calls[5].includes(revised), "Codex receives the entire revised plan");
    const task = await (await fetch(base + endpoint)).json();
    assert.ok(task.discussion.some(entry => entry.role === "Du" && entry.text === request));
    for (const reply of [plan, critique, revised]) {
      assert.ok(task.discussion.some(entry => entry.text === reply), "the full model reply is stored");
    }

    const overflow = await post(endpoint + "/chat", { model: "claude", message: "Antwortlimit prüfen" });
    assert.equal(overflow.status, 502);
    assert.match((await overflow.json()).error, /überschreitet 20\.000 Zeichen/);
    const afterOverflow = await (await fetch(base + endpoint)).json();
    assert.ok(!afterOverflow.discussion.some(entry => entry.text === tooLong.slice(0, 20_000)));

    const hugeTask = await post("/api/tasks", { title: "Zu großer Pflichtkontext", description: "x".repeat(60_000), projectPath: project });
    assert.equal(hugeTask.status, 201);
    const blocked = await post(`/api/tasks/${(await hugeTask.json()).id}/consult`);
    assert.equal(blocked.status, 502);
    assert.match((await blocked.json()).error, /Pflichtkontext.*60\.000 Zeichen/);
    assert.equal((await readCalls()).length, 7, "no model call when the required prompt exceeds its limit");
  } finally {
    child.kill("SIGTERM");
    await exited;
    await rm(dataDir, { recursive: true, force: true });
  }
});

test("plan approval keeps full required sections and visibly shortens only older debate", async () => {
  const dataDir = await mkdtemp(path.join(tmpdir(), "acc-plan-handoff-"));
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const mockCli = path.join(dataDir, "mock-codex");
  const promptFile = path.join(dataDir, "prompt.txt");
  const callsFile = path.join(dataDir, "calls.txt");
  const id = "handoff-test";
  const selectedPlan = `Ausgewählter Plan\n${"P".repeat(9_000)}\nLETZTER SATZ DES PLANS`;
  const review = `Codex-Einwand\n${"R".repeat(8_000)}\nLETZTER SATZ DES EINWANDS`;
  const clarification = `Benutzerklarstellung\n${"K".repeat(1_000)}\nLETZTER SATZ DER KLARSTELLUNG`;
  const oldExchange = `Älterer Austausch\n${"A".repeat(30_000)}\nALTES ENDE`;
  await writeFile(mockCli, `#!${process.execPath}\nconst fs = require("node:fs");\nfs.appendFileSync(process.env.ACC_TEST_CALLS, "call\\n");\nfs.writeFileSync(process.env.ACC_TEST_PROMPT, process.argv.at(-1));\nconsole.log(JSON.stringify({type:"result",result:"WEITER\\nGeprüft."}));\n`, { mode: 0o755 });
  // The server chains implementation into a Claude review; that call needs its own test double.
  const mockClaude = path.join(dataDir, "mock-claude");
  const claudeCalls = path.join(dataDir, "claude-calls.txt");
  await writeFile(mockClaude, `#!${process.execPath}\nconst fs = require("node:fs");\nfs.appendFileSync(process.env.ACC_TEST_CLAUDE_CALLS, "call\\n");\nconsole.log(JSON.stringify({type:"result",result:"BLOCKIERT\\nTestende."}));\n`, { mode: 0o755 });
  await writeFile(path.join(dataDir, "tasks.json"), JSON.stringify([
    { id: "origin", title: "Ursprung", projectPath: project, status: "läuft", discussion: [{ role: "Du", text: clarification }] },
    { id, title: "Planübergabe", projectPath: project, originTaskId: "origin", description: "Regressionstest", status: "Planfreigabe nötig", pendingPlanApproval: true,
      planConsensusReport: selectedPlan, planReviewReport: review, planDebate: [{ role: "Codex", text: oldExchange }] },
    { id: "oversized", title: "Zu groß", projectPath: project, status: "Planfreigabe nötig", pendingPlanApproval: true,
      planConsensusReport: "P".repeat(30_000), planReviewReport: "R".repeat(9_000), planDebate: [] },
    { id: "oversized-context", title: "Pflichtkontext zu groß", projectPath: project, description: "D".repeat(45_000), status: "Planfreigabe nötig", pendingPlanApproval: true,
      planConsensusReport: "P".repeat(8_000), planReviewReport: "R".repeat(1_000), planDebate: [] },
    { id: "outdated-plan", title: "Überholter Plan", projectPath: project, status: "Planfreigabe nötig", pendingPlanApproval: true,
      planReport: selectedPlan, reports: [{ role: "Claude", text: selectedPlan }], discussion: [
        { role: "Beratung", model: "sonnet", text: "Plan für die Umsetzung", at: "2026-01-01T10:00:00Z" },
        { role: "Beratung", model: "gpt", text: "KONSENS\nPlan geprüft", at: "2026-01-01T10:01:00Z" },
        { role: "System", text: "Beratung ist nach 1 Runde beendet.", at: "2026-01-01T10:02:00Z" }
      ] }
  ].map(task => ({ ...task, createdAt: "2026-01-01T10:00:00Z" }))));
  const child = spawn(process.execPath, [path.join(project, "server.mjs")], {
    cwd: project,
    env: { ...process.env, ACC_DATA_DIR: dataDir, PORT: String(port), CODEX_BIN: mockCli, CLAUDE_BIN: mockClaude, ACC_TEST_PROMPT: promptFile, ACC_TEST_CALLS: callsFile, ACC_TEST_CLAUDE_CALLS: claudeCalls },
    stdio: "ignore"
  });
  const exited = new Promise(resolve => child.once("exit", resolve));
  try {
    let ready = false;
    for (let attempt = 0; attempt < 60 && !ready; attempt++) {
      if (child.exitCode !== null) throw new Error(`Server exited with ${child.exitCode}`);
      ready = await fetch(base + "/api/health").then(response => response.ok, () => false);
      if (!ready) await new Promise(resolve => setTimeout(resolve, 50));
    }
    assert.ok(ready);
    const response = await fetch(`${base}/api/tasks/${id}/plan-approval`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ choice: "agreed" })
    });
    assert.equal(response.status, 200);
    let prompt;
    for (let attempt = 0; attempt < 60; attempt++) {
      try { prompt = await readFile(promptFile, "utf8"); break; } catch {}
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    assert.ok(prompt, "implementation CLI received its prompt");
    let reviewed = false;
    for (let attempt = 0; attempt < 100 && !reviewed; attempt++) {
      reviewed = await readFile(claudeCalls, "utf8").then(() => true, () => false);
      if (!reviewed) await new Promise(resolve => setTimeout(resolve, 50));
    }
    assert.ok(reviewed, "the chained review reaches the Claude test double");
    for (const fullRequired of [selectedPlan, review, clarification]) assert.ok(prompt.includes(fullRequired), "full required section reaches implementation");
    assert.ok(prompt.includes("Älterer Austausch gekürzt"), "prompt explains that older debate was shortened");
    assert.ok(!prompt.includes("ALTES ENDE"), "truncated older exchange does not displace required content");

    const oversized = await fetch(`${base}/api/tasks/oversized/plan-approval`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ choice: "agreed" })
    });
    assert.equal(oversized.status, 500);
    assert.match((await oversized.json()).error, /38\.000 Zeichen/);

    const tooMuchContext = await fetch(`${base}/api/tasks/oversized-context/plan-approval`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ choice: "agreed" })
    });
    assert.equal(tooMuchContext.status, 500);
    assert.match((await tooMuchContext.json()).error, /Pflichtkontext/);
    const obsolete = `${base}/api/tasks/outdated-plan`;
    const before = (await (await fetch(`${base}/api/tasks`)).json()).find(task => task.id === "outdated-plan");
    assert.ok(before.implementationOffer);
    assert.equal((await fetch(`${obsolete}/plan-dismiss`, { method: "POST" })).status, 200);
    const after = (await (await fetch(`${base}/api/tasks`)).json()).find(task => task.id === "outdated-plan");
    assert.equal(after.status, "neu");
    assert.equal(after.pendingPlanApproval, false);
    assert.equal(after.implementationOffer, null);
    assert.equal(after.planReport, selectedPlan);
    assert.deepEqual(after.reports, before.reports);
    assert.deepEqual(after.discussion, before.discussion);
    assert.equal((await fetch(`${obsolete}/plan-approval`, { method: "POST", body: '{"choice":"agreed"}' })).status, 409);
    assert.equal((await readFile(callsFile, "utf8")).trim().split("\n").length, 1, "oversized and dismissed plans start no model call");
  } finally {
    child.kill("SIGTERM");
    await exited;
    await rm(dataDir, { recursive: true, force: true });
  }
});

test("audit selects the newer plan and preserves legacy behavior when timestamps are missing", async () => {
  const dataDir = await mkdtemp(path.join(tmpdir(), "acc-audit-plan-priority-"));
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const mockCli = path.join(dataDir, "mock-claude");
  const promptFile = path.join(dataDir, "audit-prompt.txt");
  const limitFile = path.join(dataDir, "audit-limit.json");
  const chatPlan = "Claude-Chat-Plan: Chatfassung";
  const approvedPlan = "Freigegebener Plan: Freigabefassung";
  await writeFile(mockCli, `#!${process.execPath}
const fs = require("node:fs");
fs.writeFileSync(process.env.ACC_TEST_PROMPT, process.argv.at(-1));
const limit = process.env.ACC_TEST_LIMIT;
if (fs.existsSync(limit)) {
  console.log(fs.readFileSync(limit, "utf8"));
  console.log(JSON.stringify({type:"result", is_error:true, api_error_status:429, api_error:"usage_limit_reached", result:"You've hit your 5-hour limit", session_id:"test-session-id"}));
} else {
  console.log(JSON.stringify({type:"result", result:"Prüfung abgeschlossen."}));
}
`, { mode: 0o755 });
  const cases = [
    { id: "chat-newer", chatAt: "2026-12-02T10:00:00Z", approvedAt: "2026-12-02T09:00:00Z", expected: chatPlan },
    { id: "approval-newer", chatAt: "2026-12-02T09:00:00Z", approvedAt: "2026-12-02T10:00:00Z", expected: approvedPlan },
    { id: "legacy-no-approval-time", chatAt: "2026-12-02T09:00:00Z", expected: chatPlan }
  ];
  await writeFile(path.join(dataDir, "tasks.json"), JSON.stringify(cases.map(item => ({
    id: item.id, title: `Planprüfung: ${item.id}`, projectPath: project, description: "Originalauftrag", status: "Fertig", approvedPlan, approvedPlanAt: item.approvedAt,
    discussion: [{ role: "Beratung", model: "sonnet", at: item.chatAt, text: chatPlan }]
  }))));
  const child = spawn(process.execPath, [path.join(project, "server.mjs")], {
    cwd: project,
    env: { ...process.env, ACC_DATA_DIR: dataDir, PORT: String(port), CLAUDE_BIN: mockCli, ACC_TEST_PROMPT: promptFile, ACC_TEST_LIMIT: limitFile },
    stdio: "ignore"
  });
  const exited = new Promise(resolve => child.once("exit", resolve));
  try {
    let ready = false;
    for (let attempt = 0; attempt < 60 && !ready; attempt++) {
      if (child.exitCode !== null) throw new Error(`Server exited with ${child.exitCode}`);
      ready = await fetch(base + "/api/health").then(response => response.ok, () => false);
      if (!ready) await new Promise(resolve => setTimeout(resolve, 50));
    }
    assert.ok(ready);
    for (const item of cases) {
      const response = await fetch(`${base}/api/tasks/${item.id}/audit`, { method: "POST" });
      assert.equal(response.status, 200);
      const prompt = await readFile(promptFile, "utf8");
      assert.ok(prompt.endsWith(`Letzter freigegebener/abgestimmter Plan:\n${item.expected}`), item.id);
    }
    const reset = Date.parse("2099-12-02T23:40:00Z");
    await writeFile(limitFile, JSON.stringify({ type: "assistant", is_api_error_message: true, api_error_status: 429,
      api_error_params: { rate_limit_info: { status: "rejected", rateLimitType: "five_hour", resetsAt: reset / 1000 } } }));
    const response = await fetch(`${base}/api/tasks/${cases[0].id}/audit`, { method: "POST" });
    assert.equal(response.status, 429);
    const { error } = await response.json();
    assert.match(error, /5-Stunden-Limit erreicht.*3\.12\..*00:40 Uhr \(Europe\/Berlin\)/);
    const [task] = JSON.parse(await readFile(path.join(dataDir, "tasks.json"), "utf8"));
    assert.equal(task.discussion.at(-1).text, `Prüfung fehlgeschlagen: ${error}`);
    assert.doesNotMatch(task.discussion.at(-1).text, /test-session-id|api_error/);
    const [window] = JSON.parse(await readFile(path.join(dataDir, "claude-usage.json"), "utf8"));
    assert.equal(window.remaining, 0);
    assert.equal(window.resetsAt, reset);
  } finally {
    child.kill("SIGTERM");
    await exited;
    await rm(dataDir, { recursive: true, force: true });
  }
});

test("Clear backs up tasks and runs first, refuses failures, and makes a fresh backup each time", async () => {
  const dataDir = await mkdtemp(path.join(tmpdir(), "acc-clear-backup-"));
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const task = { id: "kept-until-clear", title: "Synthetic task", status: "neu", logs: [{ text: "synthetic log" }] };
  const runText = '{"text":"synthetic run"}\n';
  await writeFile(path.join(dataDir, "tasks.json"), JSON.stringify([task]));
  await mkdir(path.join(dataDir, "runs", task.id), { recursive: true });
  await writeFile(path.join(dataDir, "runs", task.id, "run.jsonl"), runText);
  // A file where the backup directory must be created forces a safe backup failure.
  await writeFile(path.join(dataDir, "backups"), "not a directory");
  const child = spawn(process.execPath, [path.join(project, "server.mjs")], {
    cwd: project, env: { ...process.env, ACC_DATA_DIR: dataDir, PORT: String(port) }, stdio: "ignore"
  });
  const exited = new Promise(resolve => child.once("exit", resolve));
  try {
    let ready = false;
    for (let attempt = 0; attempt < 60 && !ready; attempt++) {
      if (child.exitCode !== null) throw new Error(`Server exited with ${child.exitCode}`);
      ready = await fetch(base + "/api/health").then(response => response.ok, () => false);
      if (!ready) await new Promise(resolve => setTimeout(resolve, 50));
    }
    assert.ok(ready);
    const clear = () => fetch(`${base}/api/tasks/reset-all`, { method: "POST" });
    const failed = await clear();
    assert.equal(failed.status, 500);
    assert.match((await failed.json()).error, /Es wurde nichts gelöscht/);
    assert.deepEqual(JSON.parse(await readFile(path.join(dataDir, "tasks.json"))), [task]);
    assert.equal(await readFile(path.join(dataDir, "runs", task.id, "run.jsonl"), "utf8"), runText);

    await rm(path.join(dataDir, "backups"));
    const first = await clear();
    assert.equal(first.status, 200);
    assert.deepEqual(JSON.parse(await readFile(path.join(dataDir, "tasks.json"))), []);
    const backupRoot = path.join(dataDir, "backups");
    let backups = await readdir(backupRoot);
    assert.equal(backups.length, 1);
    const firstBackup = path.join(backupRoot, backups[0]);
    assert.deepEqual(JSON.parse(await readFile(path.join(firstBackup, "tasks.json"))), [task]);
    assert.equal(await readFile(path.join(firstBackup, "runs", task.id, "run.jsonl"), "utf8"), runText);
    await stat(path.join(dataDir, "runs")).then(() => assert.fail("runs directory should be cleared"), error => assert.equal(error.code, "ENOENT"));

    const second = await clear();
    assert.equal(second.status, 200);
    backups = await readdir(backupRoot);
    assert.equal(backups.length, 2);
    const secondBackup = path.join(backupRoot, backups.find(name => name !== backups[0]));
    assert.deepEqual(JSON.parse(await readFile(path.join(secondBackup, "tasks.json"))), []);
    assert.deepEqual(await readdir(path.join(secondBackup, "runs")), []);
  } finally {
    child.kill("SIGTERM");
    await exited;
    await rm(dataDir, { recursive: true, force: true });
  }
});

test("Clear locks writes, preserves concurrent creates, waits for admitted writes, and releases after backup", async () => {
  const dataDir = await mkdtemp(path.join(tmpdir(), "acc-clear-races-"));
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const projectPath = await mkdtemp(path.join(tmpdir(), "acc-clear-project-"));
  const child = spawn(process.execPath, [path.join(project, "server.mjs")], {
    cwd: project,
    env: { ...process.env, ACC_DATA_DIR: dataDir, PORT: String(port), NODE_ENV: "test", ACC_TEST_CLEAR_DELAY_MS: "250", ACC_TEST_CREATE_DELAY_MS: "180" },
    stdio: "ignore"
  });
  const exited = new Promise(resolve => child.once("exit", resolve));
  const post = (url, body = {}) => fetch(base + url, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body)
  });
  try {
    let ready = false;
    for (let attempt = 0; attempt < 60 && !ready; attempt++) {
      if (child.exitCode !== null) throw new Error(`Server exited with ${child.exitCode}`);
      ready = await fetch(base + "/api/health").then(response => response.ok, () => false);
      if (!ready) await new Promise(resolve => setTimeout(resolve, 50));
    }
    assert.ok(ready);
    let finishLateBody;
    const lateBody = fetch(base + "/api/tasks", {
      method: "POST", headers: { "content-type": "application/json" }, duplex: "half",
      body: new ReadableStream({
        start(controller) {
          const bytes = new TextEncoder().encode('{"title":"Late body","projectPath":"');
          controller.enqueue(bytes);
          finishLateBody = () => {
            controller.enqueue(new TextEncoder().encode(`${projectPath}"}`));
            controller.close();
          };
        }
      })
    });
    await new Promise(resolve => setTimeout(resolve, 25));
    const clearDuringUpload = post("/api/tasks/reset-all");
    setTimeout(finishLateBody, 60);
    assert.equal((await clearDuringUpload).status, 200, "an incomplete request body does not hold Clear open");
    assert.equal((await lateBody).status, 409, "the late request is checked after its full body arrives");

    const [first, second] = await Promise.all([
      post("/api/tasks", { title: "Parallel A", projectPath }),
      post("/api/tasks", { title: "Parallel B", projectPath })
    ]);
    assert.equal(first.status, 201);
    assert.equal(second.status, 201);
    const createdIds = [(await first.json()).id, (await second.json()).id];
    assert.deepEqual(JSON.parse(await readFile(path.join(dataDir, "tasks.json"))).map(task => task.id).sort(), createdIds.sort());

    const clearing = post("/api/tasks/reset-all");
    await new Promise(resolve => setTimeout(resolve, 40));
    const [blockedCreate, blockedModels, blockedRun, duplicateClear] = await Promise.all([
      post("/api/tasks", { title: "Blocked", projectPath }),
      post("/api/models", { codexModel: "gpt-6-luna", codexEffort: "medium", claudeModel: "sonnet", claudeEffort: "medium", deepseekEffort: "high" }),
      post("/api/tasks/not-created/run"),
      post("/api/tasks/reset-all")
    ]);
    assert.equal(blockedCreate.status, 409);
    assert.equal(blockedModels.status, 409);
    assert.equal(blockedRun.status, 409);
    assert.equal(duplicateClear.status, 409);
    const cleared = await clearing;
    assert.equal(cleared.status, 200);
    assert.deepEqual(JSON.parse(await readFile(path.join(dataDir, "tasks.json"))), []);
    const backupRoot = path.join(dataDir, "backups");
    const backupNames = await readdir(backupRoot);
    const taskSnapshots = await Promise.all(backupNames.map(async name => JSON.parse(await readFile(path.join(backupRoot, name, "tasks.json")))));
    assert.ok(taskSnapshots.some(tasks => JSON.stringify(tasks.map(task => task.id).sort()) === JSON.stringify(createdIds.sort())), "the backup preserves both concurrent creates");

    const after = await post("/api/tasks", { title: "After Clear", projectPath });
    assert.equal(after.status, 201, "the write lock is released after Clear succeeds");

    const acceptedWrite = post("/api/tasks", { title: "Delayed accepted", projectPath });
    await new Promise(resolve => setTimeout(resolve, 25));
    const clearAfterAccepted = post("/api/tasks/reset-all");
    assert.equal((await acceptedWrite).status, 201);
    assert.equal((await clearAfterAccepted).status, 200);
    const archived = await Promise.all((await readdir(backupRoot)).map(async name => JSON.parse(await readFile(path.join(backupRoot, name, "tasks.json")))));
    assert.ok(archived.some(tasks => tasks.some(task => task.title === "Delayed accepted")), "Clear waits for an already admitted write before backing up");
  } finally {
    child.kill("SIGTERM");
    await exited;
    await rm(dataDir, { recursive: true, force: true });
    await rm(projectPath, { recursive: true, force: true });
  }
});

test("parallel model replies on separate tasks are both saved and Clear sees a starting model", async () => {
  const dataDir = await mkdtemp(path.join(tmpdir(), "acc-parallel-replies-"));
  const mockCli = path.join(dataDir, "mock-codex.sh");
  const port = await freePort();
  const projectPath = await mkdtemp(path.join(tmpdir(), "acc-parallel-project-"));
  await writeFile(mockCli, "#!/bin/sh\nsleep 0.35\nprintf '{\"type\":\"result\",\"result\":\"Antwort aus Testmodell\"}\\n'\n");
  await chmod(mockCli, 0o755);
  const child = spawn(process.execPath, [path.join(project, "server.mjs")], {
    cwd: project,
    env: { ...process.env, ACC_DATA_DIR: dataDir, PORT: String(port), CODEX_BIN: mockCli },
    stdio: "ignore"
  });
  const base = `http://127.0.0.1:${port}`;
  const post = (url, body = {}) => fetch(base + url, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body)
  });
  try {
    let ready = false;
    for (let attempt = 0; attempt < 60 && !ready; attempt++) {
      ready = await fetch(base + "/api/health").then(response => response.ok, () => false);
      if (!ready) await new Promise(resolve => setTimeout(resolve, 50));
    }
    assert.ok(ready);
    const tasks = await Promise.all(["Parallel chat A", "Parallel chat B"].map(async title => {
      const response = await post("/api/tasks", { title, projectPath });
      assert.equal(response.status, 201);
      return response.json();
    }));
    const chats = tasks.map(task => post(`/api/tasks/${task.id}/chat`, { model: "codex", message: "Antwort bitte" }));
    let active = false;
    for (let attempt = 0; attempt < 40 && !active; attempt++) {
      active = (await (await fetch(base + "/api/health")).json()).activeRuns === 2;
      if (!active) await new Promise(resolve => setTimeout(resolve, 10));
    }
    assert.ok(active, "both chats reach the model-active state");
    const clearing = await post("/api/tasks/reset-all");
    assert.equal(clearing.status, 409, "Clear immediately sees an admitted chat before its CLI starts");
    const responses = await Promise.all(chats);
    assert.deepEqual(responses.map(response => response.status), [200, 200]);
    const stored = JSON.parse(await readFile(path.join(dataDir, "tasks.json"), "utf8"));
    for (const task of tasks) {
      const saved = stored.find(item => item.id === task.id);
      assert.ok(saved.discussion.some(entry => entry.text === "Antwort aus Testmodell"), `${task.title} keeps its model reply`);
    }
    const stoppingTask = tasks[0];
    const pending = post(`/api/tasks/${stoppingTask.id}/chat`, { model: "codex", message: "Abbruch prüfen" });
    const activeClear = await post("/api/tasks/reset-all");
    assert.equal(activeClear.status, 409);
    const stopped = await post(`/api/tasks/${stoppingTask.id}/stop`);
    assert.equal(stopped.status, 202, "Stop remains available while Clear is refused");
    await pending;
  } finally {
    child.kill("SIGTERM");
    await new Promise(resolve => child.once("exit", resolve));
    await rm(dataDir, { recursive: true, force: true });
    await rm(projectPath, { recursive: true, force: true });
  }
});

async function waitUntil(check, message) {
  for (let attempt = 0; attempt < 150; attempt++) {
    if (await check()) return;
    await new Promise(resolve => setTimeout(resolve, 25));
  }
  assert.fail(message);
}

async function startRaceServer(t, fields = {}, { holdFinalSave = false, report = "Plan aus dem Testmodell", withProject = false } = {}) {
  const dataDir = await mkdtemp(path.join(tmpdir(), "acc-task-race-"));
  const projectPath = withProject ? path.join(dataDir, "example-project") : dataDir;
  if (withProject) await mkdir(projectPath);
  const task = { id: "race", title: "Testaufgabe", projectPath, status: "neu", logs: [], ...fields };
  const tasksFile = path.join(dataDir, "tasks.json");
  await writeFile(tasksFile, JSON.stringify([task]));
  const port = await freePort();
  const flags = ["chat", "runner", "picker", "final-save"];
  const flagFile = name => path.join(dataDir, name);
  const release = name => writeFile(flagFile(`release-${name}`), "");
  const reached = name => waitUntil(() => stat(flagFile(name)).then(() => true, () => false), `${name} did not start`);
  const preload = flagFile("preload.mjs");
  await writeFile(preload, `
import children from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { syncBuiltinESMExports } from "node:module";
const data = process.env.ACC_DATA_DIR;
const spawn = children.spawn;
children.spawn = (bin, args, options) => {
  if (bin === "/usr/bin/osascript" && args[1].includes("choose folder")) {
    return spawn(process.execPath, [path.join(data, "picker.mjs")], options);
  }
  if (bin === process.env.CODEX_BIN && options.detached) {
    options = { ...options, env: { ...process.env, ...options.env, ACC_MOCK_RUNNER: "1" } };
  }
  return spawn(bin, args, options);
};
const rename = fs.rename;
let held = false;
fs.rename = async (from, to) => {
  if (${holdFinalSave} && !held && to === path.join(data, "tasks.json")) {
    const [task] = JSON.parse(await fs.readFile(from, "utf8"));
    if (task?.reports?.length && task.activeStage === null) {
      held = true;
      await fs.writeFile(path.join(data, "final-save"), "");
      while (!await fs.stat(path.join(data, "release-final-save")).then(() => true, () => false)) {
        await new Promise(resolve => setTimeout(resolve, 10));
      }
    }
  }
  await rename(from, to);
};
syncBuiltinESMExports();
`);
  for (const [file, flag, output] of [
    ["picker.mjs", "picker", dataDir],
    ["codex.mjs", "chat", JSON.stringify({ type: "result", result: "Chatantwort" })],
    ["claude.mjs", null, JSON.stringify({ type: "result", result: report })]
  ]) {
    await writeFile(flagFile(file), `#!${process.execPath}
import { existsSync, writeFileSync } from "node:fs";
import path from "node:path";
const name = process.env.ACC_MOCK_RUNNER === "1" ? "runner" : ${JSON.stringify(flag)};
if (name) {
  const flag = path.join(process.env.ACC_DATA_DIR, name);
  const release = path.join(process.env.ACC_DATA_DIR, "release-" + name);
  writeFileSync(flag, "");
  const until = Date.now() + 8000;
  while (!existsSync(release) && Date.now() < until) {
    await new Promise(resolve => setTimeout(resolve, 10));
  }
}
console.log(${JSON.stringify(output)});
`, { mode: 0o755 });
  }
  const child = spawn(process.execPath, ["--import", preload, path.join(project, "server.mjs")], {
    cwd: project,
    env: { ...process.env, ACC_DATA_DIR: dataDir, PORT: String(port), CODEX_BIN: flagFile("codex.mjs"), CLAUDE_BIN: flagFile("claude.mjs") },
    stdio: "ignore"
  });
  const exited = new Promise(resolve => child.once("exit", resolve));
  t.after(async () => {
    await Promise.all(flags.map(release));
    child.kill("SIGTERM");
    await exited;
    await rm(dataDir, { recursive: true, force: true });
  });
  const request = (route, body) => fetch(`http://127.0.0.1:${port}/api/${route}`, {
    signal: AbortSignal.timeout(6000),
    ...(body === undefined ? {} : { method: "POST", body: JSON.stringify(body) })
  });
  const get = route => request(route).then(response => response.json());
  const readTasks = () => readFile(tasksFile, "utf8").then(JSON.parse);
  await waitUntil(() => request("health").then(response => response.ok, () => false), "Server did not start");
  return { request, get, reached, release, readTasks, dataDir };
}

test("project backup and plan export finish while an advisor is still active", async t => {
  const { request, get, reached, release, readTasks } = await startRaceServer(t, { planReport: "Vollständiger Entwurf\nLetztes Prüfkriterium." }, { withProject: true });
  const [original] = await readTasks();
  await writeFile(path.join(original.projectPath, "work-in-progress.txt"), "current files");
  const chat = request("tasks/race/chat", { model: "codex", message: "Berate mich zu diesem Vorgang" });
  await reached("chat");
  const backup = await request("tasks/race/chat", { model: "claude", message: "Bitte sichere den aktuellen Stand." });
  assert.equal(backup.status, 200);
  const snapshot = await backup.json();
  assert.equal(snapshot.saved, "checkpoint");
  assert.equal((await get("health")).activeRuns, 1);
  const source = execFileSync("tar", ["-tzf", path.join(snapshot.path, "projekt.tar.gz")], { encoding: "utf8" });
  assert.match(source, /(^|\n)\.\/work-in-progress\.txt\n/);
  assert.doesNotMatch(source, /tasks\.json|models\.json|server\.mjs/);
  assert.equal(JSON.parse(await readFile(path.join(snapshot.path, "projekt.json"), "utf8")).task, "Testaufgabe");
  const plan = await request("tasks/race/chat", { model: "claude", message: "Speichere den Plan als Markdown." });
  assert.equal(plan.status, 200);
  assert.match(await readFile((await plan.json()).path, "utf8"), /Entwurf · .*\n\nVollständiger Entwurf\nLetztes Prüfkriterium\./);
  assert.equal((await get("health")).activeRuns, 1);
  await release("chat");
  assert.equal((await chat).status, 200);
  const [stored] = await readTasks();
  assert.ok(stored.discussion.some(entry => entry.text.startsWith("Projektstand gesichert:")));
  assert.ok(stored.discussion.some(entry => entry.text.startsWith("Plan abgelegt:")));
  assert.ok(stored.discussion.some(entry => entry.text === "Chatantwort"));
});

test("a backup of the Agent Control Center keeps source and runtime files separate", async t => {
  const { request } = await startRaceServer(t, { projectPath: project });
  const response = await request("tasks/race/save", { kind: "checkpoint" });
  assert.equal(response.status, 200);
  const snapshot = await response.json();
  const source = execFileSync("tar", ["-tzf", path.join(snapshot.path, "agent-control-center.tar.gz")], { encoding: "utf8" });
  assert.match(source, /(^|\n)\.\/server\.mjs\n/);
  assert.doesNotMatch(source, /(^|\n)\.\/data\//);
  assert.equal(JSON.parse(await readFile(path.join(snapshot.path, "tasks.json"), "utf8"))[0].id, "race");
});

test("committed runner logs keep only the latest 140 entries", async t => {
  const logs = Array.from({ length: 140 }, (_, i) => ({ at: "2026-01-01", role: "System", text: `old-${i}` }));
  const { request, get, readTasks } = await startRaceServer(t, { logs });
  assert.equal((await request("tasks/race/run", {})).status, 202);
  await waitUntil(async () => (await get("health")).activeRuns === 0, "Runner did not finish");
  const [stored] = await readTasks();
  assert.equal(stored.logs.length, 140);
  assert.ok(!stored.logs.some(entry => entry.text === "old-0"));
  assert.ok(stored.logs.some(entry => entry.text === "old-139"));
  assert.ok(stored.logs.some(entry => entry.text.includes("beendet: Code 0")));
});

test("a chat reply preserves a concurrent resume and the run preserves the chat", async t => {
  const { request, get, reached, release, readTasks } = await startRaceServer(t, {
    status: "Gestoppt", resumeStage: "codex-plan-review"
  });
  const chat = request("tasks/race/chat", { model: "codex", message: "Frage" });
  await reached("chat");
  assert.equal((await request("tasks/race/resume", { message: "Fortsetzen" })).status, 202);
  // Both calls use Codex. Hold the resumed runner until after the chat ends.
  await reached("runner");
  await release("chat");
  assert.equal((await chat).status, 200);
  const [stored] = await readTasks();
  assert.equal(stored.status, "läuft");
  assert.equal(stored.activeStage, "codex-plan-review");
  assert.equal(stored.resumeStage, undefined);
  assert.deepEqual(stored.discussion.map(entry => entry.text), ["Frage", "Fortsetzen", "Chatantwort"]);
  const [visible] = await get("tasks");
  assert.deepEqual(visible.discussion, stored.discussion);
  await release("runner");
  await waitUntil(async () => (await get("health")).activeRuns === 0, "Runner did not finish");
  const [finished] = await readTasks();
  assert.deepEqual(finished.discussion, stored.discussion);
  assert.equal(finished.reports.length, 1);
});

test("a pending native folder picker does not block Clear or recreate a task", { skip: process.platform !== "darwin" && "the native folder picker exists only on macOS" }, async t => {
  const { request, reached, release, readTasks, dataDir } = await startRaceServer(t);
  const picker = request("select-folder", {});
  await reached("picker");
  assert.equal((await request("tasks/reset-all", {})).status, 200);
  await release("picker");
  assert.deepEqual(await (await picker).json(), { path: dataDir });
  assert.deepEqual(await readTasks(), []);
});

test("outside macOS the folder picker returns a manual path request at once", { skip: process.platform === "darwin" && "macOS uses the native picker" }, async t => {
  const { request } = await startRaceServer(t);
  assert.deepEqual(await (await request("select-folder", {})).json(), { manual: true });
});

test("Clear waits for a final report and rechecks for a model started during finalization", async t => {
  for (const startsNext of [false, true]) {
    await t.test(startsNext ? "refuses while the follow-up model runs" : "archives the completed report and trace", async t => {
      const { request, reached, release, readTasks, dataDir } = await startRaceServer(t, {}, {
        holdFinalSave: true, report: startsNext ? "WEITER\nPlan aus dem Testmodell" : "Plan aus dem Testmodell"
      });
      assert.equal((await request("tasks/race/run", {})).status, 202);
      await reached("final-save");
      const clear = request("tasks/reset-all", {});
      await waitUntil(async () => (await request("models", {})).status === 409, "Clear did not lock writes during finalization");
      assert.equal((await request("tasks/reset-all", {})).status, 409);
      await release("final-save");
      assert.equal((await clear).status, startsNext ? 409 : 200);
      if (startsNext) {
        assert.equal((await readTasks())[0].activeStage, "codex-plan-review");
        await release("runner");
        return;
      }
      assert.deepEqual(await readTasks(), []);
      const backupRoot = path.join(dataDir, "backups");
      const [backup] = await readdir(backupRoot);
      const [archived] = JSON.parse(await readFile(path.join(backupRoot, backup, "tasks.json"), "utf8"));
      assert.equal(archived.reports[0].text, "Plan aus dem Testmodell");
      const archivedRuns = path.join(backupRoot, backup, "runs", "race");
      const [trace] = await readdir(archivedRuns);
      assert.match(await readFile(path.join(archivedRuns, trace), "utf8"), /"event":"finalized"/);
    });
  }
});

test("legacy review resumes once after a provider limit resets", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "acc-limit-resume-"));
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const mock = path.join(dir, "claude-mock");
  const projects = ["success", "repeat"].map(name => path.join(dir, name));
  for (const project of projects) await mkdir(project);
  await writeFile(mock, `#!${process.execPath}
const fs = require("node:fs");
const path = require("node:path");
const counter = path.join(process.cwd(), "calls");
const count = fs.existsSync(counter) ? Number(fs.readFileSync(counter, "utf8")) : 0;
fs.writeFileSync(counter, String(count + 1));
if (!count || path.basename(process.cwd()) === "repeat") {
  console.log(JSON.stringify({type:"assistant", is_api_error_message:true,
    api_error_params:{rate_limit_info:{status:"rejected", rateLimitType:"five_hour", resetsAt:(Date.now()+700)/1000}},
    message:{content:[{type:"text",text:"You've hit your 5-hour limit"}]}}));
  console.log(JSON.stringify({type:"result",is_error:true,result:"You've hit your 5-hour limit"}));
  process.exitCode = path.basename(process.cwd()) === "repeat" ? 0 : 1;
} else console.log(JSON.stringify({type:"result",result:"FERTIG\\nPrüfung abgeschlossen."}));
`, { mode: 0o755 });
  await writeFile(path.join(dir, "tasks.json"), JSON.stringify(projects.map((projectPath, index) => ({
    id: String(index), title: "Test", description: "Test", projectPath, status: "Fehler",
    lastStage: "claude-review", logs: [], reports: [], discussion: []
  }))));
  const child = spawn(process.execPath, [path.join(project, "server.mjs")], {
    env: { ...process.env, ACC_ISOLATED: "1", ACC_DATA_DIR: dir, PORT: String(port), CLAUDE_BIN: mock },
    stdio: "ignore"
  });
  const exited = new Promise(resolve => child.once("exit", resolve));
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  try {
    let ready = false;
    for (let i = 0; i < 80 && !ready; i++) {
      ready = await fetch(base + "/api/health").then(r => r.ok, () => false);
      if (!ready) await wait(50);
    }
    assert.ok(ready);
    for (let i = 0; i < projects.length; i++) {
      const response = await fetch(`${base}/api/tasks/${i}/resume`, {
        method: "POST", headers: { "content-type": "application/json" }, body: "{}"
      });
      assert.equal(response.status, 202);
    }
    let tasks;
    for (let i = 0; i < 200; i++) {
      await wait(100);
      tasks = await readFile(path.join(dir, "tasks.json"), "utf8").then(JSON.parse).catch(() => []);
      if (tasks[0]?.status === "Fertig" && tasks[1]?.limitRetryStage === "claude-review" && tasks[1]?.status === "Fehler") break;
    }
    assert.equal(tasks[0]?.status, "Fertig");
    assert.equal(tasks[1]?.status, "Fehler");
    assert.equal(tasks[1]?.limitResume, undefined);
    await wait(2300);
    for (const dir of projects) assert.equal(await readFile(path.join(dir, "calls"), "utf8"), "2");
  } finally {
    child.kill("SIGTERM");
    await exited;
    await rm(dir, { recursive: true, force: true });
  }
});

test("a saved Claude argument failure gets guidance and resumes only on request", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "acc-cli-repair-"));
  const port = await freePort();
  const mock = path.join(dir, "claude-mock");
  const projects = ["success", "repeat"].map(name => path.join(dir, name));
  for (const project of projects) await mkdir(project);
  await writeFile(mock, `#!${process.execPath}
const fs = require('node:fs');
const args = process.argv.slice(2);
const index = args.indexOf('--');
if (index < 0 || !args[index + 1]) process.exit(2);
fs.appendFileSync('calls', '1');
if (process.cwd().endsWith('repeat')) { console.error('"Auftrag" was read as a value of --allowedTools'); process.exit(1); }
console.log(JSON.stringify({type:'result',result:'FERTIG\\nPrüfung abgeschlossen.'}));
`, {mode:0o755});
  await writeFile(path.join(dir, "tasks.json"), JSON.stringify(projects.map((projectPath, index) => ({
    id:String(index), title:"Test", description:"Test", projectPath, status:"Fehler", resumeStage:"claude-review",
    logs:[{role:"System",text:'"Auftrag" was read as a value of --allowedTools'}], reports:[], discussion:[]
  }))));
  const child = spawn(process.execPath, [path.join(project, "server.mjs")], {
    env:{...process.env, ACC_DATA_DIR:dir, PORT:String(port), CLAUDE_BIN:mock}, stdio:"ignore"
  });
  const exited = new Promise(resolve => child.once("exit", resolve));
  try {
    let tasks = [];
    for (let i=0; i<120; i++) {
      await new Promise(resolve => setTimeout(resolve, 100));
      tasks = await readFile(path.join(dir,"tasks.json"),"utf8").then(JSON.parse).catch(() => []);
      if (tasks[0]?.failureAdvice && tasks[1]?.failureAdvice) break;
    }
    assert.match(tasks[0]?.failureAdvice?.suggestion || "", /fortsetzen/);
    for (const project of projects) await assert.rejects(readFile(path.join(project,"calls")), {code:"ENOENT"});
    const base = `http://127.0.0.1:${port}`;
    for (let i=0; i<projects.length; i++) {
      const response = await fetch(`${base}/api/tasks/${i}/resume`, {method:"POST",headers:{"content-type":"application/json"},body:"{}"});
      assert.equal(response.status,202);
    }
    for (let i=0; i<120; i++) {
      await new Promise(resolve => setTimeout(resolve, 100));
      tasks = await readFile(path.join(dir,"tasks.json"),"utf8").then(JSON.parse).catch(() => []);
      if (tasks[0]?.status === "Fertig" && tasks[1]?.failureAdvice && tasks[1]?.status === "Fehler") break;
    }
    assert.equal(tasks[0]?.status,"Fertig");
    assert.equal(tasks[1]?.status,"Fehler");
    assert.match(tasks[1]?.failureAdvice?.suggestion || "", /Argumente/);
    await new Promise(resolve => setTimeout(resolve, 2300));
    for (const project of projects) assert.equal(await readFile(path.join(project,"calls"),"utf8"),"1");
  } finally {
    child.kill("SIGTERM"); await exited; await rm(dir,{recursive:true,force:true});
  }
});
