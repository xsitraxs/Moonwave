import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";

const configuredSecret = process.env.BACKUP_SERVER_SECRET ?? "";
const secret = configuredSecret.length >= 64 ? configuredSecret : randomBytes(32).toString("hex");
export const powDifficulty = 18;
const b64 = (value: string) => Buffer.from(value).toString("base64url");
const mac = (value: string) => createHmac("sha256", secret).update(value).digest("base64url");
export function issueBackupChallenge(id: string, now = Date.now(), difficulty = powDifficulty) {
  const expires = now + 10 * 60_000;
  const payload = `${id}.${expires}.${difficulty}.${randomBytes(12).toString("base64url")}`;
  return { challenge: `${b64(payload)}.${mac(payload)}`, expires, difficulty };
}
export function verifyBackupProof(id: string, challenge: string, nonce: string, now = Date.now()) {
  if (challenge.length > 512 || nonce.length > 80 || !/^[0-9a-z]+$/.test(nonce)) return null;
  const [encoded, signature, extra] = challenge.split(".");
  if (!encoded || !signature || extra !== undefined) return null;
  let payload: string;
  try { payload = Buffer.from(encoded, "base64url").toString(); } catch { return null; }
  const expected = Buffer.from(mac(payload));
  const actual = Buffer.from(signature);
  if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) return null;
  const [boundId, expiryText, difficultyText] = payload.split(".");
  const expiry = Number(expiryText), difficulty = Number(difficultyText);
  if (boundId !== id || !Number.isSafeInteger(expiry) || expiry < now || expiry > now + 10 * 60_000 || !Number.isInteger(difficulty) || difficulty < 1 || difficulty > 24) return null;
  const digest = createHash("sha256").update(`${challenge}:${nonce}`).digest();
  let bits = 0;
  for (const byte of digest) { if (byte === 0) { bits += 8; continue; } bits += Math.clz32(byte) - 24; break; }
  if (bits < difficulty) return null;
  return { expires: expiry, nonceKey: createHash("sha256").update(`${challenge}:${nonce}`).digest("hex") };
}
