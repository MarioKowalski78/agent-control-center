import test from "node:test";
import assert from "node:assert/strict";
import { recoveryOffer, recoveryPrompt } from "../recovery.mjs";

test("Reparaturangebote gelten für technische Fehler ohne neue Zugänge", () => {
  for (const kind of ["configuration","connection","error"]) assert.equal(recoveryOffer(kind), true);
  for (const kind of ["auth","permission","limit","model","manual",undefined]) assert.equal(recoveryOffer(kind), false);
});
test("Reparaturauftrag verlangt Prüfung und hält ursprünglichen Schritt getrennt", () => {
  const prompt = recoveryPrompt({kind:"configuration",message:"CLI-Fehler",stage:"claude-review"});
  assert.match(prompt,/claude-review/);
  assert.match(prompt,/REPARIERT/);
  assert.match(prompt,/keine Zugangsdaten/);
  assert.match(prompt,/noch nicht selbst fort/);
});
