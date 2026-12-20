import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { transitionStatus, adviceFinding, canHandOff, createPilot, failureGuidance, maxPlanRounds, pilotConnectionStatus, pilotFailure, pilotTransport, subscriptionEnvironment, writePilotNote } from "../pilot.mjs";

test("CLI and MCP approval failures have actionable guidance", () => {
  const cli = pilotFailure('"Auftrag" was read as a value of --allowedTools, not as a prompt');
  assert.equal(cli.kind, 'configuration');
  assert.match(failureGuidance(cli), /Argumente/);
  const approval = pilotFailure('MCP tool call cancelled: interactive approval is unavailable in exec mode');
  assert.equal(approval.kind, 'permission');
  assert.match(failureGuidance(approval), /MCP/);
});

test("Claude-Aufrufe verwenden ausschließlich den gemeinsamen Abo-Token", async () => {
  const token = "sk-ant-oat01-" + "a".repeat(32);
  const env = await subscriptionEnvironment({
    PATH: "/bin", ANTHROPIC_API_KEY: "test-api", ANTHROPIC_AUTH_TOKEN: "test-auth",
    CLAUDE_CODE_OAUTH_TOKEN: "old-token", CLAUDE_CODE_USE_BEDROCK: "1"
  }, { readAboToken: async () => token }, false);
  assert.equal(env.CLAUDE_CODE_OAUTH_TOKEN, token);
  assert.equal(env.ANTHROPIC_API_KEY, undefined);
  assert.equal(env.ANTHROPIC_AUTH_TOKEN, undefined);
  assert.equal(env.CLAUDE_CODE_USE_BEDROCK, undefined);
  assert.equal(env.PATH, "/bin");
  assert.equal(pilotFailure("There's an issue with the selected model").kind, "model");
});

const taskFixture = () => ({ id: "pilot", title: "Test", description: "Vollständiger Auftrag", projectPath: "/test", discussion: [] });

function harness(transport, prior, writeNote, runTest, checksumSource, options = {}) {
  const active = new Map();
  let stored = prior;
  const pilot = createPilot({
    active, transport, writeNote, runTest, checksumSource, selection: () => ({}), processAlive: () => false,
    isBusy: task => active.has(task.id),
    persist: async task => { stored = structuredClone(task); }, ...options
  });
  async function idle() {
    const deadline = Date.now() + 3000;
    while (active.size && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 10));
    assert.equal(active.size, 0);
    return structuredClone(stored);
  }
  return { pilot, idle };
}

test("the pilot offers only configured test commands and stops on a confirmed missing prerequisite", async () => {
  const phases = [];
  const runner = Object.assign(async () => assert.fail("no Docker test is configured"), {
    commandsFor: async () => ({})
  });
  const { pilot, idle } = harness(async (_actor, phase, prompt) => {
    phases.push(phase);
    assert.match(prompt, /kein Testbefehl eingerichtet/);
    assert.match(prompt, /Gleichwertigkeit eines Tests pro Pflichtfall/);
    assert.doesNotMatch(prompt, /TEST AUSFÜHREN:/);
    if (phase === "plan") return "Prüfplan";
    if (phase === "planReview") return "BESTÄTIGT";
    if (phase === "implementation") return "Ein Nachweis fehlt, weil kein Testzugang vorhanden ist.";
    return "BLOCKIERT\nOhne Testzugang kann das Ergebnis nicht am Zielsystem bestätigt werden.";
  }, undefined, undefined, runner);
  assert.equal(await pilot.act(taskFixture(), { action: "start" }), null);
  const { pilot: state } = await idle();
  assert.deepEqual(phases, ["plan", "planReview", "implementation", "codeReview"]);
  assert.equal(state.failure.kind, "tests");
  assert.equal(state.status, "paused");
  assert.equal(state.metrics.dockerRuns, 0);
});

test("the observed trailing test request and review loop completes automatically with checksum reuse", async () => {
  const calls = [];
  let checksum = "a".repeat(64);
  let dockerRuns = 0;
  let implementation = 0;
  const { pilot, idle } = harness(async (actor, phase, prompt) => {
    calls.push({ actor, phase, prompt });
    if (phase === "plan") return "Plan";
    if (phase === "planReview") return "BESTÄTIGT";
    if (phase === "implementation") {
      if (/Dein vorheriger Bericht vor der Testanforderung/.test(prompt)) return "Codex-Bericht mit Testnachweis";
      implementation++;
      if (implementation > 1) checksum = String.fromCharCode(96 + implementation).repeat(64);
      return `Codex-Bericht ${implementation}\n\n**TEST AUSFÜHREN: regression**`;
    }
    if (calls.filter(call => call.phase === "codeReview").length === 1) return "ÄNDERUNG\nBefund 1: konkrete Korrektur";
    if (calls.filter(call => call.phase === "codeReview").length === 2) {
      return "ÄNDERUNG\nBefund 2: vollständiger Befund mit Testanforderung\n`TEST AUSFÜHREN: regression`";
    }
    if (calls.filter(call => call.phase === "codeReview").length === 3) return "ÄNDERUNG\nBefund 3: weitere konkrete Korrektur";
    if (calls.filter(call => call.phase === "codeReview").length === 4) return "TEST AUSFÜHREN: regression";
    if (calls.filter(call => call.phase === "codeReview").length === 5) {
      assert.match(prompt, /regression · passed/);
      return "BESTÄTIGT";
    }
    assert.match(prompt, /TEST AUSFÜHREN:/);
    return "BESTÄTIGT";
  }, undefined, undefined, async ({ name }) => {
    dockerRuns++;
    return { name, status: "passed", at: `2026-01-01T10:00:0${dockerRuns}Z`, checksum,
      entries: 12, command: "npm test", source: "/test", log: `/test/${dockerRuns}.log`, tail: "passed" };
  }, async () => checksum);

  await pilot.act(taskFixture(), { action: "start" });
  const result = await idle();
  assert.equal(result.pilot.status, "done", JSON.stringify(result.pilot.failure));
  assert.equal(dockerRuns, 4);
  assert.equal(implementation, 4);
  assert.deepEqual(calls.map(call => call.actor), [
    "chatgpt", "claude", "claude-code", "claude-code", "codex", "claude-code", "claude-code",
    "codex", "claude-code", "claude-code", "codex", "claude-code", "claude-code", "codex", "codex"
  ]);
  assert.match(calls[8].prompt, /Befund 2: vollständiger Befund mit Testanforderung/);
  assert.equal(result.pilot.testResults.filter(test => test.reused).length, 1);
});

test("a review finding with a trailing test marker reaches implementation intact without rerunning a matching test", async () => {
  const checksum = "9".repeat(64);
  const phases = [];
  let implementationTurns = 0;
  let reviewTurns = 0;
  let dockerRuns = 0;
  const finding = "ÄNDERUNG\nVollständiger Befund: Der gespeicherte Filter verliert bei leerem Suchtext seinen Zustand. Korrektur: Zustand beim Wechsel des Filters erhalten.";
  const { pilot, idle } = harness(async (_actor, phase, prompt) => {
    phases.push(phase);
    if (phase === "plan") return "Plan";
    if (phase === "planReview") return "BESTÄTIGT";
    if (phase === "implementation") {
      implementationTurns++;
      if (implementationTurns === 1) return "Erster Umsetzungsbericht\nTEST AUSFÜHREN: regression";
      if (implementationTurns === 2) return "Bericht nach dem gespeicherten Testergebnis";
      if (implementationTurns === 3) {
        assert.ok(prompt.includes(finding), "the complete review finding must be passed to the implementer");
        return "Korrekturbericht";
      }
      return "BESTÄTIGT";
    }
    if (phase === "codeReview") return reviewTurns++ === 0
      ? `${finding}\nTEST AUSFÜHREN: regression` : "BESTÄTIGT";
    return "BESTÄTIGT";
  }, undefined, undefined, async ({ name }) => {
    dockerRuns++;
    return { name, status: "passed", checksum, at: "2026-01-01T10:00:00Z" };
  }, async () => checksum);
  await pilot.act(taskFixture(), { action: "start" });
  const result = await idle();
  assert.equal(result.pilot.status, "done", JSON.stringify(result.pilot.failure));
  assert.equal(dockerRuns, 1);
  assert.equal(implementationTurns, 3);
  assert.deepEqual(phases, ["plan", "planReview", "implementation", "implementation", "codeReview", "implementation", "codeReview"]);
  assert.ok(result.discussion.some(entry => entry.text === finding));
});

test("alternating tested checksums hit the report-turn limit and finish without a click", async () => {
  let checksum = "a".repeat(64);
  let implementationTurns = 0;
  let dockerRuns = 0;
  const { pilot, idle } = harness(async (_actor, phase) => {
    if (phase === "plan") return "Plan";
    if (phase === "planReview") return "BESTÄTIGT";
    if (phase === "implementation") {
      implementationTurns++;
      if (implementationTurns >= 20) throw new Error("alternating-checksum test exceeded its safety limit");
      if (implementationTurns === 3) checksum = "b".repeat(64);
      if (implementationTurns === 5) checksum = "a".repeat(64);
      return "TEST AUSFÜHREN: regression";
    }
    return "BESTÄTIGT";
  }, undefined, undefined, async ({ name }) => {
    dockerRuns++;
    return { name, status: "passed", checksum, at: `2026-01-01T10:00:0${dockerRuns}Z` };
  }, async () => checksum);
  await pilot.act(taskFixture(), { action: "start" });
  const result = await idle();
  assert.equal(result.pilot.status, "done", JSON.stringify(result.pilot.failure));
  assert.equal(implementationTurns, 6);
  assert.equal(dockerRuns, 2);
  assert.ok(result.discussion.some(entry => /Ersatzbericht/.test(entry.text)));
});

test("an implementation report with a trailing test marker is accepted at the report limit", async () => {
  let checksum = "a".repeat(64);
  let implementationTurns = 0;
  let dockerRuns = 0;
  const { pilot, idle } = harness(async (_actor, phase) => {
    if (phase === "plan") return "Plan";
    if (phase === "planReview") return "BESTÄTIGT";
    if (phase === "implementation") {
      implementationTurns++;
      if (implementationTurns >= 20) throw new Error("report-with-marker test exceeded its safety limit");
      if (implementationTurns === 3) checksum = "b".repeat(64);
      if (implementationTurns === 5) checksum = "a".repeat(64);
      if (implementationTurns === 6) return "Abschlussbericht nach den wiederverwendeten Nachweisen\nTEST AUSFÜHREN: regression";
      return "TEST AUSFÜHREN: regression";
    }
    return "BESTÄTIGT";
  }, undefined, undefined, async ({ name }) => {
    dockerRuns++;
    return { name, status: "passed", checksum, at: `2026-01-01T10:00:0${dockerRuns}Z` };
  }, async () => checksum);
  await pilot.act(taskFixture(), { action: "start" });
  const result = await idle();
  assert.equal(result.pilot.status, "done", JSON.stringify(result.pilot.failure));
  assert.equal(implementationTurns, 6);
  assert.equal(dockerRuns, 2);
  assert.ok(result.discussion.some(entry => entry.text === "Abschlussbericht nach den wiederverwendeten Nachweisen"));
});

