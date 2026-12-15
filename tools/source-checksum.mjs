import { execFile } from "node:child_process";
import { mkdtemp, mkdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { normalizeAndHash, packSource, resolveSource } from "../source-snapshot.mjs";

const exec = promisify(execFile);
const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

export async function checksumProject(projectPath) {
  const { source, isAgent } = await resolveSource(projectPath, root);
  const folder = await mkdtemp(path.join(tmpdir(), "acc-source-checksum-"));
  try {
    const archive = path.join(folder, "source.tar");
    const destination = path.join(folder, "project");
    await packSource(source, archive, { isAgent });
    await mkdir(destination);
    await exec("tar", ["--no-same-owner", "-p", ...(process.platform === "darwin" ? [] : ["--warning=no-unknown-keyword"]),
      "-C", destination, "-xf", archive], { timeout: 60_000 });
    return await normalizeAndHash(destination);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    if (process.argv.length !== 3) throw new Error("Aufruf: node tools/source-checksum.mjs <Projektordner>");
    const result = await checksumProject(process.argv[2]);
    console.log(`Vergleichswert (kein Testnachweis): sha256:${result.checksum} (${result.entries} Einträge)`);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
