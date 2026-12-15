import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { lstat, readdir, readFile, realpath, lutimes } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const exec = promisify(execFile);

const epoch = new Date("2000-01-01T00:00:00.000Z");
const prefix = Buffer.concat([Buffer.from("acc-quellstand-v1", "ascii"), Buffer.from([0])]);

function field(value) {
  const bytes = Buffer.isBuffer(value) ? value : Buffer.from(value);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(bytes.length);
  return Buffer.concat([length, bytes]);
}

function record(hash, pathname, type, mode, payload) {
  hash.update(field(pathname));
  hash.update(field(type));
  hash.update(field(mode));
  hash.update(field(payload));
}

async function walk(root, relative, entries, paths) {
  const full = relative.length ? Buffer.concat([root, Buffer.from(path.sep), relative]) : root;
  const stat = await lstat(full, { bigint: true });
  paths.push(full);
  const name = relative.length ? Buffer.from(relative) : Buffer.from(".");
  if ((Number(stat.mode) & 0o7000) !== 0) throw new Error(`Sonderbits sind nicht zulässig: ${name.toString("utf8")}`);
  if (stat.isSymbolicLink()) {
    const target = await readlinkBytes(full);
    entries.push({ name, type: "l", mode: "0000", payload: target });
    return;
  }
  if (stat.isDirectory()) {
    entries.push({ name, type: "d", mode: modeString(stat.mode), payload: Buffer.alloc(0) });
    const children = await readdir(full, { encoding: "buffer" });
    children.sort(Buffer.compare);
    for (const child of children) {
      const next = relative.length ? Buffer.concat([relative, Buffer.from(path.sep), child]) : child;
      await walk(root, next, entries, paths);
    }
    return;
  }
  if (!stat.isFile()) throw new Error(`Nicht unterstützter Eintragstyp: ${name.toString("utf8")}`);
  if (stat.nlink > 1n) throw new Error(`Hardlinks sind nicht zulässig: ${name.toString("utf8")}`);
  const content = await readFile(full);
  entries.push({ name, type: "f", mode: modeString(stat.mode), payload: createHash("sha256").update(content).digest() });
}

function modeString(mode) { return (Number(mode) & 0o7777).toString(8).padStart(4, "0"); }

async function readlinkBytes(file) {
  const { readlink } = await import("node:fs/promises");
  return Buffer.from(await readlink(file, { encoding: "buffer" }));
}

export async function normalizeAndHash(directory, { normalize = true } = {}) {
  const root = Buffer.from(await realpath(directory));
  const entries = [];
  const paths = [];
  await walk(root, Buffer.alloc(0), entries, paths);
  entries.sort((a, b) => Buffer.compare(a.name, b.name));
  const hash = createHash("sha256").update(prefix);
  for (const entry of entries) record(hash, entry.name, entry.type, entry.mode, entry.payload);
  if (normalize) {
    // Set directory timestamps after their children so child updates cannot
    // leave parent directories with a fresh mtime.
    for (const full of paths.reverse()) await lutimes(full, epoch, epoch);
  }
  return { checksum: hash.digest("hex"), entries: entries.length };
}

export async function resolveSource(projectPath, controlCenterRoot) {
  const controlRoot = await realpath(controlCenterRoot);
  let source = await realpath(projectPath);
  let packageText = await readFile(path.join(source, "package.json"), "utf8").catch(error => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  if (!packageText && source === path.dirname(controlRoot)) {
    source = controlRoot;
    packageText = await readFile(path.join(source, "package.json"), "utf8");
  }
  return { source, packageText, isAgent: source === controlRoot };
}

export async function packSource(source, archive, { isAgent = false, execCommand = exec, signal, timeout = 60_000,
  platform = process.platform, env = process.env } = {}) {
  const exclude = ["--exclude=.git", "--exclude=node_modules", "--exclude=.env", "--exclude=.env.*", "--exclude=.DS_Store"];
  const metadata = ["--no-xattrs", ...(platform === "darwin" ? ["--no-acls", "--no-fflags"] : [])];
  const options = { signal, timeout, env: { ...env, COPYFILE_DISABLE: "1" } };
  if (!isAgent) {
    return execCommand("tar", [...metadata, "-cf", archive, ...exclude, "-C", source, "."], options);
  }

  // Tar implementations match --exclude patterns against nested path components too.
  // Add only the archive root first, then its permitted top-level entries, so only
  // the agent's root data and notes directories are omitted.
  await execCommand("tar", [...metadata, "--no-recursion", "-cf", archive, "-C", source, "."], options);
  const entries = (await readdir(source)).filter(name => name !== "data" && name !== "Agenten-Vermerke");
  return execCommand("tar", [...metadata, "-rf", archive, ...exclude, "-C", source, ...entries.map(name => `./${name}`)], options);
}

export async function snapshotLine(directory, runId) {
  const { checksum, entries } = await normalizeAndHash(directory);
  return `ACC-QUELLSTAND ${runId} sha256:${checksum} ${entries}`;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    if (process.argv.length !== 4) throw new Error("Aufruf: node source-snapshot.mjs <entpacktes Verzeichnis> <Lauf-ID>");
    console.log(await snapshotLine(process.argv[2], process.argv[3]));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
