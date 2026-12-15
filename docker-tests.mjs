import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { packSource, resolveSource } from "./source-snapshot.mjs";
const exec = promisify(execFile);
const context = "desktop-linux";
const image = "agent-control-center-playwright:1.57.0";
export const dockerTestNames = { regression: "Regressionstests", browser: "Browserprüfung" };

function projectTestCommands({ packageText, isAgent }) {
  const scripts = packageText && JSON.parse(packageText).scripts;
  const commands = {};
  if (typeof scripts?.test === "string" && scripts.test.trim()) commands.regression = "npm test";
  if (isAgent) commands.browser = "node tools/browser-smoke.cjs";
  else if (typeof scripts?.["test:browser"] === "string" && scripts["test:browser"].trim()) commands.browser = "npm run test:browser";
  return commands;
}

export function createDockerTests({ root, dataDir, dockerCommand, execCommand = exec }) {
  const desktopCli = path.join(process.env.HOME || "", ".docker", "bin", "docker");
  const docker = dockerCommand || (existsSync(desktopCli) ? desktopCli : "docker");

  async function localContext(signal) {
    const endpoint = await execCommand(docker, ["context", "inspect", context, "--format", "{{.Endpoints.docker.Host}}"], { signal, timeout: 5000 });
    if (!endpoint.stdout.trim().startsWith("unix://")) throw new Error("Der Docker-Testkontext zeigt nicht auf einen lokalen Socket.");
  }

  async function runDockerTest({ task, name, signal, environment }) {
    if (!Object.hasOwn(dockerTestNames, name)) throw new Error("Unbekannter Docker-Test.");
    const id = randomUUID();
    const container = `acc-test-${id}`;
    const at = new Date().toISOString();
    const logDir = path.join(dataDir, "runs", "docker-tests");
    const log = path.join(logDir, `${id}.log`);
    let source, command, folder, started = false;
    let status = "blocked", output = "", checksum = null, entries = null;
    try {
      const resolved = await resolveSource(task.projectPath, root);
      ({ source } = resolved);
      command = projectTestCommands(resolved)[name];
      if (!command) throw new Error("Im ausgewählten Projekt ist dieser Test nicht eingerichtet.");

      await localContext(signal);

      folder = await mkdtemp(path.join(tmpdir(), "acc-docker-test-"));
      const archive = path.join(folder, "projekt.tar");
      await packSource(source, archive, { isAgent: resolved.isAgent, execCommand, signal });
      const snapshotModule = path.join(path.dirname(fileURLToPath(import.meta.url)), "source-snapshot.mjs");
      const prepare = `mkdir /tmp/projekt && tar --no-same-owner -p --warning=no-unknown-keyword -C /tmp/projekt -xf /snapshot.tar && node /acc/source-snapshot.mjs /tmp/projekt ${id} && cd /tmp/projekt`;
      const data = resolved.isAgent ? " && mkdir -p data && printf '[]\\n' > data/tasks.json" : "";
      const script = prepare + data + " && " + command;

      started = true;
      const result = await execCommand(docker, ["--context", context, "run", "--pull", "never", "--rm", "--init",
        "--name", container, "--network", "none", "--cap-drop", "ALL", "--security-opt", "no-new-privileges",
        "-v", `${archive}:/snapshot.tar:ro`, "-v", `${snapshotModule}:/acc/source-snapshot.mjs:ro`, environment?.imageId || image, "sh", "-ec", script],
      { signal, timeout: 180_000, maxBuffer: 1024 * 1024 });
      output = [result.stdout, result.stderr].filter(Boolean).join("\n");
      const parsed = parseSnapshot(result.stdout, id);
      if (parsed) {
        ({ checksum, entries } = parsed);
        status = "passed";
      } else {
        output = ["Keine gültige Prüfsummenmeldung in der ersten Container-Ausgabezeile.", output].filter(Boolean).join("\n");
      }
    } catch (error) {
      const stdout = error.stdout || "";
      const parsed = parseSnapshot(stdout, id);
      if (parsed) ({ checksum, entries } = parsed);
      if (started && checksum && Number.isInteger(error.code) && error.code > 0 && error.code < 125) status = "failed";
      output = [stdout, error.stderr].filter(Boolean).join("\n");
      if (!output) output = error.code === "ABORT_ERR" ? "Test wurde angehalten." : error.killed ? "Das Zeitlimit des Testlaufs wurde erreicht." : error.message;
    } finally {
      if (started && status !== "passed") await execCommand(docker, ["--context", context, "rm", "-f", container], { timeout: 8000 }).catch(() => {});
      if (folder) await rm(folder, { recursive: true, force: true });
    }

    await mkdir(logDir, { recursive: true, mode: 0o700 });
    const snapshot = checksum ? `Quellstand: sha256:${checksum} (${entries} Einträge)` : "Quellstand: nicht erfasst";
    await writeFile(log, [at, source, command, status, snapshot, "", output].join("\n"), { mode: 0o600 });
    const tail = [snapshot, ...output.split(/\r?\n/).filter(Boolean)].slice(-13).join("\n").slice(-2400);
    return { name, at, source, command, status, log, tail, ...(checksum ? { checksum, entries } : {}),
      ...(environment?.key ? { environment: environment.key } : {}) };
  }

  runDockerTest.commandsFor = async projectPath => projectTestCommands(await resolveSource(projectPath, root));
  runDockerTest.identifyImage = async () => {
    await localContext();
    const { stdout } = await execCommand(docker, ["--context", context, "image", "inspect", image, "--format", "{{.Id}}"], { timeout: 5000 });
    const id = stdout.trim();
    return /^sha256:[a-f0-9]{64}$/.test(id) ? id : null;
  };
  return runDockerTest;
}

function parseSnapshot(stdout, runId) {
  const firstLine = String(stdout || "").split(/\r?\n/, 1)[0];
  const match = firstLine.match(/^ACC-QUELLSTAND ([\w-]+) sha256:([a-f0-9]{64}) (0|[1-9]\d*)$/);
  if (!match || match[1] !== runId) return null;
  const entries = Number(match[3]);
  return Number.isSafeInteger(entries) ? { checksum: match[2], entries } : null;
}
