const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const { mkdtemp, readFile, rm, writeFile } = require("node:fs/promises");
const { tmpdir } = require("node:os");
const path = require("node:path");
const { chromium } = require("playwright");

(async () => {
  const url = "http://127.0.0.1:14317";
  // Own data directory and model doubles: no real tasks, no real model.
  const dataDir = await mkdtemp(path.join(tmpdir(), "acc-browser-"));
  const callsFile = path.join(dataDir, "calls.jsonl");
  const mock = path.join(dataDir, "mock-model");
  let server, exited, browser;
  try {
    await writeFile(mock, `#!${process.execPath}
require("node:fs").appendFileSync(${JSON.stringify(callsFile)}, JSON.stringify(process.argv.slice(2)) + "\\n");
`, { mode: 0o755 });
    const planReport = `Plan Schritt 1: BROWSERFALL\n${"x".repeat(30_000)}\nPLANENDE`;
    await writeFile(path.join(dataDir, "tasks.json"), JSON.stringify([{
      id: "blocked-review", title: "Abgebrochene Planprüfung", description: "Browserfall", projectPath: process.cwd(),
      status: "Gestoppt", resumeStage: "codex-plan-review", createdAt: "2026-01-01T10:00:00Z",
      logs: [], discussion: [], reports: [], planReport, planDebate: []
    }]));
    server = spawn(process.execPath, ["server.mjs"], {
      env: { ...process.env, PORT: "14317", ACC_DATA_DIR: dataDir, CODEX_BIN: mock, CLAUDE_BIN: mock },
      stdio: ["ignore", "ignore", "inherit"]
    });
    exited = new Promise(resolve => server.once("exit", resolve));
    let ready;
    for (let n = 0; n < 60 && !ready; n++) {
      ready = await fetch(url + "/api/health").then(response => response.ok, () => false);
      if (!ready) await new Promise(resolve => setTimeout(resolve, 50));
    }
    assert.ok(ready, "Dashboard-Server startet");
    browser = await chromium.launch();
    const page = await browser.newPage({ viewport: { width: 1366, height: 768 } });
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.goto(url);
    await page.getByRole("heading", { name: "Agent Control Center" }).waitFor();
    await page.getByRole("group", { name: "Bedienmond" }).waitFor();
    await page.getByRole("region", { name: "Sonnensystem der Agenten" }).waitFor();
    assert.equal(await page.locator(".solar-planet").count(), 4);
    assert.deepEqual(errors, []);
    console.log("Chromium: Dashboard des isolierten Servers, Bedienmond und vier Modellplaneten sind sichtbar.");

    // The listener must exist before the click, otherwise Playwright dismisses the alert unseen.
    const alert = page.waitForEvent("dialog");
    await page.getByRole("button", { name: "Vorgang fortsetzen" }).click();
    const dialog = await alert;
    const message = dialog.message();
    await dialog.accept();
    const measured = message.match(/ersten Planprüfung.*zusammen (\d+) Zeichen und (\d+) Bytes; die Grenze sind 28000 Zeichen.*gesichert/);
    assert.ok(measured, message);
    assert.ok(Number(measured[1]) > 28_000 && Number(measured[2]) >= Number(measured[1]), message);

    await page.reload();
    // Without a status addition the desktop card header stays hidden; the user reads the status in the centre of the solar system.
    const visibleStatus = page.locator(".solar-status").filter({ hasText: /^Fehler$/ });
    await visibleStatus.waitFor();
    const shownStatus = await visibleStatus.textContent();
    await page.getByRole("button", { name: "Vorgang fortsetzen" }).waitFor();
    const [saved] = await (await fetch(url + "/api/tasks")).json();
    assert.equal(saved.status, "Fehler");
    assert.equal(saved.resumeStage, "codex-plan-review");
    assert.equal(saved.planReport, planReport);

    const statusLines = await checkCardStatusAdditions(browser, url);
    await checkPlanetActivity(browser, url);
    await checkNewTaskForm(browser, url);
    require("node:child_process").execFileSync(process.execPath, [path.join(__dirname, "browser-chat.cjs")], { stdio: "inherit" });

    // The connection check proves that the doubles are in use; model runs would use "exec" or "-p".
    await (await fetch(url + "/api/pilot")).json();
    const calls = (await readFile(callsFile, "utf8")).split("\n").filter(Boolean).map(line => JSON.parse(line));
    const modelCalls = calls.filter(args => args.includes("exec") || args.includes("-p"));
    assert.ok(calls.length > 0, "Attrappen wurden nicht verwendet");
    assert.deepEqual(modelCalls, []);
    assert.deepEqual(errors, []);
    console.log(`Browserfall Meldung: ${message}`);
    console.log(`Browserfall Status: ${saved.status} (sichtbar: ${shownStatus}); Fortsetzungspunkt: ${saved.resumeStage}`);
    console.log(`Browserfall Prüfstand: gesichert und unverändert (${saved.planReport.length} Zeichen)`);
    console.log(`Browserfall Attrappen: ${calls.length} Statusabfragen, ${modelCalls.length} Modellaufrufe`);
    for (const line of statusLines) console.log(line);
  } finally {
    await browser?.close();
    if (server) {
      server.kill("SIGTERM");
      await exited;
    }
    await rm(dataDir, { recursive: true, force: true });
  }
})().catch(error => {
  console.error(error);
  // Repeated last so the reason survives in the shortened test report.
  console.error(`Browserprüfung gescheitert: ${error.message}`);
  process.exitCode = 1;
});

