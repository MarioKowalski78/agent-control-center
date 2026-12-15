// Browser regression against the real HTTP server with private fixtures and a local CLI double.
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const { mkdir, mkdtemp, writeFile, readFile, rm } = require("node:fs/promises");
const { tmpdir } = require("node:os");
const path = require("node:path");
const { chromium } = require("playwright");

(async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "acc-chat-"));
  const bin = path.join(dir, "model");
  const url = "http://127.0.0.1:14319";
  let server, browser, page;
  const start = async () => {
    server = spawn(process.execPath, ["server.mjs"], { stdio: "inherit",
      env: { ...process.env, PORT: "14319", ACC_DATA_DIR: dir, CODEX_BIN: bin, CLAUDE_BIN: bin } });
    for (let i = 0; i < 80; i++) {
      if (await fetch(url + "/api/health").then(r => r.ok, () => false)) return;
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    assert.fail("test server unavailable");
  };
  const stop = async () => {
    if (!server || server.exitCode !== null || server.signalCode) return;
    const exited = new Promise(resolve => server.once("exit", resolve));
    server.kill();
    await exited;
  };
  const list = async () => (await fetch(url + "/api/tasks")).json();
  const task = kind => ({
    id: kind, title: kind, status: "neu", description: "Test", projectPath: dir,
    createdAt: new Date().toISOString(), logs: [], discussion: [{ at: new Date().toISOString(), role: "Du", text: "Testmessung" }],
    pilot: { status: "paused", failure: { kind, message: "Unterbrochen" }, step: 1, revision: 21,
      models: { chatgpt: "gpt-6-luna", codex: "gpt-6-luna" }, phase: "codeReview", topic: "Prüfen", plan: "Plan", result: "Umsetzung", evidence: [],
      planRounds: 1, codeRounds: 1, metrics: { modelCalls: 12, dockerRuns: 0, modelMs: 42 },
      roles: { plan: "chatgpt", planReview: "codex", implementation: "claude-code", codeReview: "codex" } }
  });
  try {
    await writeFile(bin, `#!${process.execPath}
const fs = require("node:fs");
const prompt = process.argv.at(-1);
if (process.argv[2] === "login") console.log("Logged in using ChatGPT");
else if (process.argv[2] === "auth") console.log(JSON.stringify({loggedIn:true,authMethod:"claude.ai",apiProvider:"firstParty",subscriptionType:"pro"}));
else if (prompt.includes("Du arbeitest als")) {
  fs.appendFileSync(process.env.ACC_DATA_DIR + "/calls", JSON.stringify(prompt) + "\\n");
  setTimeout(() => console.log(JSON.stringify({ type: "result", result:
    prompt.includes("Kleines Paket") ? "ENTSCHEIDUNG" : "BESTÄTIGT" })), 1600);
} else if (prompt.includes("nur beratend tätig")) {
  console.log(JSON.stringify({ type: "result", result: prompt.includes("Korrekturfall") ?
    "UMSETZUNG ANFORDERN\\nBEFUND: Seiten fehlen\\nKORREKTUR: Seiten laden\\nPRÜFUNG: alle Treffer" : "Antwort der Beratung" }));
} else process.exit(1);
`, { mode: 0o755 });
    await writeFile(path.join(dir, "tasks.json"), JSON.stringify([task("budget"), task("context")]));
    const dirCatalog = path.join(dir, ".claude/cache/model-catalog");
    await mkdir(dirCatalog, { recursive: true });
    await writeFile(path.join(dirCatalog, "test-cc.json"), JSON.stringify({ catalog: { config: { models: [
      { id: "claude-opus-5-5", section: "main" }, { id: "claude-fable-5-2", section: "main", billing: "usage_credits" }
    ] } } }));
    await start();
    browser = await chromium.launch();
    page = await browser.newPage({ viewport: { width: 1366, height: 768 } });
    page.setDefaultTimeout(12000);
    const errors = [];
    page.on("pageerror", e => { errors.push(e.message); console.error(e.message); });
    await page.goto(url);
    const field = page.locator(".advisor-form textarea");
    const notice = page.locator(".advisor-form output");
    const button = name => page.getByRole("button", { name, exact: true });
    const resume = button("Offenen Schritt fortsetzen");
    const narrow = button("Schritt verkleinern und neu planen");
    await resume.waitFor();
    assert.equal(await narrow.count(), 0);
    for (const [actor, name] of [["chatgpt", "GPT-6.2 Astra"], ["codex", "GPT-6.2 Sol"]]) {
      const planet = page.locator('.solar-planet[data-actor="' + actor + '"]');
      await planet.click();
      const dialog = page.locator("dialog[open]");
      for (const choice of ["GPT-6.2 Sol", "GPT-6.2 Astra"]) {
        await dialog.getByRole("radio", { name: choice }).check();
      }
      await dialog.getByRole("radio", { name }).check();
      await dialog.getByRole("button", { name: "Speichern", exact: true }).click();
      await dialog.locator("output").filter({ hasText: "gespeichert" }).waitFor();
      await dialog.getByRole("button", { name: "Schließen" }).click();
      await planet.click();
      assert.ok(await dialog.getByRole("radio", { name }).isChecked());
      assert.match(await dialog.locator(".model-assignment").textContent(), /Aktueller Schritt · GPT-6 Luna/);
      assert.ok((await dialog.locator(".model-assignment").textContent()).includes("Nächster Schritt · " + name));
      await dialog.getByRole("button", { name: "Schließen" }).click();
    }
    console.log("Chromium OK: Sol und Astra für beide Rollen wählbar, gespeichert und wieder geöffnet. Laufender Schritt unverändert.");
    for (const actor of ["claude", "claude-code"]) {
      await page.locator('.solar-planet[data-actor="' + actor + '"]').click();
      const dialog = page.locator("dialog[open]");
      await dialog.locator('select').first().waitFor();
      assert.equal(await dialog.locator('option[value="claude-opus-5-5"]').count(), 1);
      assert.equal(await dialog.locator('option[value="claude-fable-5-2"]').count(), 0);
      await dialog.getByRole("button", { name: "Schließen" }).click();
    }
    await field.fill("Was ist offen?");
    await button("Nachricht senden").click();
    await notice.filter({ hasText: "Beratung beantwortet" }).waitFor();
    assert.equal((await list())[0].discussion.at(-1).text, "Antwort der Beratung");
    assert.equal((await list())[0].pilot.status, "paused");
    await field.fill("Starte Behebung");
    await field.press("Shift+Enter");
    await field.pressSequentially("Zweite Zeile");
    const text = "Starte Behebung\nZweite Zeile";
    assert.equal(await field.inputValue(), text);
    await page.route("**/budget/chat", route => route.fulfill({ status: 409, json: { error: "Testfehler" } }), { times: 1 });
    await field.press("Enter");
    await notice.filter({ hasText: "Testfehler" }).waitFor();
    await page.waitForTimeout(1200);
    assert.equal(await field.inputValue(), text);
    assert.ok(await notice.isVisible());
    await stop();
    await start();
    await page.reload();
    await field.fill(text);
    await button("Nachricht senden").dblclick();
    await notice.filter({ hasText: "Arbeit am offenen Schritt gestartet" }).waitFor();
    assert.equal((await list())[0].discussion.filter(e => e.text === text).length, 1);
    await page.locator(".pilot-progress").filter({ hasText: "In Arbeit" }).waitFor();
    await field.fill("Während der Prüfung");
    await field.press("Enter");
    await page.locator(".pilot-progress").filter({ hasText: "Abgeschlossen" }).waitFor();
    const calls = (await readFile(path.join(dir, "calls"), "utf8")).trim().split("\n").map(line => JSON.parse(line));
    assert.equal(calls.length, 2);
    assert.ok(calls[0].includes("Testmessung") && calls[0].includes(text));
    assert.ok(calls[1].includes("Während der Prüfung"));
    assert.equal((await list())[0].pilot.metrics.modelCalls, 14);
    await field.fill("Korrekturfall, bitte ändere nichts");
    await field.press("Enter");
    await notice.filter({ hasText: "Beratung beantwortet" }).waitFor();
    assert.equal((await list())[0].pilot.status, "done");
    await field.fill("Korrekturfall, was fehlt?");
    await field.press("Enter");
    await notice.filter({ hasText: "an die Umsetzung übergeben" }).waitFor();
    await page.locator(".pilot-progress").filter({ hasText: "In Arbeit" }).waitFor();
    await page.locator(".pilot-progress").filter({ hasText: "Abgeschlossen" }).waitFor();
    const fixed = (await list())[0];
    assert.equal(fixed.pilot.metrics.modelCalls, 16);
    assert.equal(fixed.pilotMetrics.length, 1);
    assert.equal(fixed.pilot.adviceHandoff, undefined);
    console.log("Chromium OK: Leseauftrag gewahrt, Korrektur direkt übergeben und geprüft.");
    await page.selectOption("#chats", "context");
    await narrow.click();
    await notice.filter({ hasText: "Teilschritt" }).waitFor();
    await field.fill("Kleines Paket");
    await narrow.click();
    await page.locator(".pilot-progress").filter({ hasText: "In Arbeit" }).waitFor();
    await page.locator(".pilot-progress").filter({ hasText: "Entscheidung nötig" }).waitFor();
    const after = (await list())[1];
    assert.equal(after.discussion.filter(entry => entry.text === "Kleines Paket").length, 1);
    assert.equal(after.pilot.topic, "Kleines Paket");
    assert.equal(after.pilotCheckpoints[0].result, "Umsetzung");
    await field.fill("Wie geht es weiter?");
    await field.press("Enter");
    await notice.filter({ hasText: "Beratung beantwortet" }).waitFor();
    assert.equal((await list())[1].pilot.status, "decision");
    assert.equal((await list())[1].discussion.at(-1).text, "Antwort der Beratung");
    assert.deepEqual(errors, []);
    console.log("Chromium OK: Chat, Fehler, Pause, Neustart, Doppelstart, laufende Prüfung, Eingrenzung und Entscheidung.");
  } catch (error) {
    if (page) console.error((await page.locator("body").innerText()).slice(-1100));
    throw error;
  } finally {
    await browser?.close();
    await stop();
    await rm(dir, { recursive: true, force: true });
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
