import nodeTest from "node:test";
// These integration fixtures require POSIX executables, modes or archive semantics.
const test = (name, options, fn) => {
  if (typeof options === "function") { fn=options; options={}; }
  return nodeTest(name, {...options, ...(process.platform === "win32" ? {skip:"POSIX integration fixture"} : {})}, fn);
};
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import net from "node:net";
import { fileURLToPath } from "node:url";
import { createPilot } from "../pilot.mjs";

const project = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const pause = () => new Promise(resolve => setTimeout(resolve, 50));
const at = minute => `2026-01-01T10:${String(minute).padStart(2, "0")}:00Z`;
const user = (text, minute) => ({ role: "Du", text, at: at(minute) });
const claude = (text, minute) => ({ role: "Beratung", model: "sonnet", text, at: at(minute) });
const clarifications = (count = 7) => Array.from({ length: count }, (_, i) =>
  user(i ? `Spätere Korrektur ${i}` : "ÄLTESTE PFLICHTVORGABE", i));
const longPlan = `Plan Schritt 1: PLANANFANG\n${"a".repeat(6_000)}\nPLANMITTE\n${"b".repeat(6_000)}\nPLANENDE`;

// Every model binary is replaced; both doubles record their prompt.
async function withServer(tasks, run) {
  const dataDir = await mkdtemp(path.join(tmpdir(), "acc-handoff-"));
  const callsFile = path.join(dataDir, "calls.jsonl");
  const mock = path.join(dataDir, "mock-model");
  await writeFile(mock, `#!${process.execPath}
require("node:fs").appendFileSync(process.env.ACC_TEST_CALLS, JSON.stringify(process.argv.at(-1)) + "\\n");
const review = process.argv.at(-1).includes("Du prüfst ausschließlich Claude's Plan");
console.log(JSON.stringify({ type: "result", result: review ? "PLAN BESTÄTIGT" : "BLOCKIERT\\nTestende." }));
`, { mode: 0o755 });
  await writeFile(path.join(dataDir, "tasks.json"), JSON.stringify(tasks.map(task =>
    ({ projectPath: project, createdAt: at(0), logs: [], ...task }))));
  const probe = net.createServer();
  await new Promise(resolve => probe.listen(0, "127.0.0.1", resolve));
  const { port } = probe.address();
  await new Promise(resolve => probe.close(resolve));
  const child = spawn(process.execPath, [path.join(project, "server.mjs")], {
    cwd: project, stdio: "ignore",
    env: { ...process.env, ACC_DATA_DIR: dataDir, PORT: String(port), CODEX_BIN: mock, CLAUDE_BIN: mock, ACC_TEST_CALLS: callsFile }
  });
  const exited = new Promise(resolve => child.once("exit", resolve));
  const base = `http://127.0.0.1:${port}/api`;
  const api = {
    post: (url, body = {}) => fetch(base + url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
    tasks: async () => (await fetch(base + "/tasks")).json(),
    calls: async () => (await readFile(callsFile, "utf8").catch(() => "")).split("\n").filter(Boolean).map(line => JSON.parse(line)),
    async settled(id) {
      for (let attempt = 0; attempt < 120; attempt++) {
        const task = (await api.tasks()).find(entry => entry.id === id);
        if (task && task.status !== "läuft") return task;
        await pause();
      }
      assert.fail(`task ${id} did not settle`);
    }
  };
  try {
    let ready = false;
    for (let attempt = 0; attempt < 80 && !ready; attempt++) {
      ready = await fetch(base + "/health").then(response => response.ok, () => false);
      if (!ready) await pause();
    }
    assert.ok(ready);
    await run(api);
  } finally {
    child.kill("SIGTERM");
    await exited;
    await rm(dataDir, { recursive: true, force: true });
  }
}

const origin = discussion => ({ id: "origin", title: "Ursprung", description: "URSPRUNGSAUFTRAG", status: "Fertig", discussion });

test("plan-review keeps the long plan, later replies, every clarification and the assignment", async () => {
  const discussion = [...clarifications(), claude(longPlan, 10), claude("Ergänzung zum Plan: ZWEITER BEITRAG", 11), claude("Schritt passt: KURZER BEITRAG", 12)];
  await withServer([{ ...origin(discussion), reports: [{ role: "Claude", text: "h".repeat(900) }], projectMemory: "m" }], async api => {
    const response = await api.post("/tasks/origin/plan-review");
    assert.equal(response.status, 202);
    const review = await api.settled((await response.json()).id);
    const [prompt] = await api.calls();
    for (const text of [longPlan, "ZWEITER BEITRAG", "KURZER BEITRAG", "URSPRUNGSAUFTRAG", ...clarifications().map(entry => entry.text)]) {
      assert.ok(prompt.includes(text), text.slice(0, 40));
    }
    assert.ok(review.planReport.includes(longPlan));
    assert.ok(prompt.indexOf("ÄLTESTE PFLICHTVORGABE") < prompt.indexOf("Spätere Korrektur 6"));

    assert.equal((await api.post(`/tasks/${review.id}/plan-approval`, { choice: "agreed" })).status, 200);
    await api.settled(review.id);
    const implementation = (await api.calls())[1];
    for (const text of [longPlan, "ÄLTESTE PFLICHTVORGABE", "Spätere Korrektur 6"]) assert.ok(implementation.includes(text), text.slice(0, 40));
  });
});

test("plan approval includes clarifications from the origin and the review task", async () => {
  const tasks = [origin(clarifications()), {
    id: "review", originTaskId: "origin", title: "Planprüfung", status: "Planfreigabe nötig", pendingPlanApproval: true,
    planConsensusReport: longPlan, discussion: [user("KLARSTELLUNG IM PRÜFVORGANG", 30)],
    previousTaskContext: "x".repeat(9_000) + "HINTERER HISTORIENTEIL"
  }];
  await withServer(tasks, async api => {
    assert.equal((await api.post("/tasks/review/plan-approval", { choice: "agreed" })).status, 200);
    await api.settled("review");
    const [prompt] = await api.calls();
    for (const text of [longPlan, "ÄLTESTE PFLICHTVORGABE", "KLARSTELLUNG IM PRÜFVORGANG"]) assert.ok(prompt.includes(text), text.slice(0, 40));
    assert.ok(prompt.includes("[Älterer Verlauf gekürzt"));
  });
});

test("plan-review keeps its history precedence rule even when the origin history is oversized", async () => {
  const decisions = Array.from({ length: 20 }, (_, i) => user(`Entscheidung: Punkt ${i} ${"e".repeat(400)}`, i));
  const task = {
    ...origin([...decisions, claude("Plan Schritt 1: KLEINER PLAN", 30)]),
    title: "t".repeat(200), description: "d".repeat(9_000),
    reports: [
      { role: "Codex", stage: "codex-implement", text: "c".repeat(9_000) },
      { role: "Claude", stage: "claude-review", text: "r".repeat(9_000) }
    ]
  };
  await withServer([task], async api => {
    const response = await api.post("/tasks/origin/plan-review");
    assert.equal(response.status, 202);
    const review = await api.settled((await response.json()).id);
    const [prompt] = await api.calls();
    assert.ok(review.previousTaskContext.length <= 8_000);
    assert.ok(review.previousTaskContext.startsWith("Prüfe die heutige Anforderung"));
    assert.ok(prompt.includes("nicht als Grund, die neue Anforderung zu verwerfen."));
    assert.ok(!prompt.includes("[Älterer Verlauf gekürzt"));
  });
});

// The description of the origin fills the prompt while the plan stays far below the first-review reserve.
for (const [limit, description] of [["character", "x".repeat(60_000)], ["byte", "€".repeat(40_000)]]) {
  test(`plan-review stops before the model at the ${limit} limit and keeps the task`, async () => {
    await withServer([{ ...origin([claude("Plan: KLEINER PLAN", 1)]), description }], async api => {
      const response = await api.post("/tasks/origin/plan-review");
      assert.equal(response.status, 500);
      const { error } = await response.json();
      assert.match(error, /vollständige Pflichtkontext.*60000 Zeichen und 120000 Bytes/);
      const [, chars, bytes] = error.match(/(\d+) Zeichen, (\d+) Bytes/).map(Number);
      if (limit === "byte") assert.ok(chars <= 60_000 && bytes > 120_000, error);
      else assert.ok(chars > 60_000 && bytes <= 120_000, error);
      assert.equal((await api.calls()).length, 0);
      const saved = (await api.tasks()).find(task => task.originTaskId === "origin");
      assert.equal(saved?.status, "Fehler");
      assert.ok(saved.planReport.includes("KLEINER PLAN"));
    });
  });
}

test("first plan review keeps a reserve, also on resume, and a smaller marked plan opens the way again", async () => {
  const big = [claude(`Plan Schritt 1: GROSS\n${"x".repeat(30_000)}`, 1)];
  let blocked;
  await withServer([origin(big)], async api => {
    const response = await api.post("/tasks/origin/plan-review");
    assert.equal(response.status, 500);
    assert.match((await response.json()).error, /ersten Planprüfung.*Zeichen.*Bytes.*28000/);
    const tasks = await api.tasks();
    blocked = tasks.find(task => task.originTaskId === "origin");
    assert.equal(blocked.status, "Fehler");
    assert.ok(blocked.planReport.includes(big[0].text));
    assert.ok(tasks.find(task => task.id === "origin").planReviewBlockedAt);
    // The same input stays blocked.
    assert.equal((await api.post("/tasks/origin/plan-review")).status, 500);
    assert.equal((await api.calls()).length, 0);
  });
  await withServer([origin(big), { ...blocked, id: "review", status: "Gestoppt", logs: [], createdAt: at(20) }], async api => {
    const response = await api.post("/tasks/review/resume");
    assert.equal(response.status, 500);
    assert.match((await response.json()).error, /28000.*gesichert/);
    assert.equal((await api.calls()).length, 0);
    const tasks = await api.tasks();
    const review = tasks.find(task => task.id === "review");
    assert.equal(review.status, "Fehler");
    assert.equal(review.resumeStage, "codex-plan-review");
    assert.equal(review.planReport, blocked.planReport);
    assert.ok(review.logs.some(entry => /28000/.test(entry.text)));
    assert.equal(Date.parse(tasks.find(task => task.id === "origin").planReviewBlockedAt), Date.parse(at(20)));
  });
  const cutoff = { planReviewBlockedAt: at(20) };
  await withServer([{ ...origin([...big, claude("Kurzer Nachtrag zum Plan ohne Kennzeichnung", 30)]), ...cutoff }], async api => {
    assert.equal((await api.post("/tasks/origin/plan-review")).status, 409);
    assert.equal((await api.calls()).length, 0);
  });
  for (const marked of ["Plan: KLEINER PLAN", "**Plan Schritt 9:** KLEINER PLAN", "## Schritt 9: KLEINER PLAN"]) {
    await withServer([{ ...origin([...big, claude(marked, 40)]), ...cutoff }], async api => {
      const response = await api.post("/tasks/origin/plan-review");
      assert.equal(response.status, 202, marked);
      await api.settled((await response.json()).id);
      const [prompt] = await api.calls();
      assert.ok(prompt.includes(marked));
      assert.ok(prompt.includes("[Ältere Claude-Beiträge ausgelassen: 1."));
      assert.ok(!prompt.includes("GROSS"));
    });
  }
});

test("plan-review keeps an early plan before a longer reply and ignores failure entries", async () => {
  const replies = ["Plan Schritt 1: FRÜHER PLAN", `Prüfbefund ${"y".repeat(5_000)}`, "Nachtrag zu Schritt 2: NEUER TITEL"];
  const failures = [claude("Beratung unterbrochen: Plan Schritt 7: FEHLER", 10), claude("Aufruf fehlgeschlagen: Schritt 8: FEHLER", 11)];
  await withServer([origin([...replies.map((text, i) => claude(text, i + 1)), ...failures])], async api => {
    const response = await api.post("/tasks/origin/plan-review");
    assert.equal(response.status, 202);
    const review = await api.settled((await response.json()).id);
    assert.match(review.title, /Schritt 2: NEUER TITEL/);
    const [prompt] = await api.calls();
    replies.forEach((text, i) => assert.ok(prompt.includes(`Claude-Beitrag ${i + 1} von 3 (${at(i + 1)}):\n${text}`)));
    assert.ok(!review.planReport.includes("FEHLER"));
  });
  await withServer([origin(failures)], async api => {
    assert.equal((await api.post("/tasks/origin/plan-review")).status, 409);
    assert.equal((await api.calls()).length, 0);
  });
});

for (const [name, rounds, verdict] of [["after confirmation", 3, "KONSENS"], ["at the round limit", 10, "NOCH OFFEN"]]) {
  test(`agreed plan keeps every reconciliation ${name}`, async () => {
    const first = "NOCH OFFEN\nEINMALIGE PFLICHTANFORDERUNG";
    const last = `${verdict}\nJÜNGSTER ABGLEICH`;
    const task = { id: "review", title: "Planprüfung", status: "Planfreigabe nötig", pendingPlanApproval: true, planDebateRounds: rounds,
      planReport: "AUSGANGSPLAN", planReconciliation: last, planReviewReport: "ÄNDERUNGSVORSCHLAG\nPRÜFBEFUND",
      planConsensusReport: rounds < 10 ? `${last}\n\nCodex bestätigt den abgestimmten Plan.\nPLAN BESTÄTIGT` : null,
      planDebate: [{ role: "Codex", text: "Einwand" }, { role: "Claude", text: first }, { role: "Codex", text: "Einwand 2" }, { role: "Claude", text: last }] };
    await withServer([task], async api => {
      assert.equal((await api.post("/tasks/review/plan-approval", { choice: "agreed" })).status, 200);
      await api.settled("review");
      const [prompt] = await api.calls();
      const positions = ["Ausgangsplan:\nAUSGANGSPLAN", `Claude-Abgleich 1 von 2 (spätere Abgleiche haben Vorrang):\n${first}`, `Claude-Abgleich 2 von 2 (spätere Abgleiche haben Vorrang):\n${last}`].map(text => prompt.indexOf(text));
      assert.ok(positions.every((position, i) => position >= 0 && (!i || position > positions[i - 1])), String(positions));
      if (rounds < 10) assert.ok(prompt.includes("Codex bestätigt den abgestimmten Plan."));
    });
  });
}

test("approving the original plan hands it over complete to the implementer", async () => {
  const original = `${longPlan}\nPFLICHT AM ENDE DES AUSGANGSPLANS`;
  const task = { id: "review", title: "Planprüfung", status: "Planfreigabe nötig", pendingPlanApproval: true,
    planReport: original, planReconciliation: "KONSENS\nABWEICHENDER ABGLEICH", planReviewReport: "ÄNDERUNGSVORSCHLAG\nPRÜFBEFUND",
    planDebate: [{ role: "Codex", text: "Einwand" }, { role: "Claude", text: "KONSENS\nABWEICHENDER ABGLEICH" }] };
  await withServer([task], async api => {
    assert.equal((await api.post("/tasks/review/plan-approval", { choice: "original" })).status, 200);
    const saved = await api.settled("review");
    const [prompt] = await api.calls();
    assert.ok(saved.approvedPlan.startsWith(`Vom Benutzer freigegebener Plan (Claude-Originalplan):\n${original}\n\nCodex-Prüfung:`));
    assert.ok(prompt.includes(saved.approvedPlan));
  });
});

test("a reconciliation identical to the original plan is not handed over twice", async () => {
  const original = "AUSGANGSPLAN MIT EINDEUTIGEM WORTLAUT";
  const early = "NOCH OFFEN\nEINMALIGE PFLICHTANFORDERUNG";
  const closing = "Codex bestätigt den abgestimmten Plan.\nPLAN BESTÄTIGT";
  const task = { id: "review", title: "Planprüfung", status: "Planfreigabe nötig", pendingPlanApproval: true,
    planReport: original, planReconciliation: original, planConsensusReport: `${original}\n\n${closing}`, planReviewReport: "PRÜFBEFUND",
    planDebate: [{ role: "Codex", text: "Einwand" }, { role: "Claude", text: early }, { role: "Codex", text: "Einwand 2" }, { role: "Claude", text: original }] };
  await withServer([task], async api => {
    assert.equal((await api.post("/tasks/review/plan-approval", { choice: "agreed" })).status, 200);
    const saved = await api.settled("review");
    const [prompt] = await api.calls();
    // Counted in the approved plan: the prompt may quote the plan elsewhere.
    assert.equal(saved.approvedPlan.split(original).length - 1, 1, saved.approvedPlan);
    for (const text of [`Ausgangsplan:\n${original}`, `Claude-Abgleich 1 von 1 (spätere Abgleiche haben Vorrang):\n${early}`, closing]) {
      assert.ok(saved.approvedPlan.includes(text), text);
    }
    assert.ok(prompt.includes(saved.approvedPlan));
  });
});

test("reconciliations count towards the approval limit and nothing starts above it", async () => {
  const task = { id: "review", title: "Planprüfung", status: "Planfreigabe nötig", pendingPlanApproval: true, planReport: "p".repeat(9_000),
    planReconciliation: "b".repeat(15_000), planDebate: [{ role: "Claude", text: "a".repeat(15_000) }, { role: "Claude", text: "b".repeat(15_000) }] };
  await withServer([task], async api => {
    const response = await api.post("/tasks/review/plan-approval", { choice: "agreed" });
    assert.equal(response.status, 500);
    assert.match((await response.json()).error, /38\.000 Zeichen/);
    assert.equal((await api.calls()).length, 0);
    assert.equal((await api.tasks())[0].status, "Planfreigabe nötig");
  });
});

// The older exchange never fits, so the omission notice is part of the prompt and of its limits.
for (const [limit, filler, max, size] of [
  ["character", "", 60_000, text => text.length],
  ["byte", "€".repeat(33_000), 120_000, text => Buffer.byteLength(text)]
]) {
  test(`plan review counts the omission notice towards the ${limit} limit`, async () => {
    const notice = "Älterer Austausch ausgelassen. Pflichtinhalte sind vollständig.";
    const review = planReport => ({ id: "review", title: "Planprüfung", status: "Gestoppt", resumeStage: "codex-plan-review",
      handoff: "Übergabe", projectMemory: "Gedächtnis", planReport,
      planDebate: [{ role: "Claude", text: "o".repeat(70_000) }, { role: "Codex", text: "Einwand" }, { role: "Claude", text: "Antwort" }] });
    const resume = async padding => {
      let result;
      await withServer([review(filler + "p".repeat(padding))], async api => {
        const response = await api.post("/tasks/review/resume");
        if (response.status === 202) await api.settled("review");
        result = { status: response.status, body: await response.json(), calls: await api.calls(), task: (await api.tasks())[0] };
      });
      return result;
    };
    const probe = await resume(1_000);
    assert.ok(probe.calls[0].endsWith(notice));
    const exact = 1_000 + max - size(probe.calls[0]);

    const atLimit = await resume(exact);
    assert.equal(atLimit.status, 202);
    assert.equal(size(atLimit.calls[0]), max);
    assert.ok(atLimit.calls[0].endsWith(notice));

    const above = await resume(exact + 1);
    assert.equal(above.status, 500, "prompt with notice exceeds the limit");
    assert.match(above.body.error, /Pflichtkontext.*60000 Zeichen und 120000 Bytes.*gesichert/);
    assert.equal(above.calls.length, 0);
    assert.equal(above.task.status, "Fehler");
    assert.equal(above.task.resumeStage, "codex-plan-review");
    assert.equal(above.task.planReport.length, filler.length + exact + 1);
  });
}

test("plan approval counts the omission notice towards its limit", async () => {
  const notice = "\n\n[Älterer Austausch ausgelassen; Pflichtinhalte bleiben vollständig.]";
  const frame = "Vom Benutzer freigegebener Plan (abgestimmter Plan):\n\n\nCodex-Prüfung:\nOK".length;
  const exact = 38_000 - frame - notice.length;
  for (const [length, status] of [[exact, 200], [exact + 1, 500]]) {
    const task = { id: "review", title: "Planprüfung", status: "Planfreigabe nötig", pendingPlanApproval: true,
      planConsensusReport: "p".repeat(length), planReviewReport: "OK", planDebate: [{ role: "Codex", text: "Einwand" }] };
    await withServer([task], async api => {
      const response = await api.post("/tasks/review/plan-approval", { choice: "agreed" });
      assert.equal(response.status, status);
      if (status === 200) {
        const saved = await api.settled("review");
        assert.equal(saved.approvedPlan.length, 38_000);
        assert.ok(saved.approvedPlan.endsWith(notice));
      } else {
        assert.match((await response.json()).error, /38\.000 Zeichen/);
        assert.equal((await api.calls()).length, 0);
        assert.equal((await api.tasks())[0].status, "Planfreigabe nötig");
      }
    });
  }
});

function pilotHarness(transport) {
  const active = new Map();
  const pilot = createPilot({ active, transport, selection: () => ({}), processAlive: () => false,
    isBusy: task => active.has(task.id), persist: async () => {} });
  const idle = async () => { while (active.size) await new Promise(resolve => setImmediate(resolve)); };
  return { pilot, idle };
}
const pilotTask = extra => ({ id: "p", title: "Test", description: "Auftrag", projectPath: "/test", discussion: [], ...extra });

test("pilot hands a long plan and the oldest of seven clarifications to the reviewer", async () => {
  const prompts = [];
  const { pilot, idle } = pilotHarness(async (_, phase, prompt) => { prompts.push(prompt); return phase === "plan" ? longPlan : "BESTÄTIGT"; });
  await pilot.act(pilotTask({ discussion: clarifications() }), { action: "start" });
  await idle();
  assert.ok(prompts[1].includes(longPlan));
  for (const { text } of clarifications()) assert.ok(prompts[1].includes(text));
});

test("pilot hands requirements behind the old cut to reviewer and implementer", async () => {
  const plan = `${longPlan}\n${"c".repeat(6_000)}\nPFLICHT AM PLANENDE`;
  const early = `${"k".repeat(9_000)} PFLICHT IN FRÜHER KLARSTELLUNG`;
  const prompts = {};
  const { pilot, idle } = pilotHarness(async (_, phase, prompt) => {
    prompts[phase] = prompt;
    return phase === "plan" ? plan : phase === "implementation" ? "Bericht" : "BESTÄTIGT";
  });
  const task = pilotTask({ discussion: [user(early, 0), ...clarifications()] });
  await pilot.act(task, { action: "start" });
  await idle();
  assert.equal(task.pilot.status, "done");
  for (const phase of ["planReview", "implementation"]) {
    assert.ok(prompts[phase].includes(plan), phase);
    assert.ok(prompts[phase].includes(early), phase);
  }
});

test("pilot marks shortened and omitted history", async () => {
  for (const [description, projectMemory, expected] of [
    ["Auftrag", "ALT".repeat(3_000), /\[Früherer Kontext gekürzt/],
    ["d".repeat(55_000), "m".repeat(5_000), /\[Früherer Kontext ausgelassen/]
  ]) {
    let seen;
    const { pilot, idle } = pilotHarness(async (_, __, prompt) => { seen ??= prompt; return "ENTSCHEIDUNG"; });
    await pilot.act(pilotTask({ description, projectMemory }), { action: "start" });
    await idle();
    assert.match(seen, expected);
    assert.ok(seen.includes(description));
  }
});

test("pilot context limits stop before the model and the step can be narrowed", async () => {
  for (const filler of ["x".repeat(61_000), "€".repeat(41_000)]) {
    let calls = 0;
    const { pilot, idle } = pilotHarness(async () => { calls++; return "ENTSCHEIDUNG"; });
    const task = pilotTask({ pilot: { step: 1, revision: 1, phase: "planReview", status: "paused", topic: "Groß", plan: filler,
      review: "", result: "", evidence: [], planRounds: 0, codeRounds: 0, userApprovedPlan: "alt", failure: { kind: "context" } } });
    await pilot.act(task, { action: "resume", revision: 1 });
    await idle();
    assert.equal(calls, 0);
    assert.equal(task.pilot.status, "paused");
    assert.equal(task.pilot.failure.kind, "context");
    assert.match(task.pilot.failure.message, /Pflichtkontext.*Zeichen.*Bytes/);
    assert.equal(task.pilot.plan, filler);

    assert.equal(await pilot.act(task, { action: "revise", topic: "Kleiner Teilschritt", revision: task.pilot.revision }), null);
    await idle();
    assert.equal(calls, 2);
    assert.equal(task.pilot.topic, "Kleiner Teilschritt");
    assert.equal(task.pilot.userApprovedPlan, undefined);
    assert.equal(task.pilotCheckpoints[0].plan, filler);
  }
});

test("revise stays blocked for pauses unrelated to context size", async () => {
  const { pilot } = pilotHarness(async () => assert.fail("no model call"));
  const task = pilotTask({ pilot: { step: 1, revision: 1, phase: "plan", status: "paused", failure: { kind: "limit" } } });
  assert.match(await pilot.act(task, { action: "revise", topic: "Neu", revision: 1 }), /nicht verfügbar/);
});

test("consultation alone stops at twelve calls without consensus", async () => {
  await withServer([origin([user("Beratung", 1)])], async api => {
    const response = await api.post("/tasks/origin/consult");
    assert.equal(response.status, 200, await response.text());
    assert.equal((await api.calls()).length, 12);
    assert.match((await api.tasks())[0].discussion.at(-1).text, /Beratungslimit.*12/);
  });
});

test("paused chat retries are idempotent and chat never answers a decision", async () => {
  for (const status of ["paused", "decision"]) {
    const pilot = { status, step: 1, phase: "codeReview", revision: 21, failure: { kind: "budget" } };
    await withServer([{ ...origin([]), pilot }], async api => {
      const body = { messageId: "chat-1", message: status === "paused" ? "Starte nicht, nur erklären" : "Starte Behebung" };
      for (let i = 0; i < 2; i++) assert.equal((await api.post("/tasks/origin/chat", body)).status, 200);
      const [task] = await api.tasks();
      assert.equal(task.discussion.length, 2);
      assert.equal(task.discussion.at(-1).role, "Beratung");
      assert.equal(task.pilot.status, status);
      assert.equal((await api.calls()).length, 1);
    });
  }
});
