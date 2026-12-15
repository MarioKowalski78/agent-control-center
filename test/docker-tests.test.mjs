import nodeTest from "node:test";
// These integration fixtures require POSIX executables, modes or archive semantics.
const test = (name, options, fn) => {
  if (typeof options === "function") { fn=options; options={}; }
  return nodeTest(name, {...options, ...(process.platform === "win32" ? {skip:"POSIX integration fixture"} : {})}, fn);
};
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { link, mkdir, mkdtemp, readFile, realpath, rename, rm, symlink, utimes, writeFile, chmod, lstat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { normalizeAndHash, packSource } from "../source-snapshot.mjs";
import { createDockerTests } from "../docker-tests.mjs";
import { checksumProject } from "../tools/source-checksum.mjs";

const exec = promisify(execFile);

async function fixture(prefix = "acc-snapshot-test-") {
  return mkdtemp(path.join(tmpdir(), prefix));
}

test("the source digest covers files, links, empty directories, and file and directory modes", async () => {
  const root = await fixture();
  try {
    await mkdir(path.join(root, "empty"));
    await writeFile(path.join(root, "a"), "contents");
    const base = await normalizeAndHash(root, { normalize: false });
    await symlink("a", path.join(root, "link"));
    assert.notEqual((await normalizeAndHash(root, { normalize: false })).checksum, base.checksum);
    await rm(path.join(root, "link"));
    await chmod(path.join(root, "a"), 0o600);
    assert.notEqual((await normalizeAndHash(root, { normalize: false })).checksum, base.checksum);
    await chmod(path.join(root, "a"), 0o644);
    await chmod(path.join(root, "empty"), 0o700);
    assert.notEqual((await normalizeAndHash(root, { normalize: false })).checksum, base.checksum);
    await chmod(path.join(root, "empty"), 0o755);
    await mkdir(path.join(root, "another-empty"));
    const withEmpty = await normalizeAndHash(root, { normalize: false });
    assert.equal(withEmpty.entries, base.entries + 1);
    assert.notEqual(withEmpty.checksum, base.checksum);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("the source digest covers names, deletions, root modes, and nested empty directories", async () => {
  const root = await fixture();
  try {
    await chmod(root, 0o755);
    await mkdir(path.join(root, "nested", "empty"), { recursive: true });
    await writeFile(path.join(root, "name-a"), "same");
    const initial = await normalizeAndHash(root, { normalize: false });
    await rename(path.join(root, "name-a"), path.join(root, "name-b"));
    const renamed = await normalizeAndHash(root, { normalize: false });
    assert.notEqual(renamed.checksum, initial.checksum);
    await rm(path.join(root, "name-b"));
    const removed = await normalizeAndHash(root, { normalize: false });
    assert.notEqual(removed.checksum, renamed.checksum);
    await chmod(root, 0o700);
    const changedRootMode = await normalizeAndHash(root, { normalize: false });
    assert.notEqual(changedRootMode.checksum, removed.checksum);
    assert.equal(changedRootMode.entries, 3);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("the source digest follows the specified byte encoding and raw path ordering", async () => {
  const root = await fixture();
  try {
    await writeFile(path.join(root, "a"), "x");
    await mkdir(path.join(root, "z-empty"));
    const records = [
      [Buffer.from("."), Buffer.from("d"), Buffer.from("0700"), Buffer.alloc(0)],
      [Buffer.from("a"), Buffer.from("f"), Buffer.from("0644"), (await import("node:crypto")).createHash("sha256").update("x").digest()],
      [Buffer.from("z-empty"), Buffer.from("d"), Buffer.from("0755"), Buffer.alloc(0)]
    ].sort((a, b) => Buffer.compare(a[0], b[0]));
    const hash = (await import("node:crypto")).createHash("sha256").update(Buffer.from("acc-quellstand-v1\0", "ascii"));
    for (const fields of records) for (const value of fields) {
      const length = Buffer.alloc(4);
      length.writeUInt32BE(value.length);
      hash.update(length).update(value);
    }
    assert.deepEqual(await normalizeAndHash(root, { normalize: false }), { checksum: hash.digest("hex"), entries: 3 });
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("link records cannot collide with records for their target path components", async () => {
  const first = await fixture();
  const second = await fixture();
  try {
    await symlink("xbl0y", path.join(first, "a"));
    await symlink("x", path.join(second, "a"));
    await symlink("y", path.join(second, "b"));
    assert.notEqual((await normalizeAndHash(first)).checksum, (await normalizeAndHash(second)).checksum);
  } finally {
    await rm(first, { recursive: true, force: true });
    await rm(second, { recursive: true, force: true });
  }
});

test("content changes alter the digest while timestamps and location do not", async () => {
  const first = await fixture();
  const second = await fixture();
  try {
    await writeFile(path.join(first, "f"), "one");
    await writeFile(path.join(second, "f"), "one");
    await utimes(path.join(first, "f"), new Date("2021-01-01"), new Date("2021-01-01"));
    await utimes(path.join(second, "f"), new Date("2024-01-01"), new Date("2024-01-01"));
    assert.equal((await normalizeAndHash(first)).checksum, (await normalizeAndHash(second)).checksum);
    await writeFile(path.join(second, "f"), "two");
    assert.notEqual((await normalizeAndHash(first)).checksum, (await normalizeAndHash(second)).checksum);
  } finally {
    await rm(first, { recursive: true, force: true });
    await rm(second, { recursive: true, force: true });
  }
});

test("normalization sets file, directory, and symlink times after reading without following external links", async () => {
  const root = await fixture();
  const outside = await fixture();
  try {
    const file = path.join(root, "file");
    const folder = path.join(root, "folder");
    const nested = path.join(folder, "nested");
    const external = path.join(outside, "external");
    await mkdir(nested, { recursive: true });
    await writeFile(file, "contents");
    await writeFile(path.join(nested, "child"), "nested contents");
    await writeFile(external, "keep-time");
    await symlink(external, path.join(root, "external-link"));
    const old = new Date("2024-01-01T00:00:00.000Z");
    await utimes(file, old, old);
    await utimes(folder, old, old);
    await utimes(nested, old, old);
    await utimes(external, old, old);
    const before = await lstat(external);
    await normalizeAndHash(root);
    const normalized = await lstat(file);
    const normalizedFolder = await lstat(folder);
    const normalizedNested = await lstat(nested);
    const normalizedLink = await lstat(path.join(root, "external-link"));
    const after = await lstat(external);
    assert.equal(normalized.mtime.toISOString(), "2000-01-01T00:00:00.000Z");
    assert.equal(normalized.atime.toISOString(), "2000-01-01T00:00:00.000Z");
    assert.equal(normalizedFolder.mtime.toISOString(), "2000-01-01T00:00:00.000Z");
    assert.equal(normalizedFolder.atime.toISOString(), "2000-01-01T00:00:00.000Z");
    assert.equal(normalizedNested.mtime.toISOString(), "2000-01-01T00:00:00.000Z");
    assert.equal(normalizedNested.atime.toISOString(), "2000-01-01T00:00:00.000Z");
    assert.equal(normalizedLink.mtime.toISOString(), "2000-01-01T00:00:00.000Z");
    assert.equal(normalizedLink.atime.toISOString(), "2000-01-01T00:00:00.000Z");
    assert.equal(after.mtimeMs, before.mtimeMs);
  } finally {
    await rm(root, { recursive: true, force: true });
    await rm(outside, { recursive: true, force: true });
  }
});

test("unsupported filesystem entry types are rejected", async () => {
  const root = await fixture();
  try {
    const fifo = path.join(root, "pipe");
    await exec("mkfifo", [fifo]);
    await assert.rejects(normalizeAndHash(root), /Nicht unterstützter Eintragstyp/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("special bits and hardlinks are rejected", async () => {
  const root = await fixture();
  try {
    await writeFile(path.join(root, "f"), "x");
    await link(path.join(root, "f"), path.join(root, "g"));
    await assert.rejects(normalizeAndHash(root), /Hardlinks/);
    await rm(path.join(root, "g"));
    await chmod(path.join(root, "f"), 0o4644);
    if ((Number((await lstat(path.join(root, "f"))).mode) & 0o7000) !== 0) {
      await assert.rejects(normalizeAndHash(root), /Sonderbits/);
    }
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("the comparison command hashes the archived project and applies its exclusions", async () => {
  const root = await fixture("acc-checksum-project-");
  try {
    await writeFile(path.join(root, "package.json"), JSON.stringify({ scripts: { test: "true" } }));
    await writeFile(path.join(root, ".env"), "secret");
    await writeFile(path.join(root, ".DS_Store"), "noise");
    await mkdir(path.join(root, "data"));
    await writeFile(path.join(root, "data", "local.json"), "local");
    const result = await checksumProject(root);
    assert.ok(result.checksum.match(/^[a-f0-9]{64}$/));
    assert.ok(result.entries >= 2);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("shared archive packing uses the same exclusions while retaining ordinary and nested data directories", async () => {
  const root = await fixture("acc-pack-source-");
  const archive = path.join(await fixture("acc-pack-archive-"), "source.tar");
  try {
    await mkdir(path.join(root, ".git"));
    await mkdir(path.join(root, "node_modules"));
    await mkdir(path.join(root, "sub", "data"), { recursive: true });
    await mkdir(path.join(root, "sub", "Agenten-Vermerke"), { recursive: true });
    await mkdir(path.join(root, "data", "nested"), { recursive: true });
    await mkdir(path.join(root, "Agenten-Vermerke"));
    for (const [name, value] of [[".env", "a"], [".env.local", "b"], [".DS_Store", "c"],
      ["node_modules/ignored", "d"], [".git/config", "git metadata"], ["data/keep", "e"], ["data/nested/keep", "f"],
      ["sub/data/keep", "nested data"], ["sub/Agenten-Vermerke/keep", "nested notes"],
      ["Agenten-Vermerke/keep", "g"], ["keep", "h"]]) {
      await writeFile(path.join(root, name), value);
    }
    const snapshot = async isAgent => {
      const packed = `${archive}.${isAgent ? "agent" : "plain"}`;
      const extracted = await fixture("acc-pack-extracted-");
      try {
        await packSource(root, packed, { isAgent });
        await exec("tar", ["--no-same-owner", "-p", "-C", extracted, "-xf", packed]);
        return await normalizeAndHash(extracted);
      } finally {
        await rm(packed, { force: true });
        await rm(extracted, { recursive: true, force: true });
      }
    };
    const plainBefore = await snapshot(false);
    for (const file of [".env", ".env.local", ".DS_Store", "node_modules/ignored", ".git/config"]) {
      await writeFile(path.join(root, file), `changed:${file}`);
      assert.deepEqual(await snapshot(false), plainBefore, `${file} must not affect the plain archive`);
    }
    await writeFile(path.join(root, "sub/data/keep"), "changed nested data for plain archive");
    assert.notDeepEqual(await snapshot(false), plainBefore, "nested data directories must remain in the plain archive");
    const agentBefore = await snapshot(true);
    for (const file of ["data/keep", "data/nested/keep", "Agenten-Vermerke/keep"]) {
      await writeFile(path.join(root, file), `changed:${file}`);
      assert.deepEqual(await snapshot(true), agentBefore, `${file} must not affect the agent archive`);
    }
    for (const file of [".env", ".env.local", ".DS_Store", "node_modules/ignored", ".git/config"]) {
      await writeFile(path.join(root, file), `changed for agent:${file}`);
      assert.deepEqual(await snapshot(true), agentBefore, `${file} must not affect the agent archive`);
    }
    await writeFile(path.join(root, "sub/data/keep"), "changed nested data");
    assert.notDeepEqual(await snapshot(true), agentBefore, "nested data directories must remain in the agent archive");
    const agentBeforeNestedNotes = await snapshot(true);
    await writeFile(path.join(root, "sub/Agenten-Vermerke/keep"), "changed nested notes");
    assert.notDeepEqual(await snapshot(true), agentBeforeNestedNotes, "nested agent notes must remain in the agent archive");
    await packSource(root, archive);
    const listing = (await exec("tar", ["-tf", archive])).stdout.split(/\r?\n/).filter(Boolean);
    for (const excluded of ["./.env", "./.env.local", "./.DS_Store", "./node_modules/ignored", "./.git/config"]) {
      assert.ok(!listing.includes(excluded), `${excluded} should be excluded`);
    }
    assert.ok(listing.includes("./data/keep"));
    assert.ok(listing.includes("./data/nested/keep"));
    assert.ok(listing.includes("./sub/data/keep"));
    const agentArchive = `${archive}.agent`;
    await packSource(root, agentArchive, { isAgent: true });
    const agentListing = (await exec("tar", ["-tf", agentArchive])).stdout.split(/\r?\n/).filter(Boolean);
    const agentPaths = agentListing.map(name => name.replace(/^\.\//, ""));
    assert.ok(!agentPaths.some(name => name === "data/" || name.startsWith("data/")));
    assert.ok(!agentPaths.some(name => name === "Agenten-Vermerke/" || name.startsWith("Agenten-Vermerke/")));
    assert.ok(agentPaths.includes("sub/data/keep"));
    assert.ok(agentPaths.includes("sub/Agenten-Vermerke/keep"));
    assert.ok(!agentPaths.some(name => name === ".git/" || name.startsWith(".git/")));
    await rm(agentArchive, { force: true });
  } finally {
    await rm(root, { recursive: true, force: true });
    await rm(path.dirname(archive), { recursive: true, force: true });
  }
});

test("agent archive safely packs option-like and at-prefixed top-level names", async () => {
  const root = await fixture("acc-agent-special-names-");
  const archive = path.join(await fixture("acc-agent-special-archive-"), "source.tar");
  const extracted = await fixture("acc-agent-special-extracted-");
  try {
    const expected = new Map([["-x", "option-like"], ["@x", "at-prefixed"], ["keep", "ordinary"], ["package.json", "{\"name\":\"fixture\"}"]]);
    for (const [name, content] of expected) await writeFile(path.join(root, name), content);
    await packSource(root, archive, { isAgent: true });
    await exec("tar", ["--no-same-owner", "-p", "-C", extracted, "-xf", archive]);
    const actual = await normalizeAndHash(extracted);
    const expectedRoot = await fixture("acc-agent-special-expected-");
    try {
      for (const [name, content] of expected) await writeFile(path.join(expectedRoot, name), content);
      assert.deepEqual(actual, await normalizeAndHash(expectedRoot));
    } finally { await rm(expectedRoot, { recursive: true, force: true }); }
  } finally {
    await rm(root, { recursive: true, force: true });
    await rm(path.dirname(archive), { recursive: true, force: true });
    await rm(extracted, { recursive: true, force: true });
  }
});

test("agent exclusions each affect the snapshot when their tar exclusion is removed", async () => {
  const root = await fixture("acc-agent-exclusion-control-");
  const archiveDir = await fixture("acc-agent-exclusion-archive-");
  try {
    for (const file of [".env", ".env.local", ".DS_Store", "node_modules/ignored", ".git/config"]) {
      await mkdir(path.dirname(path.join(root, file)), { recursive: true });
      await writeFile(path.join(root, file), "before");
    }
    const snapshotWithoutExcludes = async () => {
      const archive = path.join(archiveDir, "source.tar");
      const extracted = await fixture("acc-agent-exclusion-unpack-");
      try {
        await packSource(root, archive, { isAgent: true, execCommand: (command, args, options) =>
          exec(command, args.filter(argument => !argument.startsWith("--exclude=")), options) });
        await exec("tar", ["--no-same-owner", "-p", "-C", extracted, "-xf", archive]);
        return await normalizeAndHash(extracted);
      } finally {
        await rm(archive, { force: true });
        await rm(extracted, { recursive: true, force: true });
      }
    };
    for (const file of [".env", ".env.local", ".DS_Store", "node_modules/ignored", ".git/config"]) {
      const baseline = await snapshotWithoutExcludes();
      await writeFile(path.join(root, file), `after:${file}`);
      assert.notDeepEqual(await snapshotWithoutExcludes(), baseline, `${file} must affect the archive when its exclusion is removed`);
    }
  } finally {
    await rm(root, { recursive: true, force: true });
    await rm(archiveDir, { recursive: true, force: true });
  }
});

test("the source snapshot executable emits one valid line and reports invalid calls on stderr", async () => {
  const root = await fixture("acc-snapshot-cli-");
  try {
    await writeFile(path.join(root, "file"), "contents");
    const modulePath = path.resolve("source-snapshot.mjs");
    const valid = await exec(process.execPath, [modulePath, root, "run-123"]);
    assert.match(valid.stdout, /^ACC-QUELLSTAND run-123 sha256:[a-f0-9]{64} 2\n$/);
    assert.equal(valid.stderr, "");
    await assert.rejects(exec(process.execPath, [modulePath, root]), error => {
      assert.notEqual(error.code, 0);
      assert.match(error.stderr, /Aufruf: node source-snapshot\.mjs/);
      return true;
    });
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("the Docker test service blocks hardlinks, special bits, and pipes reported by the real snapshot process", async () => {
  const project = await fixture("acc-blocked-source-");
  const data = await fixture("acc-blocked-data-");
  const unpacked = await fixture("acc-blocked-unpacked-");
  const modulePath = path.resolve("source-snapshot.mjs");
  try {
    const runner = createDockerTests({ root: path.resolve("."), dataDir: data, dockerCommand: "docker-test-double",
      execCommand: async (command, args, options) => {
        if (command === "tar") return exec(command, args, options);
        if (args[0] === "context") return { stdout: "unix:///var/run/docker.sock\n" };
        if (!args.includes("run")) return { stdout: "" };
        const archive = args[args.indexOf("-v") + 1].split(":/snapshot.tar:")[0];
        const id = args.at(-1).match(/source-snapshot\.mjs \/tmp\/projekt ([\w-]+)/)?.[1];
        await rm(unpacked, { recursive: true, force: true });
        await mkdir(unpacked);
        await exec("tar", ["--no-same-owner", "-p", "-C", unpacked, "-xf", archive]);
        return exec(process.execPath, [modulePath, unpacked, id]);
      } });

    for (const kind of ["hardlink", "special", "pipe"]) {
      await rm(project, { recursive: true, force: true });
      await mkdir(project);
      await writeFile(path.join(project, "package.json"), JSON.stringify({ scripts: { test: "true" } }));
      await writeFile(path.join(project, "file"), "contents");
      if (kind === "hardlink") await link(path.join(project, "file"), path.join(project, "hardlink"));
      if (kind === "special") {
        await chmod(path.join(project, "file"), 0o4644);
        if ((Number((await lstat(path.join(project, "file"))).mode) & 0o7000) === 0) continue;
      }
      if (kind === "pipe") await exec("mkfifo", [path.join(project, "pipe")]);
      const result = await runner({ task: { projectPath: project }, name: "regression" });
      assert.equal(result.status, "blocked", kind);
      assert.equal(result.checksum, undefined, kind);
      assert.match(result.tail, /Hardlinks|Sonderbits|Eintragstyp/, kind);
    }
  } finally {
    await rm(project, { recursive: true, force: true });
    await rm(data, { recursive: true, force: true });
    await rm(unpacked, { recursive: true, force: true });
  }
});

test("an archive creation failure is recorded as blocked before any container starts", async () => {
  const project = await fixture("acc-tar-error-source-");
  const data = await fixture("acc-tar-error-data-");
  let started = false;
  try {
    await writeFile(path.join(project, "package.json"), JSON.stringify({ scripts: { test: "true" } }));
    const runner = createDockerTests({ root: path.resolve("."), dataDir: data, dockerCommand: "docker-test-double",
      execCommand: async (_command, args) => {
        if (args[0] === "context") return { stdout: "unix:///var/run/docker.sock\n" };
        if (args.includes("run")) started = true;
        throw new Error("archive creation denied");
      } });
    const result = await runner({ task: { projectPath: project }, name: "regression" });
    assert.equal(result.status, "blocked");
    assert.equal(started, false);
    assert.match(await readFile(result.log, "utf8"), /archive creation denied/);
  } finally {
    await rm(project, { recursive: true, force: true });
    await rm(data, { recursive: true, force: true });
  }
});

test("archive round trips preserve modes when extraction uses a different umask", async () => {
  const root = await fixture("acc-umask-project-");
  const firstArchiveDir = await fixture("acc-umask-archive-");
  const secondArchiveDir = await fixture("acc-umask-archive-");
  try {
    await writeFile(path.join(root, "executable"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
    await mkdir(path.join(root, "folder"), { mode: 0o751 });
    await packSource(root, path.join(firstArchiveDir, "source.tar"));
    await packSource(root, path.join(secondArchiveDir, "source.tar"));
    const outputs = [];
    for (const [directory, archive, extractionUmask] of [[firstArchiveDir, "source.tar", 0o022], [secondArchiveDir, "source.tar", 0o077]]) {
      const unpacked = await fixture("acc-umask-unpack-");
      try {
        const previousUmask = process.umask(extractionUmask);
        try { await exec("tar", ["--no-same-owner", "-p", "-C", unpacked, "-xf", path.join(directory, archive)]); }
        finally { process.umask(previousUmask); }
        outputs.push(await normalizeAndHash(unpacked));
      } finally { await rm(unpacked, { recursive: true, force: true }); }
    }
    assert.deepEqual(outputs[1], outputs[0]);
  } finally {
    await rm(root, { recursive: true, force: true });
    await rm(firstArchiveDir, { recursive: true, force: true });
    await rm(secondArchiveDir, { recursive: true, force: true });
  }
});

test("agent project and parent selection resolve to the same snapshot and keep test commands", async () => {
  const parent = await fixture("acc-agent-parent-");
  const project = path.join(parent, "agent-control-center");
  const data = await fixture("acc-docker-data-");
  const unpacked = await fixture("acc-docker-unpacked-");
  try {
    await mkdir(project);
    await writeFile(path.join(project, "package.json"), JSON.stringify({ scripts: { test: "node test.js" } }));
    await writeFile(path.join(project, "test.js"), "ok");
    await mkdir(path.join(project, "tools"));
    await writeFile(path.join(project, "tools", "browser-smoke.cjs"), "ok");
    const scripts = [];
    const runner = createDockerTests({ root: project, dataDir: data, dockerCommand: "docker-test-double",
      execCommand: async (command, args, options) => {
        if (command === "tar") return exec(command, args, options);
        if (args[0] === "context") return { stdout: "unix:///var/run/docker.sock\n" };
        if (args.includes("run")) {
          const script = args.at(-1);
          assert.match(script, /tar --no-same-owner -p --warning=no-unknown-keyword/,
            "the actual container setup must preserve archive permissions during extraction");
          scripts.push(script);
          assert.ok(script.indexOf("source-snapshot.mjs") < script.indexOf("data/tasks.json"));
          const archive = args[args.indexOf("-v") + 1].split(":/snapshot.tar:")[0];
          await rm(unpacked, { recursive: true, force: true });
          await mkdir(unpacked);
          await exec("tar", ["-p", "-xf", archive, "-C", unpacked]);
          const value = await normalizeAndHash(unpacked);
          const id = script.match(/source-snapshot\.mjs \/tmp\/projekt ([\w-]+)/)?.[1];
          return { stdout: `ACC-QUELLSTAND ${id} sha256:${value.checksum} ${value.entries}\n` };
        }
        return { stdout: "" };
      } });
    const direct = await runner({ task: { projectPath: project }, name: "regression" });
    const parentSelection = await runner({ task: { projectPath: parent }, name: "regression" });
    const browser = await runner({ task: { projectPath: project }, name: "browser" });
    assert.equal(direct.status, "passed", direct.tail);
    assert.equal(parentSelection.status, "passed");
    assert.equal(browser.status, "passed");
    assert.equal(direct.checksum, parentSelection.checksum);
    assert.equal(direct.source, await realpath(project));
    assert.ok(scripts[0].endsWith("&& npm test"));
    assert.ok(scripts[1].endsWith("&& npm test"));
    assert.ok(scripts[2].endsWith("&& node tools/browser-smoke.cjs"));
  } finally {
    await rm(parent, { recursive: true, force: true });
    await rm(data, { recursive: true, force: true });
    await rm(unpacked, { recursive: true, force: true });
  }
});

test("missing test setup and unknown tests do not start a container", async () => {
  const project = await fixture("acc-no-test-");
  const data = await fixture("acc-docker-data-");
  let runs = 0;
  try {
    const runner = createDockerTests({ root: path.resolve("."), dataDir: data, dockerCommand: "docker-test-double",
      execCommand: async (_command, args) => {
        if (args.includes("run")) runs++;
        if (args[0] === "context") return { stdout: "unix:///var/run/docker.sock\n" };
        return { stdout: "" };
      } });
    assert.equal((await runner({ task: { projectPath: project }, name: "regression" })).status, "blocked");
    await writeFile(path.join(project, "package.json"), JSON.stringify({ scripts: {} }));
    assert.equal((await runner({ task: { projectPath: project }, name: "browser" })).status, "blocked");
    await assert.rejects(runner({ task: { projectPath: project }, name: "other" }), /Unbekannter Docker-Test/);
    assert.equal(runs, 0);
  } finally {
    await rm(project, { recursive: true, force: true });
    await rm(data, { recursive: true, force: true });
  }
});

test("the saved digest follows the unpacked test tree, including a deliberate mutation", async () => {
  const project = await fixture("acc-mutated-snapshot-");
  const data = await fixture("acc-docker-data-");
  const unpacked = await fixture("acc-docker-unpacked-");
  try {
    await writeFile(path.join(project, "package.json"), JSON.stringify({ scripts: { test: "true" } }));
    await writeFile(path.join(project, "app.js"), "original");
    const source = await checksumProject(project);
    const runner = createDockerTests({ root: path.resolve("."), dataDir: data, dockerCommand: "docker-test-double",
      execCommand: async (command, args, options) => {
        if (command === "tar") return exec(command, args, options);
        if (args[0] === "context") return { stdout: "unix:///var/run/docker.sock\n" };
        if (args.includes("run")) {
          const archive = args[args.indexOf("-v") + 1].split(":/snapshot.tar:")[0];
          await rm(unpacked, { recursive: true, force: true });
          await mkdir(unpacked);
          await exec("tar", ["--no-same-owner", "-p", "-xf", archive, "-C", unpacked]);
          await writeFile(path.join(unpacked, "app.js"), "changed in container copy");
          const value = await normalizeAndHash(unpacked);
          const id = args.at(-1).match(/source-snapshot\.mjs \/tmp\/projekt ([\w-]+)/)?.[1];
          return { stdout: `ACC-QUELLSTAND ${id} sha256:${value.checksum} ${value.entries}\n` };
        }
        return { stdout: "" };
      } });
    const result = await runner({ task: { projectPath: project }, name: "regression" });
    assert.equal(result.status, "passed");
    assert.notEqual(result.checksum, source.checksum);
    assert.match(await readFile(result.log, "utf8"), new RegExp(`sha256:${result.checksum}`));
  } finally {
    await rm(project, { recursive: true, force: true });
    await rm(data, { recursive: true, force: true });
    await rm(unpacked, { recursive: true, force: true });
  }
});

test("timeouts stay blocked even when the container already reported its snapshot", async () => {
  const project = await fixture("acc-timeout-snapshot-");
  const data = await fixture("acc-docker-data-");
  try {
    await writeFile(path.join(project, "package.json"), JSON.stringify({ scripts: { test: "true" } }));
    const runner = createDockerTests({ root: path.resolve("."), dataDir: data, dockerCommand: "docker-test-double",
      execCommand: async (_command, args) => {
        if (args[0] === "context") return { stdout: "unix:///var/run/docker.sock\n" };
        if (args.includes("run")) {
          const id = args.at(-1).match(/source-snapshot\.mjs \/tmp\/projekt ([\w-]+)/)?.[1];
          const error = new Error("container timed out");
          error.killed = true;
          error.signal = "SIGTERM";
          error.stdout = `ACC-QUELLSTAND ${id} sha256:${"d".repeat(64)} 2\n`;
          throw error;
        }
        return { stdout: "" };
      } });
    const result = await runner({ task: { projectPath: project }, name: "regression" });
    assert.equal(result.status, "blocked");
    assert.equal(result.checksum, "d".repeat(64));
    assert.match(await readFile(result.log, "utf8"), /Quellstand: sha256:/);
  } finally {
    await rm(project, { recursive: true, force: true });
    await rm(data, { recursive: true, force: true });
  }
});

test("Docker result is bound to the unpacked snapshot and blocks without its first valid line", async () => {
  const root = await fixture("acc-docker-project-");
  const data = await fixture("acc-docker-data-");
  const unpacked = await fixture("acc-docker-unpacked-");
  try {
    await writeFile(path.join(root, "package.json"), JSON.stringify({ scripts: { test: "node -e 'process.exit(0)'" } }));
    await writeFile(path.join(root, "app.js"), "source");
    let behavior = "valid";
    const calls = [];
    const runner = createDockerTests({ root: path.resolve("."), dataDir: data, dockerCommand: "docker-test-double",
      execCommand: async (command, args, options) => {
        calls.push({ command, args, options });
        if (command === "tar") return exec(command, args, options);
        if (args[0] === "context") return { stdout: "unix:///var/run/docker.sock\n" };
        if (args.includes("run")) {
          assert.ok(args.includes("--network") && args[args.indexOf("--network") + 1] === "none");
          assert.ok(args.includes("--cap-drop") && args[args.indexOf("--cap-drop") + 1] === "ALL");
          assert.ok(args.includes("--security-opt") && args[args.indexOf("--security-opt") + 1] === "no-new-privileges");
          assert.ok(args.some(value => value.endsWith(":/snapshot.tar:ro")));
          assert.ok(args.some(value => value.endsWith(":/acc/source-snapshot.mjs:ro")));
          const script = args.at(-1);
          const archive = args[args.indexOf("-v") + 1].split(":/snapshot.tar:")[0];
          const id = script.match(/source-snapshot\.mjs \/tmp\/projekt ([\w-]+)/)?.[1];
          assert.ok(id);
          if (script.includes("data/tasks.json")) assert.ok(script.indexOf("source-snapshot.mjs") < script.indexOf("data/tasks.json"));
          assert.ok(args.some(value => value.endsWith("/source-snapshot.mjs:/acc/source-snapshot.mjs:ro")));
          await exec("tar", ["--no-same-owner", "-p", "-xf", archive, "-C", unpacked]);
          const calculated = await normalizeAndHash(unpacked);
          if (behavior === "invalid") return { stdout: `noise\nACC-QUELLSTAND ${id} sha256:${"a".repeat(64)} 2\n` };
          if (behavior === "wrong-id") return { stdout: `ACC-QUELLSTAND wrong-id sha256:${"a".repeat(64)} 2\n` };
          if (behavior === "bad-checksum") return { stdout: `ACC-QUELLSTAND ${id} sha256:BAD 2\n` };
          return { stdout: `ACC-QUELLSTAND ${id} sha256:${calculated.checksum} ${calculated.entries}\nTests simulated\n` };
        }
        if (args.includes("rm")) return { stdout: "" };
        throw new Error(`Unexpected command ${command} ${args.join(" ")}`);
      } });
    const task = { projectPath: root };
    const passed = await runner({ task, name: "regression" });
    assert.equal(passed.status, "passed", passed.tail);
    assert.deepEqual({ checksum: passed.checksum, entries: passed.entries }, await checksumProject(root));
    assert.match(await readFile(passed.log, "utf8"), /Quellstand: sha256:/);
    for (const invalid of ["invalid", "wrong-id", "bad-checksum"]) {
      behavior = invalid;
      const blocked = await runner({ task, name: "regression" });
      assert.equal(blocked.status, "blocked", invalid);
      assert.equal(blocked.checksum, undefined, invalid);
      assert.match(await readFile(blocked.log, "utf8"), /Quellstand: nicht erfasst/);
    }
    assert.equal(calls.filter(call => call.args.includes("run")).length, 4);
  } finally {
    await rm(root, { recursive: true, force: true });
    await rm(data, { recursive: true, force: true });
    await rm(unpacked, { recursive: true, force: true });
  }
});

test("the selected project and test name determine the command without adding agent data", async () => {
  const parent = await fixture("acc-docker-parent-");
  const agent = path.join(parent, "agent-root");
  const data = await fixture("acc-docker-data-");
  try {
    await mkdir(agent);
    await mkdir(path.join(parent, "control"));
    const project = path.join(parent, "control");
    await writeFile(path.join(project, "package.json"), JSON.stringify({ scripts: {
      test: "node test.js", "test:browser": "node browser.js"
    } }));
    await writeFile(path.join(project, "test.js"), "");
    await writeFile(path.join(project, "browser.js"), "");
    const runs = [];
    const runner = createDockerTests({ root: agent, dataDir: data, dockerCommand: "docker-test-double",
      execCommand: async (command, args, options) => {
        if (command === "tar") return exec(command, args, options);
        if (args[0] === "context") return { stdout: "unix:///var/run/docker.sock\n" };
        if (args.includes("run")) {
          const script = args.at(-1);
          runs.push(script);
          const id = script.match(/source-snapshot\.mjs \/tmp\/projekt ([\w-]+)/)?.[1];
          assert.ok(id);
          assert.doesNotMatch(script, /data\/tasks\.json/);
          return { stdout: `ACC-QUELLSTAND ${id} sha256:${"b".repeat(64)} 3\n` };
        }
        return { stdout: "" };
      } });
    assert.deepEqual(await runner.commandsFor(project), { regression: "npm test", browser: "npm run test:browser" });
    const unconfigured = path.join(parent, "unconfigured");
    await mkdir(unconfigured);
    assert.deepEqual(await runner.commandsFor(unconfigured), {});
    for (const [name, expected] of [["regression", "npm test"], ["browser", "npm run test:browser"]]) {
      const result = await runner({ task: { projectPath: project }, name });
      assert.equal(result.status, "passed");
      assert.equal(result.source, await realpath(project));
      assert.ok(runs.at(-1).endsWith(`&& ${expected}`));
      assert.equal(result.checksum, "b".repeat(64));
      assert.equal(result.entries, 3);
    }
    await writeFile(path.join(parent, "package.json"), JSON.stringify({ scripts: { test: "parent test" } }));
    const ownProject = await runner({ task: { projectPath: parent }, name: "regression" });
    assert.equal(ownProject.source, await realpath(parent));
    assert.ok(runs.at(-1).endsWith("&& npm test"));
  } finally {
    await rm(parent, { recursive: true, force: true });
    await rm(data, { recursive: true, force: true });
  }
});

test("a test failure keeps its valid snapshot, while a failure before the snapshot is blocked", async () => {
  const project = await fixture("acc-docker-failure-");
  const data = await fixture("acc-docker-data-");
  try {
    await writeFile(path.join(project, "package.json"), JSON.stringify({ scripts: { test: "false" } }));
    const digest = "c".repeat(64);
    let behavior = "after-snapshot";
    const runner = createDockerTests({ root: path.resolve("."), dataDir: data, dockerCommand: "docker-test-double",
      execCommand: async (command, args, options) => {
        if (command === "tar") return exec(command, args, options);
        if (args[0] === "context") return { stdout: "unix:///var/run/docker.sock\n" };
        if (args.includes("run")) {
          const id = args.at(-1).match(/source-snapshot\.mjs \/tmp\/projekt ([\w-]+)/)?.[1];
          if (behavior === "after-snapshot") {
            const error = new Error("container test failed");
            error.code = 1;
            error.stdout = `ACC-QUELLSTAND ${id} sha256:${digest} 4\n`;
            error.stderr = "assertion failed\n";
            throw error;
          }
          const error = new Error("snapshot command failed");
          error.code = 1;
          error.stdout = "";
          throw error;
        }
        return { stdout: "" };
      } });
    const failed = await runner({ task: { projectPath: project }, name: "regression" });
    assert.equal(failed.status, "failed");
    assert.equal(failed.checksum, digest);
    assert.equal(failed.entries, 4);
    assert.match(await readFile(failed.log, "utf8"), /Quellstand: sha256:/);
    behavior = "before-snapshot";
    const blocked = await runner({ task: { projectPath: project }, name: "regression" });
    assert.equal(blocked.status, "blocked");
    assert.equal(blocked.checksum, undefined);
    assert.match(await readFile(blocked.log, "utf8"), /Quellstand: nicht erfasst/);
  } finally {
    await rm(project, { recursive: true, force: true });
    await rm(data, { recursive: true, force: true });
  }
});
