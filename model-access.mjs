import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { pilotFailure, pilotTransport } from "./pilot.mjs";

// A user-requested probe uses one fixed prompt and no saved task context.
export async function checkModelAccess(actor, model, connections, transport = pilotTransport) {
  const cwd = await mkdtemp(path.join(tmpdir(), "acc-access-"));
  const signal = AbortSignal.timeout(90_000);
  try {
    const coding = Object.fromEntries(Object.entries(connections).map(([key, cli]) =>
      [key, { ...cli, cwd }]));
    const answer = await transport(actor, "access-check", "Antworte ausschließlich mit OK.", {
      coding, signal, model, onChild: () => {}
    });
    if (!/^OK[.!]?$/i.test(answer.trim())) {
      return { ok: false, kind: "response", error: "Der Aufruf lieferte keine eindeutige Testantwort." };
    }
    return { ok: true, kind: "verified" };
  } catch (error) {
    const failure = error.failure || pilotFailure(error.message || "");
    return { ok: false, kind: failure.kind, error: signal.aborted
      ? "Die Zugangsprüfung hat das Zeitlimit erreicht." : failure.message };
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
}