test("review-only test requests stop after six turns without inventing a verdict", async () => {
  let checksum = "a".repeat(64);
  let reviewTurns = 0;
  let dockerRuns = 0;
  const { pilot, idle } = harness(async (_actor, phase) => {
    if (phase === "plan") return "Plan";
    if (phase === "planReview") return "BESTÄTIGT";
    if (phase === "implementation") return "Umsetzungsbericht";
    if (phase === "codeReview") {
      reviewTurns++;
      if (reviewTurns >= 20) throw new Error("review-only test exceeded its safety limit");
      if (reviewTurns === 3) checksum = "b".repeat(64);
      if (reviewTurns === 5) checksum = "a".repeat(64);
      return "TEST AUSFÜHREN: regression";
    }
    return "BESTÄTIGT";
  }, undefined, undefined, async ({ name }) => {
    dockerRuns++;
    return { name, status: "passed", checksum, at: `2026-01-01T10:00:0${dockerRuns}Z` };
  }, async () => checksum);
  await pilot.act(taskFixture(), { action: "start" });
  const result = await idle();
  assert.equal(result.pilot.status, "paused");
  assert.equal(result.pilot.failure.kind, "tests");
  assert.equal(reviewTurns, 6);
  assert.equal(dockerRuns, 2);
  assert.equal(result.discussion.some(entry => entry.role === "Codex" && entry.pilotActor === "codex"), false);
});

test("a sixth implementation turn can still test a new source after three report turns", async () => {
  let checksum = "a".repeat(64);
  let implementationTurns = 0;
  let dockerRuns = 0;
  const { pilot, idle } = harness(async (_actor, phase) => {
    if (phase === "plan") return "Plan";
    if (phase === "planReview") return "BESTÄTIGT";
    if (phase !== "implementation") return "BESTÄTIGT";
    implementationTurns++;
    if (implementationTurns >= 20) throw new Error("new-source test exceeded its safety limit");
    if (implementationTurns === 3) checksum = "b".repeat(64);
    if (implementationTurns === 5) checksum = "a".repeat(64);
    if (implementationTurns === 6) checksum = "c".repeat(64);
    return implementationTurns < 7 ? "TEST AUSFÜHREN: regression" : "Abschlussbericht";
  }, undefined, undefined, async ({ name }) => {
    dockerRuns++;
    return { name, status: "passed", checksum, at: `2026-01-01T10:00:0${dockerRuns}Z` };
  }, async () => checksum);
  await pilot.act(taskFixture(), { action: "start" });
  const result = await idle();
  assert.equal(result.pilot.status, "done", JSON.stringify(result.pilot.failure));
  assert.equal(implementationTurns, 7);
  assert.equal(dockerRuns, 3);
  assert.equal(result.pilot.testResults.at(-1).checksum, "c".repeat(64));
});

test("a new source remains testable after three report-only turns", async () => {
  let checksum = "a".repeat(64);
  let implementationTurns = 0;
  let dockerRuns = 0;
  const { pilot, idle } = harness(async (_actor, phase) => {
    if (phase === "plan") return "Plan";
    if (phase === "planReview") return "BESTÄTIGT";
    if (phase !== "implementation") return "BESTÄTIGT";
    implementationTurns++;
    if (implementationTurns === 5) checksum = "c".repeat(64);
    if (implementationTurns < 6) return "TEST AUSFÜHREN: regression";
    return "Abschlussbericht";
  }, undefined, undefined, async ({ name }) => {
    dockerRuns++;
    return { name, status: "passed", checksum, at: `2026-01-01T10:00:0${dockerRuns}Z` };
  }, async () => checksum);
  await pilot.act(taskFixture(), { action: "start" });
  const result = await idle();
  assert.equal(result.pilot.status, "done", JSON.stringify(result.pilot.failure));
  assert.equal(dockerRuns, 2);
  assert.equal(implementationTurns, 6);
  assert.equal(result.pilot.testResults.at(-1).checksum, "c".repeat(64));
});

test("a changed source in a report-only turn is tested and its report is retained", async () => {
  let checksum = "a".repeat(64);
  let implementation = 0;
  let dockerRuns = 0;
  const { pilot, idle } = harness(async (_actor, phase, prompt) => {
    if (phase === "plan") return "Plan";
    if (phase === "planReview") return "BESTÄTIGT";
    if (phase !== "implementation") return "BESTÄTIGT";
    implementation++;
    if (implementation === 1) return "TEST AUSFÜHREN: regression";
    if (implementation === 2) return "Bericht vor Wiederverwendung\nTEST AUSFÜHREN: regression";
    if (implementation === 3) {
      checksum = "b".repeat(64);
      return "Bericht vor dem Test\nTEST AUSFÜHREN: regression";
    }
    assert.match(prompt, /Bericht vor dem Test/);
    assert.match(prompt, /Liefere jetzt den Abschlussbericht/);
    return "Abschlussbericht";
  }, undefined, undefined, async ({ name }) => {
    dockerRuns++;
    return { name, status: "passed", checksum: dockerRuns === 1 ? "a".repeat(64) : "b".repeat(64), at: "2026-01-01T10:00:00Z" };
  }, async () => checksum);
  await pilot.act(taskFixture(), { action: "start" });
  const result = await idle();
  assert.equal(result.pilot.status, "done", JSON.stringify(result.pilot.failure));
  assert.equal(dockerRuns, 2);
  assert.ok(result.discussion.some(entry => entry.text === "Bericht vor dem Test"));
});

for (const firstStatus of ["failed", "blocked"]) {
  test(`a new source in the normal follow-up turn can rerun a ${firstStatus} test`, async () => {
    let checksum = "a".repeat(64);
    let implementationTurns = 0;
    const runs = [];
    const { pilot, idle } = harness(async (_actor, phase, prompt) => {
      if (phase === "plan") return "Plan";
      if (phase === "planReview") return "BESTÄTIGT";
      if (phase !== "implementation") return "BESTÄTIGT";
      implementationTurns++;
      if (implementationTurns === 1) return "Test auf Stand A\nTEST AUSFÜHREN: regression";
      if (implementationTurns === 2) {
        assert.match(prompt, /nach einer Codeänderung darfst du sie für den neuen Quellstand erneut anfordern/);
        checksum = "b".repeat(64);
        return "Korrektur auf Stand B\nTEST AUSFÜHREN: regression";
      }
      assert.match(prompt, /sha256:b{64}/);
      assert.match(prompt, /regression · passed/);
      return "Abschlussbericht nach erfolgreichem Test auf B";
    }, undefined, undefined, async ({ name }) => {
      runs.push(checksum);
      return { name, status: runs.length === 1 ? firstStatus : "passed", checksum,
        at: `2026-01-01T10:00:0${runs.length}Z`, tail: firstStatus };
    }, async () => checksum);
    await pilot.act(taskFixture(), { action: "start" });
    const result = await idle();
    assert.equal(result.pilot.status, "done", JSON.stringify(result.pilot.failure));
    assert.deepEqual(runs, ["a".repeat(64), "b".repeat(64)]);
    assert.equal(result.pilot.testResults.length, 2);
    assert.equal(result.pilot.testResults[0].status, firstStatus);
    assert.equal(result.pilot.testResults[1].status, "passed");
  });
}

test("source changes cannot reopen report-only after the four-run turn limit", async () => {
  let checksum = "b".repeat(64);
  let calls = 0;
  const prior = { ...taskFixture(), pilot: { step: 1, revision: 1, phase: "implementation", status: "paused",
    topic: "report limit", plan: "Plan", sourceChecksum: checksum, testReportOnly: true,
    reportSourceChecksum: "a".repeat(64), testTurnRuns: 4, testRequests: ["regression"], evidence: [], failure: { kind: "error" } } };
  const { pilot, idle } = harness(async (_actor, phase, prompt) => {
    calls++;
    if (phase === "implementation") {
      assert.match(prompt, /Liefere jetzt den Abschlussbericht/);
      checksum = "c".repeat(64);
      return "Bericht trotz erneutem Testmarker\nTEST AUSFÜHREN: regression";
    }
    return "BESTÄTIGT";
  }, prior, undefined, async () => assert.fail("Docker limit must prevent another run"), async () => checksum);
  await pilot.act(prior, { action: "resume", revision: 1 });
  const result = await idle();
  assert.equal(result.pilot.status, "done");
  assert.equal(calls, 2);
});

test("a source change in a report-only response does not constrain the next role", async () => {
  let checksum = "a".repeat(64);
  let dockerRuns = 0;
  let codeReviews = 0;
  const { pilot, idle } = harness(async (_actor, phase, prompt) => {
    if (phase === "plan") return "Plan";
    if (phase === "planReview") return "BESTÄTIGT";
    if (phase === "implementation") {
      if (dockerRuns === 0) return "TEST AUSFÜHREN: regression";
      if (dockerRuns === 1) {
        checksum = "b".repeat(64);
        return "Korrekturbericht";
      }
      return "Umsetzungsbericht";
    }
    if (phase === "codeReview" && codeReviews++ === 0) return "TEST AUSFÜHREN: regression";
    if (phase === "codeReview" && codeReviews === 2) {
      assert.doesNotMatch(prompt, /Liefere jetzt den Abschlussbericht/);
      return "TEST AUSFÜHREN: browser";
    }
    return "BESTÄTIGT";
  }, undefined, undefined, async ({ name }) => {
    dockerRuns++;
    return { name, status: "passed", checksum, at: `2026-01-01T10:00:0${dockerRuns}Z` };
  }, async () => checksum);
  await pilot.act(taskFixture(), { action: "start" });
  const result = await idle();
  assert.equal(result.pilot.status, "done", JSON.stringify(result.pilot.failure));
  assert.equal(dockerRuns, 3);
  assert.ok(result.pilot.testResults.some(test => test.name === "browser" && test.status === "passed"));
});