async function checkNewTaskForm(browser, url) {
  const page = await browser.newPage({ viewport: { width: 1366, height: 768 } });
  try {
    await page.goto(url);
    const opener = page.getByRole("button", { name: "Aufgabe vorbereiten", exact: true });
    const dialog = page.getByRole("dialog", { name: "Aufgabe vorbereiten" });
    await opener.click();
    const form = page.locator("#create");
    const fields = [
      [form.getByRole("textbox", { name: "Projektordner" }), process.cwd()],
      [form.getByRole("textbox", { name: "Kurzname" }), "Browserprobe zur Aufgabenmaske"],
      [form.getByRole("textbox", { name: "Arbeitsauftrag" }), "Aufgabenmaske vollständig bedienen."]
    ];
    const pointerReaches = field => field.evaluate(element => {
      const { x, y, width, height } = element.getBoundingClientRect();
      return element.contains(document.elementFromPoint(x + width / 2, y + height / 2));
    });
    const folder = await fields[0][0].boundingBox();
    const finder = form.getByRole("button", { name: "Im Finder auswählen…" });
    const picker = await finder.boundingBox();
    const bounds = await dialog.boundingBox();
    assert.ok(folder.width > 240 && folder.x + folder.width <= picker.x);
    assert.ok(picker.x + picker.width <= bounds.x + bounds.width);
    assert.equal(await pointerReaches(finder), true);
    for (const [field, value] of fields) {
      assert.equal(await pointerReaches(field), true, "Das Feld muss ohne Scrollen mit der Maus erreichbar sein");
      await field.click({ timeout: 3500 });
      await field.fill(value);
    }
    const created = page.waitForResponse(response => response.url() === url + "/api/tasks" &&
      response.request().method() === "POST");
    await form.getByRole("button", { name: "Aufgabe anlegen" }).click({ timeout: 3500 });
    const response = await created;
    assert.equal(response.status(), 201);
    const task = await response.json();
    await page.waitForFunction(id => document.querySelector("#chats").value === id, task.id);
    await dialog.waitFor({ state: "hidden" });
    assert.equal((await (await page.request.get(url + "/api/health")).json()).activeRuns, 0);
    console.log("Browserfall Aufgabenmaske: alle Felder erreichbar, Aufgabe gespeichert und ausgewählt.");

    const clear = page.getByRole("button", { name: "Clear", exact: true });
    page.once("dialog", dialog => dialog.dismiss());
    await clear.click();
    assert.equal((await (await page.request.get(url + "/api/tasks")).json()).length, 2);
    const cleared = page.waitForResponse(response => response.url() === url + "/api/tasks/reset-all");
    page.once("dialog", dialog => dialog.accept());
    await clear.click();
    assert.equal((await cleared).status(), 200);
    assert.deepEqual(await (await page.request.get(url + "/api/tasks")).json(), []);
    await dialog.waitFor();
    assert.equal(await pointerReaches(fields[0][0]), true);
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    console.log("Browserfall Clear: Abbrechen erhält Aufgaben. Nach Bestätigung ist der Verlauf leer.");
  } finally {
    await page.close();
  }
}

