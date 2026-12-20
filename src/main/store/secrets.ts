import { chmodSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { app, safeStorage } from "electron";
import { log } from "../system/log";
import { dropOrphans, forgetAll, keepOld, restoreOld, type Sealed } from "./sealed";
import { SECRETS_DISABLED_SUFFIX, looksLikeSecretsFile, planForBackend, storageBackendForPlatform, type StoragePlan } from "@shared/secureStorage";

/**
 * Tokens and secrets, encrypted with the OS (DPAPI on Windows, Keychain on macOS, libsecret/kwallet on Linux) through
 * safeStorage.
 *
 * On a desktop with no secure storage (a Linux window manager Chromium doesn't know, so safeStorage picks "basic_text")
 * nothing is written at rest at all: secrets stay in memory for this run, the SoundCloud session is an in-memory
 * partition (see soundcloud/session.ts), and the user is told the sign-in won't survive a restart (app:info →
 * secretsPersist, shown on the sign-in screen). Sealing with basic_text's built-in key would only be obfuscation, and
 * a silent one — the sign-in screen must not imply a password was saved when it only lived in memory.
 *
 * A secret that can't be opened is not the same as no secret: a run whose encryption key never reached the disk (seen
 * after installing over a running app) writes values the next run can't open, and the older value it overwrote was
 * the user's account. So every account value replaced or removed is kept sealed under "<key>~old" (the last few), and when
 * the current one can't be opened the newest old one that can is put back. Those copies are for a replacement, not for
 * a goodbye: signing out or leaving on purpose goes through forgetSecret, which removes them as well.
 */
type Key = "sessionToken" | "officialClientSecret" | "officialRefreshToken" | "proxyPassword" | "socialSecret" | "moderatorToken" | "backupKey";

/** the ones that are an account: kept when replaced (a removed moderator key or proxy password is simply gone) */
const GUARDED = new Set<Key>(["sessionToken", "officialRefreshToken", "socialSecret", "backupKey"]);
const memory = new Map<Key, string>();
const path = () => join(app.getPath("userData"), "secrets.bin");
const quarantine = () => `${path()}${SECRETS_DISABLED_SUFFIX}`;

/**
 * Decided once per run, after the app is ready. "basic_text" can never be trusted, and neither can a file a previous
 * version sealed with it: that file is moved aside (never read, never overwritten in place, never deleted) so a later
 * run on a desktop that does get a keyring starts clean instead of "restoring" an unsealed session token from disk.
 */
let plan: StoragePlan | null = null;
function prepare() {
  if (plan || !app.isReady()) return;
  // Electron exposes getSelectedStorageBackend() only on Linux (#if BUILDFLAG(IS_LINUX)); calling it unconditionally
  // throws TypeError on Windows and macOS before the main window is created.
  const getLinuxBackend = (safeStorage as Partial<Pick<typeof safeStorage, "getSelectedStorageBackend">>).getSelectedStorageBackend;
  const backend = storageBackendForPlatform(process.platform, getLinuxBackend ? () => getLinuxBackend.call(safeStorage) : undefined);
  plan = planForBackend(backend, safeStorage.isEncryptionAvailable());
  if (plan === "ephemeral") {
    log("main", `secrets: no secure storage on this desktop (${backend || "unavailable"}) — secrets are kept for this run only`);
    quarantineStaleSecrets();
    quarantineStaleSession();
  } else {
    log("main", `secrets: ${backend}`);
    // old copies with no current value (a sign-out by 2.5.0 or earlier left them; see dropOrphans) go at start
    const all = load();
    if (dropOrphans(all, GUARDED)) {
      save(all);
      log("main", "secrets: copies left by an earlier sign-out removed");
    }
  }
}

/**
 * A secrets.bin a previous, less careful version may have left: it is only ever moved aside (next to itself), and only
 * after it is recognized as ours by shape — unrecognized files are left completely alone and noted in the log.
 */
function quarantineStaleSecrets() {
  let raw: string;
  try {
    raw = readFileSync(path(), "utf8");
  } catch {
    return; // nothing stored — nothing to quarantine
  }
  let ours: boolean;
  try {
    ours = looksLikeSecretsFile(JSON.parse(raw));
  } catch {
    ours = false;
  }
  if (!ours) {
    log("main", "secrets.bin exists but is not in this app's format — left untouched");
    return;
  }
  try {
    renameSync(path(), quarantine());
    log("main", "secrets.bin was sealed without secure storage — moved aside, never read (your sign-in will be asked for again)");
  } catch (err) {
    // keep the file but never read it this run; a later run tries again
    log("main", `secrets.bin could not be moved aside (${(err as Error).message}) — it will be ignored anyway`);
  }
}

/**
 * The cookie jar the SoundCloud session always used (persist:soundcloud, created before storage was conditional). In
 * an ephemeral run it is never read again — but if it is simply left there, a later run on a sealed desktop would
 * resurrect the old token without the person doing anything. Moved aside next to where Electron would keep it.
 */
function quarantineStaleSession() {
  const dir = join(app.getPath("userData"), "Partitions", "soundcloud");
  try {
    renameSync(dir, `${dir}.disabled`);
    log("main", "the stored SoundCloud web session was moved aside (no secure storage on this desktop)");
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code !== "ENOENT") log("main", `the stored SoundCloud web session could not be moved aside (${(err as Error).message}) — it will not be used this run`);
  }
}