test("a reused regression result leaves an untested browser test available", async () => {
  const checksum = "b".repeat(64);
  let dockerRuns = 0;
  let reviewTurns = 0;
  const prompts = [];
  const { pilot, idle } = harness(async (_actor, phase, prompt) => {
    if (phase === "plan") return "Plan";
    if (phase === "planReview") return "BESTÄTIGT";
    if (phase === "implementation") return "Umsetzungsbericht\nTEST AUSFÜHREN: regression";
    prompts.push(prompt);
    reviewTurns++;
    if (reviewTurns === 1) return "TEST AUSFÜHREN: regression";
    if (reviewTurns === 2) return "TEST AUSFÜHREN: browser";
    return "BESTÄTIGT";
  }, undefined, undefined, async ({ name }) => {
    dockerRuns++;
    return { name, status: "passed", checksum, at: `2026-01-01T10:00:0${dockerRuns}Z` };
  }, async () => checksum);
  await pilot.act(taskFixture(), { action: "start" });
  const result = await idle();
  assert.equal(result.pilot.status, "done", JSON.stringify(result.pilot.failure));
  assert.equal(dockerRuns, 2);
  assert.match(prompts[1], /Liefere jetzt den Abschlussbericht/);
  assert.match(prompts[1], /TEST AUSFÜHREN: browser/);
  assert.match(prompts[2], /browser · passed/);
  assert.equal(result.pilot.testResults.filter(item => item.name === "regression" && item.reused).length, 1);
  assert.ok(result.pilot.testResults.some(item => item.name === "browser" && item.status === "passed"));
});

for (const status of ["passed", "blocked"]) {
  test(`alternating regression and browser requests stop after both ${status} results`, async () => {
    const checksum = `${status === "passed" ? "9" : "8"}`.repeat(64);
    const calls = [];
    let implementationTurns = 0;
    let dockerRuns = 0;
    const { pilot, idle } = harness(async (_actor, phase, prompt) => {
      calls.push({ phase, prompt });
      if (phase === "plan") return "Plan";
      if (phase === "planReview") return "BESTÄTIGT";
      if (phase === "implementation") {
        implementationTurns++;
        if (implementationTurns === 1) return "Bericht vor regression\nTEST AUSFÜHREN: regression";
        if (implementationTurns === 2) return "Bericht vor browser\nTEST AUSFÜHREN: browser";
        if (implementationTurns === 3) return "TEST AUSFÜHREN: regression";
        assert.match(prompt, /Liefere jetzt den Abschlussbericht/);
        assert.match(prompt, /Bericht vor browser/);
        assert.doesNotMatch(prompt, /TEST AUSFÜHREN: regression/);
        return "Abschlussbericht nach beiden Testnachweisen";
      }
      return "BESTÄTIGT";
    }, undefined, undefined, async ({ name }) => {
      dockerRuns++;
      return { name, status, checksum, at: `2026-01-01T10:00:0${dockerRuns}Z` };
    }, async () => checksum);

    await pilot.act(taskFixture(), { action: "start" });
    const result = await idle();
    assert.equal(result.pilot.status, "done", JSON.stringify(result.pilot.failure));
    assert.equal(implementationTurns, 4);
    assert.equal(dockerRuns, 2);
    assert.equal(result.pilot.testResults.length, 2);
    assert.ok(result.pilot.result.includes("Abschlussbericht nach beiden Testnachweisen"));
  });
}

test("a repeated report-only test marker gets a replacement implementation report", async () => {
  let implementationTurns = 0;
  let dockerRuns = 0;
  const { pilot, idle } = harness(async (_actor, phase) => {
    if (phase === "plan") return "Plan";
    if (phase === "planReview") return "BESTÄTIGT";
    if (phase === "implementation") {
      implementationTurns++;
      return implementationTurns === 1 ? "TEST AUSFÜHREN: regression" : "TEST AUSFÜHREN: regression";
    }
    return "BESTÄTIGT";
  }, undefined, undefined, async ({ name }) => {
    dockerRuns++;
    return { name, status: "passed", checksum: "c".repeat(64), at: "2026-01-01T10:00:00Z" };
  }, async () => "c".repeat(64));
  await pilot.act(taskFixture(), { action: "start" });
  const result = await idle();
  assert.equal(result.pilot.status, "done", JSON.stringify(result.pilot.failure));
  assert.equal(dockerRuns, 1);
  assert.equal(implementationTurns, 5);
  assert.match(result.pilot.result, /Kein Modellbericht geliefert/);
  assert.match(result.pilot.result, /regression: passed/);
});

test("a report-only follow-up preserves the original implementation report and locks a mismatched source test", async () => {
  const requestedChecksum = "a".repeat(64);
  const containerChecksum = "c".repeat(64);
  const calls = [];
  let implementationTurns = 0;
  let dockerRuns = 0;
  const { pilot, idle } = harness(async (_actor, phase, prompt) => {
    calls.push({ phase, prompt });
    if (phase === "plan") return "Plan";
    if (phase === "planReview") return "BESTÄTIGT";
    if (phase === "implementation") {
      implementationTurns++;
      if (implementationTurns === 1) return "ORIGINALBERICHT: Änderungen und offene Punkte\nTEST AUSFÜHREN: regression";
      if (implementationTurns === 2) return "TEST AUSFÜHREN: regression";
      assert.match(prompt, /Dein vorheriger Bericht vor der Testanforderung/);
      return "TEST AUSFÜHREN: regression";
    }
    assert.match(prompt, /ORIGINALBERICHT: Änderungen und offene Punkte/);
    assert.match(prompt, /Bericht vor der Testanforderung/);
    assert.doesNotMatch(prompt, /Kein Modellbericht geliefert/);
    return "BESTÄTIGT";
  }, undefined, undefined, async ({ name }) => {
    dockerRuns++;
    return { name, status: "passed", checksum: containerChecksum, at: "2026-01-01T10:00:00Z" };
  }, async () => requestedChecksum);
  await pilot.act(taskFixture(), { action: "start" });
  const result = await idle();
  assert.equal(result.pilot.status, "done", JSON.stringify(result.pilot.failure));
  assert.equal(dockerRuns, 1);
  assert.equal(implementationTurns, 5);
  assert.match(result.pilot.result, /ORIGINALBERICHT: Änderungen und offene Punkte/);
  assert.match(result.pilot.result, /Bericht vor der Testanforderung/);
  assert.ok(calls.some(call => call.phase === "codeReview" && /regression · passed/.test(call.prompt)));
});

test("a repeated report-only test marker in review pauses without inventing a verdict", async () => {
  const checksum = "d".repeat(64);
  const prior = { ...taskFixture(), pilot: { step: 1, revision: 1, phase: "codeReview", status: "paused", topic: "review report",
    plan: "Plan", result: "Umsetzung", review: "", sourceChecksum: checksum, testReportOnly: true,
    reportSourceChecksum: checksum, reportOnlyTest: "regression", testRequests: ["regression"],
    testResults: [{ actor: "Claude Code", name: "regression", status: "passed", checksum, at: "2026-01-01T10:00:00Z" }],
    evidence: [], failure: { kind: "error" } } };
  const { pilot, idle } = harness(async (_actor, phase) => phase === "codeReview" ? "TEST AUSFÜHREN: regression" : "BESTÄTIGT",
    prior, undefined, async () => assert.fail("same-source test must not rerun"), async () => checksum);
  await pilot.act(prior, { action: "resume", revision: 1 });
  const result = await idle();
  assert.equal(result.pilot.status, "paused");
  assert.match(result.pilot.failure.message, /erfindet in dieser Phase keinen Plan oder Prüfspruch/);
});

for (const phase of ["plan", "planReview", "codeReview"]) {
  test(`a bare repeated report-only test marker pauses in ${phase}`, async () => {
    const checksum = "e".repeat(64);
    const prior = { ...taskFixture(), pilot: { step: 1, revision: 1, phase, status: "paused", topic: "report only",
      plan: "Plan", result: "Umsetzung", review: "", sourceChecksum: checksum, testReportOnly: true,
      reportSourceChecksum: checksum, reportOnlyTest: "regression", testRequests: ["regression"],
      testResults: [{ actor: phase === "plan" ? "ChatGPT" : phase === "planReview" ? "Claude" : "Claude Code",
        name: "regression", status: "passed", checksum, at: "2026-01-01T10:00:00Z" }],
      evidence: [], failure: { kind: "error" } } };
    const { pilot, idle } = harness(async () => "TEST AUSFÜHREN: regression", prior, undefined,
      async () => assert.fail("the repeated test must not run again"), async () => checksum);
    await pilot.act(prior, { action: "resume", revision: 1 });
    const result = await idle();
    assert.equal(result.pilot.status, "paused");
    assert.equal(result.pilot.failure.kind, "tests");
    assert.match(result.pilot.failure.message, /erfindet in dieser Phase keinen Plan oder Prüfspruch/);
  });
}

test("a report with a repeated test marker is accepted in the report-only turn", async () => {
  const checksum = "f".repeat(64);
  const prior = { ...taskFixture(), pilot: { step: 1, revision: 1, phase: "implementation", status: "paused", topic: "report only",
    plan: "Plan", result: "", review: "", sourceChecksum: checksum, testReportOnly: true,
    reportSourceChecksum: checksum, reportOnlyTest: "regression", testRequests: ["regression"],
    testResults: [{ actor: "Codex", name: "regression", status: "passed", checksum, at: "2026-01-01T10:00:00Z" }],
    evidence: [], failure: { kind: "error" } } };
  const { pilot, idle } = harness(async (_actor, phase) => phase === "implementation"
    ? "Umsetzungsbericht mit Nachweis\nTEST AUSFÜHREN: regression" : "BESTÄTIGT",
  prior, undefined, async () => assert.fail("the repeated test must not run again"), async () => checksum);
  await pilot.act(prior, { action: "resume", revision: 1 });
  const result = await idle();
  assert.equal(result.pilot.status, "done");
  assert.equal(result.pilot.result, "Umsetzungsbericht mit Nachweis");
});

