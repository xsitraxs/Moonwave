import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { solveBackupProof } from "./backup-pow.ts";

test("the backup proof solver returns a nonce meeting the challenge target", async () => {
  const challenge = { challenge: "test-challenge", difficulty: 5, expires: Date.now() + 10_000 };
  const nonce = await solveBackupProof(challenge);
  const hash = createHash("sha256").update(`${challenge.challenge}:${nonce}`).digest();
  let bits = 0;
  for (const byte of hash) { if (!byte) { bits += 8; continue; } bits += Math.clz32(byte) - 24; break; }
  assert.ok(bits >= challenge.difficulty);
});

test("expired challenges fail closed", async () => {
  await assert.rejects(solveBackupProof({ challenge: "expired", difficulty: 1, expires: Date.now() - 1 }), /expired/);
});