/** True while this run is on a desktop with no secure storage: nothing is persisted, the sign-in lasts one run. */
export function secretsEphemeral(): boolean {
  prepare();
  return plan === "ephemeral";
}

const save = (all: Sealed) => {
  const target = path();
  const temporary = `${target}.tmp`;
  try {
    writeFileSync(temporary, JSON.stringify(all), { mode: 0o600 });
    // Restrict the temporary file before it becomes visible as the live secrets file.
    if (process.platform !== "win32") chmodSync(temporary, 0o600);
    renameSync(temporary, target);
  } catch (err) {
    try { rmSync(temporary, { force: true }); } catch { /* best-effort cleanup */ }
    throw err;
  }
};

function load(): Sealed {
  try {
    return JSON.parse(readFileSync(path(), "utf8")) as Sealed;
  } catch {
    return {};
  }
}

function open(sealed: string): string | null {
  try {
    return safeStorage.decryptString(Buffer.from(sealed, "base64"));
  } catch {
    return null;
  }
}

const sealing = () => {
  prepare();
  return plan === "system" && safeStorage.isEncryptionAvailable();
};

export function getSecret(key: Key): string | null {
  prepare();
  if (memory.has(key)) return memory.get(key) ?? null;
  if (!sealing()) return null;
  const all = load();
  const sealed = all[key];
  if (typeof sealed !== "string" || !sealed) return null;
  const value = open(sealed);
  if (value !== null) {
    memory.set(key, value);
    return value;
  }
  // sealed with a key this run doesn't have: an older value that opens is the one to use
  const back = restoreOld(all, key, sealed, (s) => open(s) !== null);
  if (!back) {
    log("main", `secret ${key} can't be opened (kept as it is)`);
    return null;
  }
  log("main", `secret ${key} can't be opened: an earlier one is put back`);
  save(all);
  const restored = open(back)!;
  memory.set(key, restored);
  return restored;
}

/** The stored values this run can't open (nothing is changed): a sign that it started with another encryption key. */
export function unopenedSecrets(): string[] {
  if (!sealing()) return [];
  return Object.entries(load()).flatMap(([k, v]) => (!k.includes("~") && typeof v === "string" && v && open(v) === null ? [v] : []));
}

export function setSecret(key: Key, value: string | null) {
  if (!sealing()) {
    if (value === null) memory.delete(key);
    else memory.set(key, value);
    return; // ephemeral: kept for this run, never written
  }
  const all = load();
  const was = all[key];
  if (GUARDED.has(key) && typeof was === "string" && was && open(was) !== value) keepOld(all, key, was);
  if (value === null) delete all[key];
  else all[key] = safeStorage.encryptString(value).toString("base64");
  try {
    save(all);
  } catch (err) {
    // The file keeps what it had (no space, a read-only profile, the file locked by another program), but the value is
    // not lost: it lives for this run exactly as it would on a desktop without secure storage, instead of a sign-in that
    // silently does nothing. The caller still hears about the failure.
    log("main", `secrets: ${key} could not be written (${(err as Error).message}) — kept for this run only`);
    throw err;
  } finally {
    if (value === null) memory.delete(key);
    else memory.set(key, value);
  }
}

/**
 * The person signed out or left on purpose: the value goes, and so does every earlier copy under "<key>~old".
 * setSecret(key, null) keeps the removed value there, which is right when a value is lost by accident (a refused token,
 * a server that forgot the device) but wrong here. Kept after a sign-out, those copies stay on disk when the person
 * believes they are gone. Worse, getSecret puts one back when the current value can't be opened, so the next account's
 * unreadable token would be swapped for the account they signed out of.
 */
export function forgetSecret(key: Key) {
  if (!sealing()) {
    memory.delete(key);
    return;
  }
  const all = load();
  try {
    if (forgetAll(all, key)) save(all);
  } catch (err) {
    // The file could not be rewritten, but the run must not keep answering with a value the person signed out of.
    log("main", `secrets: ${key} could not be removed from the file (${(err as Error).message}) — gone for this run`);
    throw err;
  } finally {
    memory.delete(key);
  }
}