test("manual continuation clears a blocked-test lock and permits a fresh Docker run", async () => {
  const checksum = "e".repeat(64);
  const prior = { ...taskFixture(), pilot: { step: 1, revision: 1, phase: "implementation", status: "paused",
    topic: "resume blocked test", plan: "Plan", sourceChecksum: checksum, testActor: "codex", testTurnRuns: 1, reportTurns: 3,
    blockedTestRequests: [`regression:${checksum}`], evidence: [], failure: { kind: "tests", message: "Docker unavailable" } } };
  let dockerRuns = 0;
  const { pilot, idle } = harness(async (_actor, phase, prompt) => {
    if (phase === "implementation" && /TEST AUSFÜHREN: regression/.test(prompt)) return "TEST AUSFÜHREN: regression";
    if (phase === "implementation") return "Abschlussbericht";
    return "BESTÄTIGT";
  }, prior, undefined, async ({ name }) => {
    dockerRuns++;
    return { name, status: "passed", checksum, at: "2026-01-01T10:00:00Z" };
  }, async () => checksum);
  await pilot.act(prior, { action: "resume", revision: 1 });
  const result = await idle();
  assert.equal(result.pilot.status, "done");
  assert.equal(dockerRuns, 1);
  assert.equal(result.pilot.reportTurns, 0);
});

test("manual continuation resets report turns on the pausedBefore early return", async () => {
  const prior = { ...taskFixture(), pilot: { step: 1, revision: 1, phase: "implementation", status: "paused",
    topic: "pausedBefore resume", plan: "Plan", testActor: "codex", reportTurns: 3, pausedBefore: "paused",
    evidence: [], failure: { kind: "context", message: "Context checkpoint" } } };
  const { pilot, idle } = harness(async () => assert.fail("pausedBefore must return before a model call"), prior);
  await pilot.act(prior, { action: "resume", revision: 1 });
  const result = await idle();
  assert.equal(result.pilot.status, "paused");
  assert.equal(result.pilot.reportTurns, 0);
  assert.equal(result.pilot.pausedBefore, undefined);
});

test("automatic resumption preserves the report-turn limit", async () => {
  const checksum = "f".repeat(64);
  const prior = { ...taskFixture(), pilot: { step: 1, revision: 1, phase: "implementation", status: "paused",
    topic: "automatic report limit", plan: "Plan", sourceChecksum: checksum, testActor: "codex", reportTurns: 3,
    testTurnEvidence: [`regression:${checksum}`], testResults: [{ actor: "Codex", name: "regression", status: "passed", checksum,
      at: "2026-01-01T10:00:00Z" }], testRequests: ["regression"], evidence: [], autoRetry: true, automaticAttempts: 0,
    failure: { kind: "context", retryAt: "2020-01-01T00:00:00Z" } } };
  let implementationTurns = 0;
  const { pilot, idle } = harness(async (_actor, phase) => {
    if (phase === "implementation") {
      implementationTurns++;
      return "TEST AUSFÜHREN: regression";
    }
    return "BESTÄTIGT";
  }, prior, undefined, async () => assert.fail("the repeated result must be reused"), async () => checksum);
  await pilot.act(prior, { action: "auto", revision: 1 });
  const result = await idle();
  assert.equal(result.pilot.status, "done", JSON.stringify(result.pilot.failure));
  assert.equal(implementationTurns, 1);
});

test("a blocked test is limited within a role turn, then can run for the next role", async () => {
  const phases = [];
  let dockerRuns = 0;
  const { pilot, idle } = harness(async (_actor, phase, prompt) => {
    phases.push(phase);
    if (phase === "plan" || phase === "planReview") {
      if (!prompt.includes("Bericht vor dem Test")) return "Bericht vor dem Test\nTEST AUSFÜHREN: regression";
      return phase === "plan" ? "Plan" : "BESTÄTIGT";
    }
    return phase === "implementation" ? "Umsetzung" : "BESTÄTIGT";
  }, undefined, undefined, async ({ name }) => {
    dockerRuns++;
    return { name, status: "blocked", at: "2026-01-01T10:00:00Z" };
  }, async () => null);
  await pilot.act(taskFixture(), { action: "start" });
  const result = await idle();
  assert.equal(result.pilot.status, "done");
  assert.equal(dockerRuns, 2);
  assert.deepEqual(phases.slice(0, 4), ["plan", "plan", "planReview", "planReview"]);
});

test("resuming a review clears the old checksum anchor so the finding reaches implementation", async () => {
  const checksum = "c".repeat(64);
  const prior = { ...taskFixture(), pilot: { step: 1, revision: 1, phase: "codeReview", status: "paused", topic: "resume",
    plan: "Plan", result: "Umsetzung", review: "ÄNDERUNG\nBefund", sourceChecksum: checksum,
    lastFindingChecksum: checksum, codeRounds: 2, evidence: [], failure: { kind: "review" } } };
  const phases = [];
  let reviewCount = 0;
  const { pilot, idle } = harness(async (_actor, phase) => {
    phases.push(phase);
    if (phase === "codeReview" && reviewCount++ === 0) return "ÄNDERUNG\nBefund nach Wiederaufnahme";
    return phase === "implementation" ? "Korrektur" : "BESTÄTIGT";
  }, prior, undefined, undefined, async () => checksum);
  await pilot.act(prior, { action: "resume", revision: 1 });
  const result = await idle();
  assert.equal(result.pilot.status, "done");
  assert.deepEqual(phases, ["codeReview", "implementation", "codeReview"]);
});

test("two findings on the same unchanged source pause with the no-progress reason", async () => {
  const checksum = "f".repeat(64);
  let reviews = 0;
  const { pilot, idle } = harness(async (_actor, phase) => {
    if (phase === "plan") return "Plan";
    if (phase === "planReview") return "BESTÄTIGT";
    if (phase === "implementation") return "Same source implementation";
    return ++reviews <= 2 ? "ÄNDERUNG\nConcrete issue" : "BESTÄTIGT";
  }, undefined, undefined, undefined, async () => checksum);
  await pilot.act(taskFixture(), { action: "start" });
  const result = await idle();
  assert.equal(result.pilot.status, "paused");
  assert.match(result.pilot.failure.message, /denselben Quellstand/);
  assert.equal(reviews, 2);
});

test("checksum failures retain the per-turn request limit", async () => {
  let requests = 0;
  let runs = 0;
  const { pilot, idle } = harness(async (_actor, phase, prompt) => {
    if (phase === "plan") return "Plan";
    if (phase === "planReview") return "BESTÄTIGT";
    if (phase === "implementation") {
      requests++;
      return requests <= 2 ? "TEST AUSFÜHREN: regression" : "Bericht";
    }
    return "BESTÄTIGT";
  }, undefined, undefined, async ({ name }) => {
    runs++;
    return { name, status: "passed", at: "2026-01-01T10:00:00Z" };
  }, async () => { throw new Error("checksum unavailable"); });
  await pilot.act(taskFixture(), { action: "start" });
  const result = await idle();
  assert.equal(result.pilot.status, "done");
  assert.equal(runs, 1);
  assert.equal(requests, 3);
});

test("a plan verdict after explanatory text routes the complete finding without Docker", async () => {
  let dockerRuns = 0;
  const seen = [];
  let plans = 0;
  let reviews = 0;
  const { pilot, idle } = harness(async (_actor, phase, prompt) => {
    if (phase === "plan") { if (plans++) seen.push(prompt); return plans === 1 ? "Plan" : "Revidierter Plan"; }
    if (phase === "planReview" && reviews++ === 0) return "Fachlicher Befund\nÄNDERUNG\nBitte korrigieren.\nTEST AUSFÜHREN: regression";
    if (phase === "planReview") return "BESTÄTIGT";
    return phase === "implementation" ? "Umsetzung" : "BESTÄTIGT";
  }, undefined, undefined, async () => { dockerRuns++; return { status: "passed" }; });
  await pilot.act(taskFixture(), { action: "start" });
  const result = await idle();
  assert.equal(result.pilot.status, "done");
  assert.equal(dockerRuns, 0);
  assert.match(seen[0], /Fachlicher Befund[\s\S]*Bitte korrigieren/);
});

test("an oversized pending report is omitted visibly without pausing required context", async () => {
  const prior = { ...taskFixture(), pilot: { step: 1, revision: 1, phase: "implementation", status: "paused", topic: "large report",
    plan: "p".repeat(45_000), result: "", review: "", pendingReport: "r".repeat(17_000), testReportOnly: true,
    sourceChecksum: "d".repeat(64), reportSourceChecksum: "d".repeat(64), evidence: [], failure: { kind: "error" } } };
  let promptText = "";
  const { pilot, idle } = harness(async (_actor, phase, prompt) => {
    if (phase === "implementation") { promptText = prompt; return "Bericht"; }
    return "BESTÄTIGT";
  }, prior, undefined, undefined, async () => "d".repeat(64));
  await pilot.act(prior, { action: "resume", revision: 1 });
  const result = await idle();
  assert.equal(result.pilot.status, "done");
  assert.match(promptText, /Früherer Kontext ausgelassen/);
  assert.match(promptText, /vorheriger Testbericht kann ausgelassen sein/);
});

test("plan-review findings with a trailing test marker route directly, while an inline mention does not run Docker", async () => {
  const phases = [];
  let dockerRuns = 0;
  const { pilot, idle } = harness(async (_actor, phase) => {
    phases.push(phase);
    if (phase === "plan") return phases.length === 1 ? "Plan A" : "Plan B";
    if (phase === "planReview" && phases.filter(item => item === "planReview").length === 1) {
      return "ÄNDERUNG\nPlanbefund soll zuerst korrigiert werden.\nTEST AUSFÜHREN: regression";
    }
    if (phase === "implementation") return "Der Bericht erwähnt TEST AUSFÜHREN: regression nur als Beispiel.";
    return "BESTÄTIGT";
  }, undefined, undefined, async () => { dockerRuns++; return { status: "passed" }; }, async () => "f".repeat(64));
  await pilot.act(taskFixture(), { action: "start" });
  const result = await idle();
  assert.equal(result.pilot.status, "done");
  assert.equal(dockerRuns, 0);
  assert.deepEqual(phases, ["plan", "planReview", "plan", "planReview", "implementation", "codeReview"]);
});