// The card status additions only occur with a running or failed agent, so the task list is intercepted.
async function checkCardStatusAdditions(browser, url) {
  const page = await browser.newPage({ viewport: { width: 1366, height: 768 } });
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  const at = "2026-01-01T10:00:00Z";
  const task = (status, extra = {}) => ({
    id: "status-card", title: "Statuszusatz", description: "Browserfall Statuszusatz", projectPath: "/tmp/statusfall",
    status, createdAt: at, logs: [], discussion: [], reports: [], activity: [], ...extra
  });
  const failed = text => task("Fehler", { logs: [{ role: "System", text, at }] });
  const running = (processAlive, silentSeconds) => task("läuft", {
    activeStage: "codex-implement",
    runHealth: { role: "Codex", stage: "codex-implement", pid: 1, processAlive, silentSeconds, startedAt: at, lastOutputAt: at, traceFile: "data/runs/statusfall.jsonl" }
  });
  let current, served = 0;
  await page.route(url + "/api/tasks", route => {
    if (route.request().method() !== "GET") return route.continue();
    served++;
    return route.fulfill({ json: [current] });
  });
  const status = page.locator(".card .status");
  const show = async fixture => {
    current = fixture;
    await page.goto(url);
    await status.waitFor({ state: "attached" });
  };
  const measure = () => page.evaluate(() => {
    const card = document.querySelector(".card");
    const height = selector => Math.round(card.querySelector(selector).getBoundingClientRect().height);
    return {
      pageOverflow: document.documentElement.scrollHeight - innerHeight, cardOverflow: card.scrollHeight - card.clientHeight,
      chat: height(".conversation-panel"), log: height(".logs"), live: height(".live-panel")
    };
  });
  const expectVisible = async (text, label) => {
    await status.filter({ hasText: text }).waitFor({ state: "attached", timeout: 5000 })
      .catch(() => { throw new Error(`${label}: Statuszusatz "${text}" fehlt in der Karte.`); });
    assert.ok(await status.isVisible(), `${label}: Statuszusatz "${text}" steht in der Karte, ist aber nicht sichtbar.`);
    // Several regular refreshes must neither drop nor hide the addition.
    const before = served;
    await page.waitForTimeout(2500);
    assert.ok(served - before >= 2, `${label}: Die Karte wurde nicht erneut abgefragt.`);
    assert.ok((await status.textContent()).includes(text), `${label}: Statuszusatz "${text}" verschwindet beim Aktualisieren.`);
    assert.ok(await status.isVisible(), `${label}: Statuszusatz "${text}" wird beim Aktualisieren unsichtbar.`);
    const box = await status.boundingBox();
    assert.ok(box.y >= 0 && box.y + box.height <= page.viewportSize().height, `${label}: Statuszusatz liegt außerhalb des Fensters.`);
  };
  const lines = [];
  const compare = async (before, label) => {
    const after = await measure();
    const values = `ohne ${JSON.stringify(before)}, mit ${JSON.stringify(after)}`;
    assert.ok(after.pageOverflow <= before.pageOverflow && after.cardOverflow <= before.cardOverflow, `${label}: zusätzlicher Scroll, ${values}`);
    for (const panel of ["chat", "log", "live"]) {
      assert.ok(after[panel] > 0 && after[panel] >= before[panel] - 32, `${label}: ${panel} zu stark verkleinert, ${values}`);
    }
    lines.push(`Statusfall ${label}: sichtbar; Seitenüberhang ${after.pageOverflow}, Chat ${after.chat}px, Live-Arbeit ${after.live}px`);
  };

  await show(failed("Abbruch"));
  assert.equal(await status.isVisible(), false, "Ohne Zusatz bleibt der Kartenkopf auf dem Desktop ausgeblendet.");
  let baseline = await measure();
  await show(failed("unexpected status 401 Unauthorized"));
  await expectVisible("Anmeldung fehlgeschlagen", "Anmeldung");
  await compare(baseline, "Anmeldung");

  // Switching the running card without reload covers the incremental refresh.
  for (const [label, fixture, text] of [
    ["letzte Ausgabe", running(true, 180), "letzte Ausgabe vor 3 Min.; Prozess lebt"],
    ["Prozess", running(false, 5), "Prozess reagiert nicht"]
  ]) {
    await show(running(true, 5));
    assert.equal(await status.isVisible(), false, `${label}: Ohne Zusatz bleibt der Kartenkopf ausgeblendet.`);
    baseline = await measure();
    current = fixture;
    await expectVisible(text, label);
    await compare(baseline, label);
  }

  // The addition disappears again once the process reports output.
  current = running(true, 5);
  await status.waitFor({ state: "hidden", timeout: 5000 });

  // While a form field has focus the card is not redrawn; the status has its own refresh there.
  await show(running(true, 5));
  await page.getByRole("button", { name: "Aufgabe vorbereiten", exact: true }).click();
  const field = page.locator("#create textarea");
  await field.focus();
  current = running(true, 180);
  await expectVisible("letzte Ausgabe vor 3 Min.; Prozess lebt", "Während der Eingabe");
  assert.ok(await field.evaluate(element => element === document.activeElement), "Während der Eingabe: Das Eingabefeld hat den Fokus verloren.");
  lines.push("Statusfall während der Eingabe: sichtbar");
  await page.keyboard.press("Escape");

  await page.setViewportSize({ width: 390, height: 844 });
  await show(running(true, 180));
  await status.scrollIntoViewIfNeeded();
  await expectVisible("letzte Ausgabe vor 3 Min.", "Schmale Ansicht");
  lines.push("Statusfall schmale Ansicht: sichtbar");
  assert.deepEqual(errors, []);
  await page.close();
  return lines;
}

