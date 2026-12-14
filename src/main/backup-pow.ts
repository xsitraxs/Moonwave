import { createHash } from "node:crypto";

export interface BackupChallenge { challenge: string; expires: number; difficulty: number }

export async function solveBackupProof({ challenge, difficulty, expires }: BackupChallenge): Promise<string> {
  if (!Number.isInteger(difficulty) || difficulty < 1 || difficulty > 24) throw new Error("Unsupported backup proof difficulty");
  for (let n = 0; n < 1 << Math.min(difficulty + 5, 28); n++) {
    if (Date.now() >= expires) throw new Error("Backup proof expired");
    const nonce = n.toString(36);
    const digest = createHash("sha256").update(`${challenge}:${nonce}`).digest();
    let bits = 0;
    for (const byte of digest) { if (byte === 0) { bits += 8; continue; } bits += Math.clz32(byte) - 24; break; }
    if (bits >= difficulty) return nonce;
    if ((n + 1) % 4096 === 0) await new Promise<void>((resolve) => setImmediate(resolve));
  }
  throw new Error("Backup proof exceeded iteration limit");
}

export interface BackupProofTransport {
  put(id: string, raw: Buffer, headers: Record<string, string>): Promise<void>;
  challenge(id: string): Promise<BackupChallenge | null>;
}

/** Fast path known slots; if one expired, obtain fresh proof. Old servers retain compatibility fallback. */
export async function uploadBackupWithProof(
  transport: BackupProofTransport,
  params: { id: string; writeToken: string; raw: Buffer; knownExisting: boolean },
): Promise<boolean> {
  const headers = { "x-backup-write": params.writeToken };
  if (params.knownExisting) {
    try { await transport.put(params.id, params.raw, headers); return false; }
    catch (error) {
      if (!(error instanceof Error) || !("status" in error) || Number((error as Error & { status?: number }).status) !== 428) throw error;
    }
  }
  let challenge: BackupChallenge | null;
  try { challenge = await transport.challenge(params.id); }
  catch (error) {
    // 409 means the server already has the slot; 404 means an older server lacks the challenge route.
    if (!(error instanceof Error) || !("status" in error)) throw error;
    const status = Number((error as Error & { status?: number }).status);
    if (status === 409) { await transport.put(params.id, params.raw, headers); return false; }
    if (status === 404) { await transport.put(params.id, params.raw, headers); return false; }
    throw error;
  }
  if (!challenge) { await transport.put(params.id, params.raw, headers); return false; }
  const nonce = await solveBackupProof(challenge);
  await transport.put(params.id, params.raw, {
    ...headers,
    "x-backup-pow-challenge": challenge.challenge,
    "x-backup-pow": nonce,
  });
  return true;
}