for (const withTestRequest of [false, true]) {
  test(`a code-review finding after an introduction routes intact${withTestRequest ? " with" : " without"} a trailing test request`, async () => {
    const checksum = "c".repeat(64);
    const phases = [];
    let implementationTurns = 0;
    let dockerRuns = 0;
    const finding = "Einleitung zur Prüfung.\n\n**ÄNDERUNG**\nVollständiger Befund: Der gespeicherte Filter verliert seinen Zustand. Korrektur: Zustand erhalten.";
    const answer = withTestRequest ? `${finding}\nTEST AUSFÜHREN: regression` : finding;
    const { pilot, idle } = harness(async (_actor, phase, prompt) => {
      phases.push(phase);
      if (phase === "plan") return "Plan";
      if (phase === "planReview") return "BESTÄTIGT";
      if (phase === "implementation") {
        implementationTurns++;
        if (implementationTurns === 2) assert.match(prompt, /Vollständiger Befund[\s\S]*Korrektur: Zustand erhalten/);
        return "Umsetzungsbericht";
      }
      return phases.filter(item => item === "codeReview").length === 1 ? answer : "BESTÄTIGT";
    }, undefined, undefined, async ({ name }) => {
      dockerRuns++;
      return { name, status: "passed", checksum, at: "2026-01-01T10:00:00Z" };
    }, async () => checksum);
    await pilot.act(taskFixture(), { action: "start" });
    const result = await idle();
    assert.equal(result.pilot.status, "done", JSON.stringify(result.pilot.failure));
    assert.equal(implementationTurns, 2);
    assert.equal(dockerRuns, 0);
    assert.deepEqual(phases, ["plan", "planReview", "implementation", "codeReview", "implementation", "codeReview"]);
    assert.ok(result.discussion.some(entry => entry.text.includes("Vollständiger Befund")));
  });
}

test("code review does not infer a verdict from inline or conflicting verdict words", async () => {
  for (const review of [
    "Der Satz erwähnt BESTÄTIGT, trifft aber kein Urteil.",
    "Einleitung\nBESTÄTIGT\nÄNDERUNG"
  ]) {
    const phases = [];
    const { pilot, idle } = harness(async (_actor, phase) => {
      phases.push(phase);
      if (phase === "plan") return "Plan";
      if (phase === "planReview") return "BESTÄTIGT";
      if (phase === "implementation") return "Umsetzungsbericht";
      return review;
    });
    await pilot.act(taskFixture(), { action: "start" });
    const result = await idle();
    assert.equal(result.pilot.status, "paused");
    assert.equal(result.pilot.failure?.kind, "review");
    assert.deepEqual(phases, ["plan", "planReview", "implementation", "codeReview"]);
  }
});

test("a matching test result is reused across roles and is not offered again", async () => {
  const tested = [];
  const seen = new Set();
  const { pilot, idle } = harness(async (actor, phase, prompt) => {
    if (!seen.has(actor)) {
      if (seen.size === 0) assert.match(prompt, /TEST AUSFÜHREN: regression/);
      else assert.doesNotMatch(prompt, /fordere einen verfügbaren Docker-Test[^\n]*TEST AUSFÜHREN: regression/);
      seen.add(actor);
      return "TEST AUSFÜHREN: regression";
    }
    assert.match(prompt, /Letzter gespeicherter Testlauf/);
    assert.match(prompt, /Gemessener Testnachweis/);
    assert.match(prompt, new RegExp(`sha256:${"e".repeat(64)} \\(12 Einträge\\)`));
    return phase === "plan" ? "Plan" : phase === "implementation" ? "Umsetzung" : "BESTÄTIGT";
  }, undefined, undefined, async ({ task, name }) => {
    tested.push([task.pilot.phase, name]);
    return { name, status: "passed", at: "2026-01-01T10:00:00Z", command: "npm test", source: "/test",
      checksum: "e".repeat(64), entries: 12, log: "/test/run.log", tail: "Gemessener Testnachweis" };
  }, async () => "e".repeat(64));
  await pilot.act(taskFixture(), { action: "start" });
  const finished = await idle();
  assert.equal(finished.pilot.status, "done", JSON.stringify({ failure: finished.pilot.failure, discussion: finished.discussion }));
  assert.deepEqual(tested.map(([phase]) => phase), ["plan"]);
  assert.deepEqual(finished.pilot.testResults.map(result => result.actor), ["ChatGPT", "Claude", "Claude Code", "Codex"]);
  assert.equal(finished.pilot.testResults[0].checksum, "e".repeat(64));
  assert.equal(finished.pilot.testResults.filter(result => !result.reused).length, 1);
  assert.equal(finished.pilot.testResults.filter(result => result.reused).length, 3);
  assert.match(finished.discussion.find(entry => entry.text.includes("Docker-Test"))?.text || "", /sha256:e{64} \(12 Einträge\)/);
});

test("a repeated test request automatically gets one report-only turn without rerunning Docker", async () => {
  let implementationTurns = 0;
  let dockerRuns = 0;
  const { pilot, idle } = harness(async (_, phase, prompt) => {
    if (phase === "plan") return "Plan";
    if (phase !== "implementation") return "BESTÄTIGT";
    if (++implementationTurns <= 2) return "TEST AUSFÜHREN: regression";
    assert.match(prompt, /Liefere jetzt den Abschlussbericht/);
    assert.match(prompt, /regression · passed/);
    assert.match(prompt, /TEST AUSFÜHREN: browser/);
    assert.doesNotMatch(prompt, /TEST AUSFÜHREN: regression/);
    return "Umsetzungsbericht";
  }, undefined, undefined, async () => {
    dockerRuns++;
    return { name: "regression", status: "passed", at: "2026-01-01T10:00:00Z" };
  });
  await pilot.act(taskFixture(), { action: "start" });
  const result = await idle();
  assert.equal(result.pilot.status, "done", JSON.stringify(result.pilot.failure));
  assert.equal(dockerRuns, 1);
  assert.equal(implementationTurns, 3);
});

test("an older test result without a checksum is shown as unrecorded", async () => {
  const task = { ...taskFixture(), pilot: { status: "paused", phase: "plan", step: 1, revision: 1, topic: "legacy result",
    plan: "", review: "", result: "", planRounds: 0, codeRounds: 0, evidence: [], failure: { kind: "error" },
    testResults: [{ actor: "Codex", name: "regression", status: "passed",
      at: "2025-01-01T10:00:00Z", source: "/test", command: "npm test", log: "/test/run.log" }] } };
  const { pilot, idle } = harness(async (_actor, phase, prompt) => {
    assert.match(prompt, /Quellstand: nicht erfasst/);
    return phase === "plan" ? "Plan" : "BESTÄTIGT";
  });
  await pilot.act(task, { action: "resume", revision: 1 });
  const result = await idle();
  assert.equal(result.pilot.status, "done");
});

test("a failed manual Docker test leaves a blocked review available without running a model", async () => {
  const task = { ...taskFixture(), pilot: { step: 1, revision: 1, phase: "codeReview", status: "paused", failure: { kind: "review" } } };
  const { pilot, idle } = harness(async () => assert.fail("review resumed on a failed test"), task, undefined,
    async () => ({ name: "regression", status: "failed", at: "2026-01-01T10:00:00Z" }));
  assert.equal(await pilot.act(task, { action: "test-review", revision: 1 }), null);
  assert.equal((await idle()).pilot.status, "paused");
});

test("both pairs rotate and each review receives exactly the work it reviews", async () => {
  const calls = [];
  const transfer = async (actor, phase, prompt) => {
    calls.push({ actor, phase, prompt });
    if (phase === "plan") return "Plan Anfang " + "x".repeat(12_000) + " Plan Ende";
    if (phase === "implementation") return "Implementierung Anfang " + "y".repeat(12_000) + " Implementierung Ende";
    return phase === "codeReview" ? "BESTÄTIGT\nERKENNTNIS: Test A bestätigt Randfall B." : "BESTÄTIGT";
  };
  const { pilot, idle } = harness(transfer);
  assert.equal(await pilot.act(taskFixture(), { action: "start" }), null);
  assert.match(await pilot.act(taskFixture(), { action: "start" }), /arbeitet bereits/);
  let task = await idle();
  assert.equal(task.pilot.status, "done");
  assert.match(calls[1].prompt, /Plan Anfang x{12000} Plan Ende/);
  assert.deepEqual(calls.map(call => call.actor), ["chatgpt", "claude", "claude-code", "codex"]);
  assert.match(calls[3].prompt, /Implementierung Anfang y{12000} Implementierung Ende/);
  assert.equal(await pilot.act(task, { action: "start", revision: task.pilot.revision, topic: "Zweiter Schritt" }), null);
  task = await idle();
  assert.deepEqual(calls.slice(4).map(call => call.actor), ["claude", "chatgpt", "codex", "claude-code"]);
  assert.match(calls[4].prompt, /Test A bestätigt Randfall B/);
  assert.equal(task.pilot.step, 2);
});