async function checkPlanetActivity(browser, url) {
  const page = await browser.newPage({ viewport: { width: 1366, height: 768 } });
  await page.addInitScript(() => {
    // Exercise the Canvas2D fallback. The GPU path is covered by orbital-smoke.cjs.
    const getContext = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function(type,...args) {
      return type.startsWith('webgl') ? null : getContext.call(this,type,...args);
    };
    const originalClear = CanvasRenderingContext2D.prototype.clearRect;
    const originalFill = CanvasRenderingContext2D.prototype.fillText;
    CanvasRenderingContext2D.prototype.clearRect = function (...args) {
      if (this.canvas.classList.contains("solar-comets")) this.canvas.cometHeads = [];
      return originalClear.apply(this, args);
    };
    CanvasRenderingContext2D.prototype.fillText = function (text, ...args) {
      if (this.canvas.classList.contains("solar-comets")) this.canvas.cometHeads.push({ text, font: this.font });
      return originalFill.call(this, text, ...args);
    };
  });
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  const roles = { plan: "claude", planReview: "chatgpt", implementation: "codex", codeReview: "claude-code" };
  const task = {
    id: "planet-activity", title: "Planetenaktivität", description: "Browserfall Planeten",
    projectPath: "/tmp/planetenfall", status: "läuft", createdAt: "2026-01-01T10:00:00Z",
    logs: [], discussion: [], reports: [], activity: [],
    pilot: { step: 2, phase: "implementation", status: "running", roles }
  };
  await page.route(url + "/api/tasks", route => {
    if (route.request().method() !== "GET") return route.continue();
    return route.fulfill({ json: [task] });
  });
  await page.goto(url);

  const active = page.locator(".solar-planet.is-active");
  const comets = page.locator(".solar-comets");
  const pixels = () => comets.evaluateAll(canvases => canvases.map(canvas => {
    const { width, height } = canvas;
    const data = canvas.getContext("2d").getImageData(0, 0, width, height).data;
    let left = 0, right = 0, fingerprint = 0;
    for (let i = 3; i < data.length; i += 4) {
      if (data[i] < 30) continue;
      if (((i - 3) / 4) % width < width / 2) left++;
      else right++;
      fingerprint = (Math.imul(fingerprint, 31) + i + data[i]) | 0;
    }
    return { left, right, fingerprint };
  }));
  const expectActive = async actor => {
    await page.locator(`.solar-planet.is-active[data-actor="${actor}"]`).waitFor({ timeout: 5000 });
    assert.equal(await active.count(), 1);
    const bodyOpacity = await page.locator(".solar-sun, .solar-planet").evaluateAll(bodies => {
      const sample = document.createElement("canvas").getContext("2d");
      return bodies.map(body => {
        const style = getComputedStyle(body);
        sample.clearRect(0, 0, 1, 1);
        sample.fillStyle = style.backgroundColor;
        sample.fillRect(0, 0, 1, 1);
        return Number(style.opacity) * sample.getImageData(0, 0, 1, 1).data[3];
      });
    });
    assert.deepEqual(bodyOpacity, [255, 255, 255, 255, 255]);
    assert.equal(await page.locator("#step-roles").count(), 0);
    assert.equal(await comets.count(), 2);
    const heads = await comets.evaluateAll(canvases => canvases.flatMap(canvas => canvas.cometHeads));
    assert.equal(heads.length, 208);
    assert.equal(heads.filter(head => head.text === "0").length, 104);
    assert.equal(heads.filter(head => head.text === "1").length, 104);
    assert.ok(heads.every(head => /\b9px\b/.test(head.font)));
    const paths = await page.locator(".solar-system").evaluate(panel => {
      const bounds = panel.getBoundingClientRect();
      const sun = panel.querySelector(".solar-sun").getBoundingClientRect();
      const sunRadius = sun.width / 2;
      return [...solarOrbitRoutes.get(panel)].map(([actor, route]) => {
        const planet = panel.querySelector(`.solar-planet[data-actor="${actor}"]`).getBoundingClientRect();
        const planetRadius = planet.width / 2;
        const x = planet.x + planetRadius - bounds.x, y = planet.y + planet.height / 2 - bounds.y;
        const gap = Math.hypot(x - route.x, y - route.y) - planetRadius - sunRadius;
        const { c, d } = route.matrix;
        const direction = Math.sign((x - route.x) * d - (y - route.y) * c);
        const far = route.points.filter(point => ((point.x - route.x) * d - (point.y - route.y) * c) * direction < 0);
        const crossings = route.points
          .filter(point => Math.abs((point.x - x) * route.axis.x + (point.y - y) * route.axis.y) < 2)
          .map(point => (point.y - y) * route.axis.x - (point.x - x) * route.axis.y);
        const counts = [...panel.querySelectorAll(".solar-orbit-lines")].map(canvas => {
          const scale = canvas.width / bounds.width;
          const pixels = canvas.getContext("2d").getImageData(
            Math.round((x - 3) * scale), Math.round((y - planetRadius) * scale),
            Math.ceil(6 * scale), Math.ceil(planetRadius * 2 * scale)).data;
          let visible = 0;
          for (let i = 3; i < pixels.length; i += 4) if (pixels[i] > 4) visible++;
          return visible;
        });
        return { actor, crossings, counts, planetRadius,
          reach: Math.max(...far.map(point => Math.hypot(point.x - route.x, point.y - route.y))),
          target: sunRadius + Math.max(0, gap) / 3 };
      });
    });
    assert.equal(paths.length, 4);
    for (const { actor, crossings, counts, planetRadius, reach, target } of paths) {
      assert.ok(crossings.some(offset => Math.abs(offset - planetRadius / 2) < 2), `${actor}: Vorderbogen fehlt.`);
      assert.ok(crossings.some(offset => Math.abs(offset + planetRadius / 2) < 2), `${actor}: Hinterbogen fehlt.`);
      assert.ok(counts.every(count => count > 0), `${actor}: Beide Ebenen müssen die Planetenscheibe erreichen.`);
      assert.ok(Math.abs(reach - target) < .7, `${actor}: ${reach} statt ${target} px auf der Sonnenseite.`);
    }
    for (const layer of await pixels()) {
      assert.ok(layer.left > 20 && layer.right > 20, "Kometen sind auf beiden Seiten der vorderen und hinteren Bahn verteilt.");
    }
  };
  await expectActive("codex");
  await page.locator(".solar-status").getByText("Code umsetzen · Codex", { exact: false }).waitFor();
  const firstFrame = await pixels();
  await page.waitForTimeout(100);
  assert.notDeepEqual(await pixels(), firstFrame, "Kometen bewegen sich.");

  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.waitForTimeout(100);
  const staticFrame = await pixels();
  await page.waitForTimeout(100);
  assert.deepEqual(await pixels(), staticFrame, "Bei reduzierter Bewegung bleiben Kometen auf der Bahn sichtbar und stehen still.");
  await page.emulateMedia({ reducedMotion: "no-preference" });

  task.pilot.phase = "codeReview";
  await expectActive("claude-code");
  await page.locator(".solar-status").getByText("Claude Code prüft den Code von Codex", { exact: false }).waitFor();

  task.pilot.status = "paused";
  await active.waitFor({ state: "detached", timeout: 5000 });
  assert.equal(await comets.count(), 0);
  assert.equal(await page.locator(".solar-planet").count(), 4);
  assert.equal(await page.locator("#step-roles").count(), 0);
  assert.deepEqual(errors, []);
  await page.close();
  console.log("Browserfall Planeten: Aktive Bahn sofort beidseitig mit bewegten Kometen, statisch bei reduzierter Bewegung. Modellwechsel und Pause korrekt.");
}