test("a complete implementation with a test reaches independent review in four calls and reuses the result on the next step", async () => {
  const checksum = "a".repeat(64);
  const roles = [];
  let runs = 0;
  const { pilot, idle } = harness(async (actor, phase, prompt) => {
    roles.push(actor);
    assert.match(prompt, /Direkt vom Agentendienst gemessen/);
    if (phase === "plan") return "Plan";
    if (phase === "implementation") {
      if (actor === "codex") assert.match(prompt, /regression \(passed, .*Protokoll \/test\/result.log/);
      return "UMSETZUNG FERTIG\nVollständiger Bericht\nTEST AUSFÜHREN: regression";
    }
    if (phase === "codeReview") {
      assert.match(prompt, /Vollständiger Bericht/);
      assert.match(prompt, /Testnachweis des Dienstes: regression bestanden/);
      if (actor === "codex") return "BESTÄTIGT\nNÄCHSTER SCHRITT: Verwandte Änderung prüfen";
    }
    return "BESTÄTIGT";
  }, undefined, undefined, async ({ name, environment }) => {
    runs++;
    return { name, status: "passed", checksum, environment: environment.key, log: "/test/result.log", at: new Date().toISOString() };
  }, async () => checksum, {
    testEnvironment: async () => ({ key: "image-version" }),
    serviceStatus: { startedAt: "2026-01-01T10:00:00Z", pid: 7, runtimeRevision: "test-runtime" }
  });
  await pilot.act(taskFixture(), { action: "start" });
  const task = await idle();
  assert.equal(task.pilot.status, "done");
  assert.deepEqual(roles, ["chatgpt", "claude", "claude-code", "codex", "claude", "chatgpt", "codex", "claude-code"]);
  assert.equal(runs, 1);
  assert.deepEqual(task.pilotMetrics.map(m => [m.modelCalls, m.dockerRuns]), [[4, 1], [4, 0]]);
});

for (const threshold of [12, 25, 50]) {
  test(`development passes ${threshold} calls while corrections make progress`, async () => {
    let changes = 0;
    const { pilot, idle } = harness(async (actor, phase) => {
      if (phase === "plan") return "Plan";
      if (phase === "planReview") return "BESTÄTIGT";
      if (phase === "implementation") {
        assert.equal(actor, "claude-code");
        return "Korrektur " + ++changes;
      }
      assert.equal(actor, "codex");
      return changes <= threshold / 2 ? "ÄNDERUNG\nBefund " + changes : "BESTÄTIGT";
    }, undefined, undefined, undefined, async () => String(changes).padStart(64, "0"));
    await pilot.act(taskFixture(), { action: "start" });
    const result = await idle();
    assert.equal(result.pilot.status, "done");
    assert.ok(result.pilot.metrics.modelCalls > threshold);
    assert.equal(result.pilotMetrics[0].modelCalls, changes * 2 + 2);
  });
}

test("restart resumes a legacy budget at the same review with full evidence and no replan", async () => {
  const prior = { ...taskFixture(), discussion: [{ role: "Du", text: "Testmessung mit 121 Referenzen" }],
    pilot: { status: "paused", phase: "codeReview", step: 1, revision: 21, failure: { kind: "budget" },
      roles: { implementation: "claude-code", codeReview: "codex" }, planMessageCount: 0,
      topic: "Alt", plan: "Genehmigter Plan", userApprovedPlan: "Freigabe", result: "Bestehende Änderung",
      review: "Offener Befund", testResults: [{ name: "test", status: "passed", log: "alt.log" }],
      metrics: { modelCalls: 12, modelMs: 42, dockerRuns: 1 }, evidence: [], codeRounds: 2 } };
  const phases = [];
  const { pilot, idle } = harness(async (actor, phase, prompt) => {
    phases.push([actor, phase]);
    assert.match(prompt, /Testmessung mit 121 Referenzen/);
    assert.match(prompt, /Genehmigter Plan/);
    if (phases.length === 1) {
      assert.match(prompt, /Bestehende Änderung/);
      return "ÄNDERUNG\nTechnischer Befund";
    }
    return phase === "implementation" ? "Korrigiert" : "BESTÄTIGT";
  });
  const task = structuredClone(prior);
  assert.match(await pilot.act(task, { action: "resume", revision: 20 }), /geändert/);
  const input = { action: "resume", revision: 21 };
  const results = await Promise.all([pilot.act(task, input), pilot.act(task, input)]);
  assert.equal(results.filter(x => x === null).length, 1);
  const result = await idle();
  assert.deepEqual(phases, [["codex", "codeReview"], ["claude-code", "implementation"], ["codex", "codeReview"]]);
  for (const key of ["plan", "roles", "userApprovedPlan", "testResults"]) assert.deepEqual(result.pilot[key], prior.pilot[key]);
  assert.equal(result.pilot.metrics.modelCalls, 15);
  assert.deepEqual(result.discussion[0], prior.discussion[0]);
  assert.equal(result.pilot.status, "done");
});

test("a late clarification reaches the reviewer before completion", async () => {
  const task = taskFixture();
  let reviews = 0;
  const { pilot, idle } = harness(async (_, phase, prompt) => {
    if (phase === "codeReview") {
      if (++reviews === 1) task.discussion.push({ role: "Du", text: "Späte Messung" });
      else assert.match(prompt, /Späte Messung/);
    }
    return "BESTÄTIGT";
  });
  await pilot.act(task, { action: "start" });
  const result = await idle();
  assert.equal(reviews, 2);
  assert.equal(result.pilot.receivedClarifications, 1);
  assert.equal(result.pilot.status, "done");
});

test("a result from a different Docker image is not used as evidence", async () => {
  const checksum = "a".repeat(64);
  const task = { ...taskFixture(), pilot: { status: "done", step: 1, revision: 1,
    testResults: [{ name: "regression", status: "passed", checksum, environment: "old-image" }] } };
  let runs = 0;
  const { pilot, idle } = harness(async (_, phase, prompt) => {
    if (phase === "plan") {
      assert.match(prompt, /Testnachweise für diesen Quellstand und diese Testumgebung: keine/);
      return "Plan";
    }
    if (phase === "implementation") return "UMSETZUNG FERTIG\nBericht\nTEST AUSFÜHREN: regression";
    return "BESTÄTIGT";
  }, task, undefined, async ({ name, environment }) => {
    runs++;
    return { name, status: "passed", checksum, environment: environment.key, at: new Date().toISOString() };
  }, async () => checksum, { testEnvironment: async () => ({ key: "new-image" }) });
  await pilot.act(task, { action: "start", revision: 1, topic: "Zweiter Schritt" });
  assert.equal((await idle()).pilot.status, "done");
  assert.equal(runs, 1);
});

test("plan objections and code findings return to the same author", async () => {
  const answers = ["Entwurf", "ÄNDERUNG\nPlanbefund", "Plan überarbeitet", "BESTÄTIGT",
    "Erster Bericht", "NEUPLANUNG\nPlan steht im Widerspruch", "Plan erneut überarbeitet", "BESTÄTIGT",
    "Zweiter Bericht", "ÄNDERUNG\nBelegter Codefehler", "Fehler behoben", "BESTÄTIGT"];
  const calls = [];
  const { pilot, idle } = harness(async (actor, phase, prompt) => {
    calls.push({ actor, phase, prompt });
    return answers.shift();
  });
  await pilot.act(taskFixture(), { action: "start" });
  const task = await idle();
  assert.match(calls[2].prompt, /Planbefund/);
  assert.match(calls[6].prompt, /Plan steht im Widerspruch/);
  assert.equal(calls[6].actor, "chatgpt");
  assert.equal(task.pilot.status, "done");
  assert.equal(calls[10].actor, "claude-code");
  assert.match(calls[10].prompt, /Belegter Codefehler/);
  assert.equal(calls[11].actor, "codex");
});

test("an automatic follow-up requires independent confirmation and retains the complete user context", async () => {
  const task = taskFixture();
  const clarifications = Array.from({ length: 5 }, (_, i) => `Klarstellung Nummer ${i + 1}`);
  task.discussion = clarifications.map(text => ({ role: "Du", text }));
  const calls = [];
  const { pilot, idle } = harness(async (actor, phase, prompt) => {
    calls.push({ actor, phase, prompt });
    if (phase === "plan") return "Reversibler Plan mit Prüfkriterien.";
    if (phase === "planReview") return "BESTÄTIGT";
    if (phase === "implementation") return "Getestete Änderung";
    return actor === "codex" ? "BESTÄTIGT\nNÄCHSTER SCHRITT: Belegten Randfall ergänzen" : "BESTÄTIGT";
  });
  await pilot.act(task, { action: "start" });
  const result = await idle();
  assert.equal(result.pilot.step, 2);
  assert.equal(result.pilot.status, "done");
  assert.deepEqual(calls.map(call => call.actor), ["chatgpt", "claude", "claude-code", "codex", "claude", "chatgpt", "codex", "claude-code"]);
  assert.match(calls[4].prompt, /Der Agent ist für technische Entscheidungen/);
  for (const { prompt } of calls) for (const clarification of clarifications) assert.ok(prompt.includes(clarification));
});

test("an unconfirmed automatic follow-up stops and plan objections stop after ten rounds", async () => {
  const task = taskFixture();
  task.pilot = { step:1, revision:1, phase:"codeReview", status:"paused", approvedScope:"Erster Auftrag", plan:"Erster Plan", result:"Erledigt", evidence:[], codeRounds:0 };
  let reviews = 0;
  const { pilot, idle } = harness(async (_, phase) => {
    if (phase === "codeReview") return "BESTÄTIGT\nNÄCHSTER SCHRITT: Randfall prüfen";
    if (phase === "plan") return "FOLGESCHRITT SICHER\nPlan Vorschlag";
    assert.equal(phase, "planReview");
    reviews++;
    return "ÄNDERUNG\nOffener Einwand";
  });
  await pilot.act(task, { action:"resume", revision:1 });
  const result = await idle();
  assert.equal(reviews, 10);
  assert.equal(result.pilot.planRounds, maxPlanRounds);
  assert.equal(result.pilot.status, "paused");
  assert.equal(result.pilot.failure.kind, "review");
});

test("a clarification during plan review sends the plan back to its author", async () => {
  const task = taskFixture();
  const phases = [];
  const { pilot, idle } = harness(async (_, phase, prompt) => {
    phases.push(phase);
    if (phases.length === 2) task.discussion.push({ role: "Du", text: "Neues Prüfkriterium aus dem Chat" });
    if (phases.length >= 3) assert.match(prompt, /Neues Prüfkriterium aus dem Chat/);
    return phase === "plan" ? "Plan" : "BESTÄTIGT";
  });
  await pilot.act(task, { action: "start" });
  const result = await idle();
  assert.deepEqual(phases, ["plan", "planReview", "plan", "planReview", "implementation", "codeReview"]);
  assert.equal(result.pilot.status, "done");
  assert.equal(result.pilot.planMessageCount, 1);
});

test("a change outside the assignment waits for the owner's decision", async () => {
  const calls = [];
  const { pilot, idle } = harness(async (_, phase, prompt) => {
    calls.push(phase);
    if (phase === "plan") return "Plan";
    if (phase === "planReview" && calls.length === 2) {
      return "ENTSCHEIDUNG\nDarf sich der Umfang auf ein weiteres Projekt ausweiten?";
    }
    assert.match(prompt, /Bleib beim vereinbarten Projekt/);
    return phase === "implementation" ? "Arbeit erledigt" : "BESTÄTIGT";
  });
  await pilot.act(taskFixture(), { action: "start" });
  const decision = await idle();
  assert.equal(decision.pilot.status, "decision");
  assert.deepEqual(calls, ["plan", "planReview"]);
  assert.match(await pilot.act(decision, { action: "approve", revision: decision.pilot.revision }), /nicht verfügbar/);
  await pilot.act(decision, { action: "revise", topic: "Bleib beim vereinbarten Projekt", revision: decision.pilot.revision });
  assert.equal((await idle()).pilot.status, "done");
  assert.deepEqual(calls, ["plan", "planReview", "plan", "planReview", "implementation", "codeReview"]);
});

test("a plan awaiting approval under the old rules is checked again before implementation", async () => {
  const task = { ...taskFixture(), pilot: { status: "approval", phase: "planReview", step: 1, revision: 1,
    plan: "Bisheriger Plan", planRounds: 1, codeRounds: 0, evidence: [] } };
  const phases = [];
  const { pilot, idle } = harness(async (_, phase) => {
    phases.push(phase);
    return phase === "implementation" ? "Umsetzungsbericht" : "BESTÄTIGT";
  });
  await pilot.act(task, { action: "recheck-approval", revision: 1 });
  assert.equal((await idle()).pilot.status, "done");
  assert.deepEqual(phases, ["planReview", "implementation", "codeReview"]);
});

test("planner and reviewer notes are written only after consensus and retry without a model call", async () => {
  const projectPath = await mkdtemp(path.join(tmpdir(), "acc-pilot-notes-"));
  const answers = [
    "Entwurf\nVERMERK:\nVerworfener Entwurf",
    "ÄNDERUNG\nVERMERK:\nUnbestätigter Einwand",
    "Neuer Entwurf\nVERMERK:\nBestätigter Hinweis der Planung",
    "BESTÄTIGT\nVERMERK:\nErgänzung der Planprüfung",
    "Umsetzungsbericht",
    "BESTÄTIGT"
  ];
  let calls = 0;
  const saves = [];
  try {
    const { pilot, idle } = harness(async () => answers[calls++], undefined, async (folder, note) => {
      saves.push({ folder, note, calls });
      if (saves.length === 1) throw new Error("temporärer Schreibfehler");
      return writePilotNote(folder, note);
    });
    await pilot.act({ ...taskFixture(), projectPath }, { action: "start" });
    let task = await idle();
    assert.equal(task.pilot.status, "paused");
    assert.equal(task.pilot.failure.kind, "notes");
    assert.deepEqual(await readdir(projectPath), []);
    assert.deepEqual(saves.map(save => save.calls), [4]);
    await pilot.act(task, { action: "resume", revision: task.pilot.revision });
    task = await idle();
    assert.equal(task.pilot.status, "done");
    assert.equal(calls, 6);
    assert.deepEqual(saves.map(save => save.calls), [4, 4]);
    assert.deepEqual(saves[0].note, saves[1].note);
    const file = path.join(projectPath, task.pilot.noteFile);
    const text = await readFile(file, "utf8");
    assert.ok(text.includes(task.pilot.plan));
    assert.match(text, /## ChatGPT\n\nBestätigter Hinweis der Planung/);
    assert.match(text, /## Claude\n\nErgänzung der Planprüfung/);
    assert.doesNotMatch(text, /Verworfener Entwurf|Unbestätigter Einwand/);
    assert.equal(await writePilotNote(projectPath, saves[0].note), task.pilot.noteFile);
    await assert.rejects(() => writePilotNote(projectPath, { ...saves[0].note, content: "Fremder Inhalt" }));
    assert.equal(await readFile(file, "utf8"), text);
  } finally {
    await rm(projectPath, { recursive: true, force: true });
  }
});

test("a confirmed plan is saved in full without a separate note", async () => {
  const projectPath = await mkdtemp(path.join(tmpdir(), "acc-pilot-plan-"));
  const plan = "Vollständiger Plan\n\nLetztes Prüfkriterium";
  try {
    const { pilot, idle } = harness(async (_actor, phase) => phase === "plan" ? plan : "BESTÄTIGT", undefined, writePilotNote);
    await pilot.act({ ...taskFixture(), projectPath }, { action: "start" });
    const task = await idle();
    assert.equal(task.pilot.status, "done");
    const text = await readFile(path.join(projectPath, task.pilot.noteFile), "utf8");
    assert.ok(text.endsWith(plan + "\n"));
  } finally {
    await rm(projectPath, { recursive: true, force: true });
  }
});

test("a quota pause survives restart and only resumes the open review once automatically", async () => {
  const after = new Date(Date.now() - 2000).toISOString();
  const backoff = Object.assign(new Error(), { failure: { kind: "limit", message: "Nutzungslimit erreicht.", retryAt: after } });
  const task = taskFixture();
  task.pilot = { step: 1, revision: 1, phase: "implementation", status: "paused", plan: "Freigegebener Plan", evidence: [], autoRetry: true, automaticAttempts: 0 };
  const first = harness(async (actor, phase) => {
    if (phase === "implementation") { assert.equal(actor, "codex"); return "Vollständiger Codex-Bericht"; }
    assert.equal(actor, "claude-code");
    throw backoff;
  });
  await first.pilot.act(task, { action: "resume", revision: 1 });
  const paused = await first.idle();
  assert.equal(paused.pilot.phase, "codeReview");
  assert.equal(paused.pilot.failure.kind, "limit");
  assert.equal(paused.pilot.result, "Vollständiger Codex-Bericht");
  const second = harness(async (actor, phase, prompt) => {
    assert.equal(actor, "claude-code");
    assert.equal(phase, "codeReview");
    assert.match(prompt, /Vollständiger Codex-Bericht/);
    throw backoff;
  }, paused);
  assert.equal(await second.pilot.act(paused, { action: "auto", revision: paused.pilot.revision }), null);
  const retried = await second.idle();
  assert.equal(retried.pilot.automaticAttempts, 1);
  assert.match(await second.pilot.act(retried, { action: "auto", revision: retried.pilot.revision }), /nicht verfügbar/);
});

test("quota timestamp, quota without timestamp and authentication failures are distinct", () => {
  const limit = pilotFailure("You've hit your 5-hour limit · resets 6:40pm (Europe/Berlin)");
  assert.equal(limit.kind, "limit");
  assert.equal(new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Berlin", timeStyle: "short" }).format(new Date(limit.retryAt)), "18:40");
  assert.deepEqual(pilotFailure("429 rate_limit_error"), { kind: "limit", message: "Nutzungslimit erreicht.", retryAt: null });
  assert.equal(pilotFailure("401 authentication_error").kind, "auth");
  assert.equal(pilotFailure("Failed to authenticate: OAuth session expired and could not be refreshed").kind, "auth");
  assert.equal(pilotFailure("HTTP 403").kind, "auth");
});

test("all four roles use subscription logins and exclude API credentials", async () => {
  const temp = await mkdtemp(path.join(tmpdir(), "acc-pilot-cli-"));
  try {
    const cli = path.join(temp, "mock-cli.cjs");
    await writeFile(cli, `#!${process.execPath}
const assert = require("node:assert/strict");
const args = process.argv.slice(2);
if (process.platform === "win32" && !args.includes("status")) {
  if (args.at(-1) === "-") args.pop();
  args.push(require("node:fs").readFileSync(0,"utf8"));
}
assert.equal(process.env.OPENAI_API_KEY, undefined);
assert.equal(process.env.ANTHROPIC_API_KEY, undefined);
if (args[1] === "status") {
  if (args[0] === "login") console.log(process.env.ACC_TEST_NO_SUB ? "Logged in using an API key" : "Logged in using ChatGPT");
  else console.log(JSON.stringify({ loggedIn: true, authMethod: "claude.ai", apiProvider: "firstParty", subscriptionType: "pro" }));
} else if (process.env.ACC_TEST_CLAUDE_LIMIT) {
  console.log(JSON.stringify({ type: "rate_limit_event",
    rate_limit_info: { status: "rejected", rateLimitType: "five_hour", resetsAt: 1893456000 } }));
  process.exitCode = 1;
} else if (process.env.ACC_TEST_REPORT_WARNING || process.env.ACC_TEST_TURN_FAILED) {
  const text = "Die lokale Testanfrage meldet HTTP 403. Der Plan ist vollständig.";
  console.error("Warnung bei einer lokalen Testanfrage");
  console.log(JSON.stringify({ type: "item.completed", item: { type: "agent_message", text } }));
  console.log(JSON.stringify(process.env.ACC_TEST_TURN_FAILED
    ? { type: "turn.failed", error: { message: "401 authentication_error" } }
    : { type: "turn.completed" }));
} else {
  console.log(JSON.stringify({ type: "result", result: JSON.stringify(args) }));
}
`, { mode: 0o755 });
    const details = { bin: cli, model: "test-model", effort: "medium", cwd: temp };
    const coding = Object.fromEntries(["chatgpt", "claude", "codex", "claude-code"].map(actor => [actor, details]));
    const options = { env: { ...process.env, OPENAI_API_KEY: "test", ANTHROPIC_API_KEY: "test" }, coding,
      onChild: () => {}, signal: new AbortController().signal };
    const call = async (actor, phase) => JSON.parse(await pilotTransport(actor, phase, "Vollständiger Auftrag", options));
    for (const [actor, phase] of [["chatgpt", "plan"], ["codex", "codeReview"]]) {
      const args = await call(actor, phase);
      assert.ok(args.includes("read-only"));
      assert.ok(args.includes("--ignore-user-config"));
      assert.equal(args.at(-1), "Vollständiger Auftrag");
    }
    const plan = await call("claude", "planReview");
    assert.equal(plan[plan.indexOf("--tools") + 1], "Read,Glob,Grep");
    assert.ok(plan.includes("plan"));
    const implementation = await call("claude-code", "implementation");
    assert.ok(implementation.includes("acceptEdits"));
    assert.ok(implementation.includes("--restricted"));
    assert.ok((await call("codex", "implementation")).includes("workspace-write"));
    await assert.rejects(() => pilotTransport("chatgpt", "plan", "Auftrag", {
      ...options, env: { ...options.env, ACC_TEST_NO_SUB: "1" }
    }), error => error.failure?.kind === "auth");
    const report = await pilotTransport("chatgpt", "plan", "Auftrag", {
      ...options, env: { ...options.env, ACC_TEST_REPORT_WARNING: "1" }
    });
    assert.match(report, /lokale Testanfrage meldet HTTP 403/);
    await assert.rejects(() => pilotTransport("chatgpt", "plan", "Auftrag", {
      ...options, env: { ...options.env, ACC_TEST_TURN_FAILED: "1" }
    }), error => error.failure?.kind === "auth" && /Modellaufruf wurde abgewiesen/.test(error.message));
    const readings = [];
    await assert.rejects(() => pilotTransport("claude", "planReview", "Plan", {
      ...options, env: { ...options.env, ACC_TEST_CLAUDE_LIMIT: "1" },
      onUsage: (model, reading) => readings.push({ model, reading })
    }), error => error.failure?.kind === "limit" && error.failure.retryAt === "2030-01-01T00:00:00.000Z");
    assert.equal(readings.length, 1);
    assert.equal(readings[0].model, "test-model");
    assert.equal(readings[0].reading.rateLimitType, "five_hour");
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});

test("the stored subscription token reaches both Claude roles and stays out of Codex and reports", async () => {
  const temp = await mkdtemp(path.join(tmpdir(), "acc-claude-abo-"));
  const token = "sk-ant-oat01-TEST-ONLY-KEYCHAIN-VALUE-NOT-A-CREDENTIAL";
  try {
    const cli = path.join(temp, "mock-cli.cjs");
    await writeFile(cli, `#!${process.execPath}
const assert = require("node:assert/strict");
const args = process.argv.slice(2);
const expected = ${JSON.stringify(token)};
assert.equal(process.env.ANTHROPIC_API_KEY, undefined);
assert.equal(process.env.ANTHROPIC_PROFILE, undefined);
if (args[0] === "login") {
  assert.equal(process.env.CLAUDE_CODE_OAUTH_TOKEN, undefined);
  console.log("Logged in using ChatGPT");
} else if (args[0] === "auth") {
  assert.equal(process.env.CLAUDE_CODE_OAUTH_TOKEN, expected);
  console.log(JSON.stringify({ loggedIn: true, authMethod: "oauth_token", apiProvider: "firstParty" }));
} else if (args[0] === "-p") {
  assert.equal(process.env.CLAUDE_CODE_OAUTH_TOKEN, expected);
  assert.ok(!args.includes(expected));
  console.log(JSON.stringify({ type: "result", result: "OK" }));
} else {
  assert.equal(process.env.CLAUDE_CODE_OAUTH_TOKEN, undefined);
  console.log(JSON.stringify({ type: "result", result: "OK" }));
}
`, { mode: 0o755 });
    const details = { bin: cli, model: "test-model", effort: "medium", cwd: temp };
    let reads = 0;
    const claude = { ...details, readAboToken: async () => { reads++; return token; } };
    const coding = { codex: details, chatgpt: details, claude, "claude-code": claude };
    const status = await pilotConnectionStatus(coding);
    assert.equal(status.claude.status, "Abo-Token aus Schlüsselbund geladen");
    assert.equal(status["claude-code"].status, status.claude.status);
    assert.equal(reads, 1);
    const options = { coding, signal: new AbortController().signal, onChild: () => {},
      env: { ...process.env, ANTHROPIC_API_KEY: "test", ANTHROPIC_PROFILE: "test", CLAUDE_CODE_OAUTH_TOKEN: "inherited-test" } };
    for (const [actor, phase] of [["claude", "planReview"], ["claude-code", "implementation"], ["codex", "codeReview"]]) {
      assert.equal(await pilotTransport(actor, phase, "Auftrag", options), "OK");
    }
    assert.equal(reads, 3);
    assert.doesNotMatch(JSON.stringify(status), /sk-ant-oat/);
  } finally { await rm(temp, { recursive: true, force: true }); }
});

test("manual stop cancels the current call and does not start another role", async () => {
  const task = taskFixture();
  let started;
  const ready = new Promise(resolve => { started = resolve; });
  const { pilot, idle } = harness(async (_, phase, prompt, { signal }) => {
    started();
    return new Promise((resolve, reject) => signal.addEventListener("abort", () => reject(signal.reason)));
  });
  await pilot.act(task, { action: "start" });
  await ready;
  await pilot.act(task, { action: "stop" });
  const result = await idle();
  assert.equal(result.pilot.failure.kind, "stopped");
  assert.equal(result.pilot.metrics.modelCalls, 1);
  assert.equal(result.pilot.status, "paused");
});

test("permissions and provider limits are distinct", () => {
  assert.equal(pilotFailure("EACCES: permission denied").kind, "permission");
  assert.equal(pilotFailure("429 rate limit").kind, "limit");
});

test("advice requires one complete final finding and an eligible approved step", () => {
  const block = "UMSETZUNG ANFORDERN\nBEFUND: Seiten fehlen\nKORREKTUR: Laden\nPRÜFUNG: Anzahl";
  assert.equal(adviceFinding(block), block.slice(block.indexOf("\n")+1));
  for (const invalid of ["Bitte an den Autor geben", block+"\nZusatz", block+"\n"+block,
    "BLOCKIERT\n"+block, "ENTSCHEIDUNG\n"+block, block.replace("Anzahl",""), "```\n"+block]) {
    assert.equal(adviceFinding(invalid), null);
  }
  const state = { plan: "Plan", phase: "codeReview", status: "paused" };
  for (const kind of ["limit", "context", "stop", "permission"]) {
    assert.equal(canHandOff({ pilot: { ...state, failure: {kind} } }), false);
  }
  assert.equal(canHandOff({ pilot: { ...state, status: "decision" } }), false);
  assert.equal(canHandOff({ pilot: { ...state, status: "done", plan: "" } }), false);
});

test("advice returns to the same author and reviewer with the finding exactly once", async () => {
  const calls = [];
  const { pilot, idle } = harness(async (actor, phase, prompt) => {
    calls.push([actor, phase]);
    assert.match(prompt, /KORREKTUR: Seiten laden/);
    return phase === "implementation" ? "Korrigiert" : "BESTÄTIGT";
  });
  const task = { ...taskFixture(), pilot: {
    status: "done", phase: "codeReview", step: 1, revision: 3, plan: "Plan", topic: "Suche",
    result: "Vorher", evidence: [], codeRounds: 1, planRounds: 1,
    roles: { plan: "chatgpt", planReview: "claude", implementation: "claude-code", codeReview: "codex" },
    metrics: { modelCalls: 4, dockerRuns: 0, modelMs: 42 }
  } };
  const finding = "BEFUND: Lücke\nKORREKTUR: Seiten laden\nPRÜFUNG: alle Treffer";
  assert.ok(await pilot.handOff(task, finding, 2));
  assert.equal(await pilot.handOff(task, finding, 3), null);
  assert.ok(await pilot.handOff(task, finding, 3));
  const result = await idle();
  assert.deepEqual(calls, [["claude-code","implementation"], ["codex","codeReview"]]);
  assert.equal(result.pilot.status, "done");
  assert.equal(result.pilot.adviceHandoff, undefined);
});

test("a reviewer limit hands open work to the author once and preserves the review", async () => {
  const calls = [];
  const { pilot, idle } = harness(async (actor, phase, prompt) => {
    calls.push(actor);
    if (phase === "codeReview") throw Object.assign(new Error(), { failure: {kind:"limit",retryAt:null} });
    assert.match(prompt, /Bisheriger Bericht: Teilbericht/);
    return "Ergänzt";
  });
  const task = {...taskFixture(), pilot:{ step:1, phase:"codeReview", status:"paused", revision:5,
    plan:"Plan", result:"Teilbericht", evidence:[], roles:{ implementation:"claude-code",codeReview:"codex" } }};
  await pilot.act(task,{action:"resume",revision:5});
  const done = await idle();
  assert.deepEqual(calls,["codex","claude-code"]);
  assert.equal(done.pilot.failure.actor,"codex");
  assert.equal(done.pilot.phase,"codeReview");
  assert.equal(done.pilot.result,"Ergänzt");
  await pilot.act(done,{action:"resume",revision:done.pilot.revision});
  await idle();
  assert.deepEqual(calls,["codex","claude-code","codex"]);
});

test("explicit takeover of an already paused review passes the new work to the author", async () => {
  const { pilot, idle } = harness(async (actor, phase, prompt) => {
    assert.equal(actor,"claude-code");
    assert.equal(phase,"implementation");
    assert.match(prompt,/Testfälle/);
    return "Bericht";
  });
  const task = {...taskFixture(), pilot:{ step:1, phase:"codeReview", status:"paused", revision:27,
    plan:"Plan", result:"Teilbericht", evidence:[], failure:{kind:"limit",actor:"codex",retryAt:null},
    roles:{ implementation:"claude-code",codeReview:"codex" } }};
  assert.equal(await pilot.act(task,{action:"takeover",revision:27,topic:"Testfälle"}),null);
  const done = await idle();
  assert.equal(done.pilot.result,"Bericht");
  assert.equal(done.pilot.failure.actor,"codex");
});

test("an unused coding slot can switch authors only with a verified unchanged tree", async () => {
  for (const changed of [true,false]) {
    const calls = [];
    let checksum = "before";
    const {pilot,idle} = harness(async actor => {
      calls.push(actor);
      if (actor === "codex") {
        if (changed) checksum = "after";
        throw Object.assign(new Error(),{failure:{kind:"limit",retryAt:null}});
      }
      return "Umsetzung";
    }, undefined, undefined, undefined, async () => checksum);
    const task = {...taskFixture(), pilot:{ step:1, phase:"implementation", status:"paused", revision:5,
      plan:"Plan", evidence:[], roles:{ implementation:"codex",codeReview:"claude-code" } }};
    await pilot.act(task,{action:"resume",revision:5});
    const result = await idle();
    assert.deepEqual(calls,changed ? ["codex"] : ["codex","claude-code"]);
    assert.equal(result.pilot.phase,changed ? "implementation" : "codeReview");
    assert.equal(result.pilot.failure.actor,"codex");
  }
});

test("return to review without reset time requires fresh available quota", async () => {
  for (const mode of ["fresh","old","empty","offline"]) {
    const calls = [];
    const {pilot,idle} = harness(async (actor,phase) => {
      calls.push(actor);
      return phase === "codeReview" ? "BESTÄTIGT" : "Ergänzt";
    },undefined,undefined,undefined,undefined,{ readUsage: async () => {
      if (mode === "offline") throw Error("offline");
      return {codex:[{remaining:65,observedAt:Date.now()},
        {remaining:mode === "empty"?0:45,observedAt:mode === "old"?1:Date.now()}]};
    }});
    const task = {...taskFixture(), pilot:{step:1,phase:"codeReview",status:"paused",revision:1,plan:"Plan",
      result:"Bericht",evidence:[],codeRounds:1,failure:{kind:"limit",actor:"codex",retryAt:null},
      roles:{implementation:"claude-code",codeReview:"codex"}}};
    await pilot.act(task,{action:"takeover",revision:1,topic:"Tests"});
    const result = await idle();
    assert.deepEqual(calls,mode === "fresh"?["claude-code","codex"]:["claude-code"]);
    assert.equal(result.pilot.status,mode === "fresh"?"done":"paused");
  }
});


test("XState preserves status transitions and rejects invalid completion", () => {
  const state = {status:"running"};
  transitionStatus(state,"paused");
  transitionStatus(state,"decision");
  transitionStatus(state,"running");
  transitionStatus(state,"done");
  assert.throws(()=>transitionStatus(state,"approval"), /Unzulässiger/);
  assert.equal(state.status,"done");
  transitionStatus(state,"running");
  transitionStatus(state,"approval");
  transitionStatus(state,"paused");
  transitionStatus(state,"approval");
  assert.equal(state.status,"approval");
});
