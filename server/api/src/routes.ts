import { createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import { createReadStream } from "node:fs";
import { open, readdir, rm, stat } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { join } from "node:path";
import { all, DATA, one, run, tx, type Row } from "./db.ts";
import { fail, HttpError, int, limit, readBody, readJson, send, text, url } from "./http.ts";
import { roomRoutes, rooms } from "./room-routes.ts";
import { themeCssProblems } from "./theme-css.ts";
import { issueBackupChallenge, verifyBackupProof } from "./backup-pow.ts";

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

export interface Ctx {
  req: IncomingMessage;
  res: ServerResponse;
  ip: string;
  params: string[];
  query: URLSearchParams;
}

// ---- devices ------------------------------------------------------------------------------------------------------

const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const CODE_CHARS = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ"; // no 0/O, 1/I

function newCode() {
  for (;;) {
    let c = "SKY-";
    for (let i = 0; i < 5; i++) c += CODE_CHARS[randomInt(CODE_CHARS.length)];
    if (!one("SELECT 1 FROM devices WHERE code = ?", c)) return c;
  }
}

const normCode = (v: unknown) => {
  const s = text(v, 16, "code").toUpperCase().replace(/\s+/g, "");
  const c = s.startsWith("SKY-") ? s : `SKY-${s}`;
  if (!/^SKY-[2-9A-HJ-NP-Z]{5}$/.test(c)) fail(400, "bad code");
  return c;
};

/** The device making the request (Authorization: Bearer <secret>); 401 without a known one. */
function me(c: Ctx): Row {
  const auth = String(c.req.headers.authorization ?? "");
  const secret = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
  if (secret.length < 20 || secret.length > 100) return fail(401, "who are you");
  const d = one("SELECT * FROM devices WHERE secret = ?", sha(secret));
  if (!d) return fail(401, "who are you");
  if (Date.now() - Number(d.seen) > MIN) run("UPDATE devices SET seen = ? WHERE id = ?", Date.now(), d.id);
  // what this app can do (an update may add to it): only words from a short list are kept
  const features = String(c.req.headers["x-sc-features"] ?? "")
    .split(",")
    .map((f) => f.trim())
    .filter((f) => f === "rooms")
    .join(",");
  if (features !== d.features) {
    run("UPDATE devices SET features = ? WHERE id = ?", features, d.id);
    d.features = features;
  }
  limit(`dev:${d.id}`, 600, MIN);
  return d;
}

/**
 * Only adding a friend may say "no one has this code": it is the one place the answer is the point, and it has its own
 * tight limit (30 an hour per device, 5 new devices an hour per address). Everywhere else an unknown code must look
 * exactly like a code that is not your friend, or those routes become a way to test codes at the general 300 a minute.
 */
function deviceByCode(code: string) {
  return one("SELECT * FROM devices WHERE code = ?", code) ?? fail(404, "no one has this code");
}
const deviceOrNull = (code: string) => one("SELECT * FROM devices WHERE code = ?", code) ?? null;

const pair = (x: number, y: number): [number, number] => (x < y ? [x, y] : [y, x]);
const bump = (...ids: number[]) => ids.forEach((id) => run("UPDATE devices SET friends_v = friends_v + 1 WHERE id = ?", id));

/** The track a message carries: only what is needed to show and open it, from SoundCloud only. */
function track(v: unknown) {
  if (!v || typeof v !== "object") return fail(400, "track missing");
  const t = v as Record<string, unknown>;
  return {
    id: int(t.id, 1, Number.MAX_SAFE_INTEGER, "track.id"),
    title: text(t.title, 300, "track.title"),
    artist: text(t.artist, 200, "track.artist"),
    artworkUrl: url(t.artworkUrl, /(^|\.)sndcdn\.com$/, "track.artworkUrl"),
    permalinkUrl: url(t.permalinkUrl, /^(www\.|m\.)?soundcloud\.com$/, "track.permalinkUrl") ?? fail(400, "track.permalinkUrl missing"),
    durationMs: int(t.durationMs, 0, 24 * HOUR, "track.durationMs"),
  };
}

async function register(c: Ctx) {
  limit(`reg:${c.ip}`, 5, HOUR);
  const body = await readJson(c.req);
  const name = text(body.name, 32, "name", false);
  const secret = randomBytes(32).toString("base64url");
  const code = newCode();
  const now = Date.now();
  run("INSERT INTO devices (code, secret, name, created, seen) VALUES (?, ?, ?, ?, ?)", code, sha(secret), name, now, now);
  send(c.res, 201, { code, secret, name });
}

function getMe(c: Ctx) {
  const d = me(c);
  send(c.res, 200, { code: d.code, name: d.name, shareNow: !!d.share_now });
}

async function putMe(c: Ctx) {
  const d = me(c);
  const body = await readJson(c.req);
  if (body.name !== undefined) run("UPDATE devices SET name = ? WHERE id = ?", text(body.name, 32, "name", false), d.id);
  if (body.shareNow !== undefined) {
    const on = body.shareNow === true;
    run("UPDATE devices SET share_now = ?, now_track = CASE WHEN ? THEN now_track ELSE NULL END, now_generation = now_generation + 1, now_seq = 0 WHERE id = ?", on ? 1 : 0, on ? 1 : 0, d.id);
  }
  if (body.name !== undefined) bumpFriendsOf(Number(d.id));
  getMe(c);
}

function startNowSession(c: Ctx) {
  const d = me(c);
  limit(`now-session:${d.id}`, 30, MIN);
  const row = one("UPDATE devices SET now_generation = now_generation + 1, now_seq = 0 WHERE id = ? AND share_now = 1 RETURNING now_generation", d.id);
  if (!row) return fail(409, "sharing is off");
  send(c.res, 200, { generation: row.now_generation });
}

async function putNow(c: Ctx) {
  const d = me(c);
  limit(`now:${d.id}`, 30, MIN);
  const body = await readJson(c.req);
  const t = body.track ? JSON.stringify(track(body.track)) : null;
  if (body.generation === undefined && body.seq === undefined) {
    // Legacy clients have no ordering information. Invalidate newer sessions so they can re-establish theirs.
    run("UPDATE devices SET now_track = ?, now_at = ?, now_generation = now_generation + 1, now_seq = 0 WHERE id = ? AND share_now = 1", t, Date.now(), d.id);
  } else {
    const generation = int(body.generation, 1, Number.MAX_SAFE_INTEGER, "generation");
    const seq = int(body.seq, 1, Number.MAX_SAFE_INTEGER, "seq");
    const current = one("SELECT share_now, now_generation FROM devices WHERE id = ?", d.id);
    if (!current || !current.share_now) return send(c.res, 204, null);
    if (current.now_generation !== generation) return fail(409, "now session expired");
    // The generation and sequence are checked at the write, not only before reading the request body.
    run("UPDATE devices SET now_track = ?, now_at = ?, now_seq = ? WHERE id = ? AND share_now = 1 AND now_generation = ? AND now_seq < ?", t, Date.now(), seq, d.id, generation, seq);
  }
  send(c.res, 204, null);
}

/** Forget this device and everything it sent or shared. */
async function deleteMe(c: Ctx) {
  const d = me(c);
  const room = rooms.roomOf(Number(d.id));
  if (room) rooms.leave(room.id, Number(d.id));
  // the workshop's files go out together, and the device row only after: a half-deleted account is worse than one
  // that is still there
  await Promise.all(all("SELECT id FROM themes WHERE author = ?", d.id).map((t) => removeThemeFiles(String(t.id))));
  const friends = all("SELECT a, b FROM friends WHERE a = ? OR b = ?", d.id, d.id).map((f) => (f.a === d.id ? Number(f.b) : Number(f.a)));
  run("DELETE FROM devices WHERE id = ?", d.id);
  bump(...friends);
  send(c.res, 204, null);
}

// ---- friends ------------------------------------------------------------------------------------------------------

function bumpFriendsOf(id: number) {
  bump(...all("SELECT a, b FROM friends WHERE a = ? OR b = ?", id, id).map((f) => (f.a === id ? Number(f.b) : Number(f.a))));
}

const LIVE_MS = 10 * MIN;

function friendsOf(d: Row) {
  const rows = all(
    `SELECT f.asked_by, f.accepted, f.created, o.id, o.code, o.name, o.share_now, o.now_track, o.now_at, o.features
       FROM friends f JOIN devices o ON o.id = CASE WHEN f.a = ? THEN f.b ELSE f.a END
      WHERE f.a = ? OR f.b = ? ORDER BY o.name COLLATE NOCASE`,
    d.id,
    d.id,
    d.id,
  );
  const live = (r: Row) => (r.share_now && r.now_track && Date.now() - Number(r.now_at) < LIVE_MS ? JSON.parse(String(r.now_track)) : null);
  return {
    v: Number(d.friends_v),
    friends: rows.filter((r) => r.accepted).map((r) => ({ code: r.code, name: r.name, since: r.created, now: live(r), rooms: String(r.features).split(",").includes("rooms") })),
    incoming: rows.filter((r) => !r.accepted && r.asked_by !== d.id).map((r) => ({ code: r.code, name: r.name, at: r.created })),
    // whom I asked shows as a code until they accept: a request mustn't reveal the name behind any code one tries
    outgoing: rows.filter((r) => !r.accepted && r.asked_by === d.id).map((r) => ({ code: r.code, name: "", at: r.created })),
  };
}

function getFriends(c: Ctx) {
  send(c.res, 200, friendsOf(me(c)));
}

/** Add by code: a request, or — if they already asked — friends at once. */
async function addFriend(c: Ctx) {
  const d = me(c);
  limit(`add:${d.id}`, 30, HOUR);
  const body = await readJson(c.req);
  const other = deviceByCode(normCode(body.code));
  if (other.id === d.id) fail(400, "that is your own code");
  const [a, b] = pair(Number(d.id), Number(other.id));
  const f = one("SELECT * FROM friends WHERE a = ? AND b = ?", a, b);
  if (!f) {
    const pending = one("SELECT COUNT(*) n FROM friends WHERE asked_by = ? AND accepted = 0", d.id);
    if (Number(pending?.n) >= 50) fail(429, "too many open requests");
    run("INSERT INTO friends (a, b, asked_by, created) VALUES (?, ?, ?, ?)", a, b, d.id, Date.now());
  } else if (!f.accepted && f.asked_by !== d.id) run("UPDATE friends SET accepted = 1 WHERE a = ? AND b = ?", a, b);
  bump(Number(d.id), Number(other.id));
  send(c.res, 200, friendsOf(one("SELECT * FROM devices WHERE id = ?", d.id)!));
}

function acceptFriend(c: Ctx) {
  const d = me(c);
  const other = deviceOrNull(normCode(c.params[0])) ?? fail(404, "no such request");
  const [a, b] = pair(Number(d.id), Number(other.id));
  const r = run("UPDATE friends SET accepted = 1 WHERE a = ? AND b = ? AND asked_by = ?", a, b, other.id);
  if (!r.changes) fail(404, "no such request");
  bump(Number(d.id), Number(other.id));
  send(c.res, 200, friendsOf(one("SELECT * FROM devices WHERE id = ?", d.id)!));
}

/** Decline, cancel or unfriend; the messages between the two go too. */
function removeFriend(c: Ctx) {
  const d = me(c);
  const other = deviceOrNull(normCode(c.params[0]));
  // nobody by that code: nothing to remove, answered like any other removal
  if (!other) return send(c.res, 200, friendsOf(d));
  const [a, b] = pair(Number(d.id), Number(other.id));
  tx(() => {
    run("DELETE FROM friends WHERE a = ? AND b = ?", a, b);
    run("DELETE FROM messages WHERE (sender = ? AND recipient = ?) OR (sender = ? AND recipient = ?)", d.id, other.id, other.id, d.id);
  });
  bump(Number(d.id), Number(other.id));
  send(c.res, 200, friendsOf(one("SELECT * FROM devices WHERE id = ?", d.id)!));
}

function friendOrFail(d: Row, code: string) {
  const notFriends = () => fail(403, `not friends with ${code}`);
  const other = deviceOrNull(code) ?? notFriends();
  const [a, b] = pair(Number(d.id), Number(other.id));
  if (!one("SELECT 1 FROM friends WHERE a = ? AND b = ? AND accepted = 1", a, b)) notFriends();
  return other;
}

// ---- messages -----------------------------------------------------------------------------------------------------

const msgOut = (m: Row, mine: boolean, code?: string) => ({
  id: m.id,
  ...(code ? { from: code } : {}),
  mine,
  track: JSON.parse(String(m.track)),
  ...(m.playlist ? { playlist: JSON.parse(String(m.playlist)) } : {}),
  sent: m.sent,
  seen: !!m.seen,
  state: m.state,
});

/** A playlist kept on the sender's computer: its name and SoundCloud track ids (the apps read the rest from SoundCloud). */
function playlist(v: unknown) {
  if (!v || typeof v !== "object") return fail(400, "playlist: { title, ids }");
  const p = v as Record<string, unknown>;
  if (!Array.isArray(p.ids) || !p.ids.length || p.ids.length > 500) fail(400, "playlist.ids: 1..500 track ids");
  return { title: text(p.title, 100, "playlist.title"), ids: [...new Set((p.ids as unknown[]).map((x) => int(x, 1, Number.MAX_SAFE_INTEGER, "playlist.ids")))] };
}

async function sendTrack(c: Ctx) {
  const d = me(c);
  const body = await readJson(c.req);
  if (!Array.isArray(body.to) || !body.to.length || body.to.length > 20) fail(400, "to: 1..20 friend codes");
  const to = [...new Set((body.to as unknown[]).map(normCode))].map((code) => friendOrFail(d, code));
  limit(`send:${d.id}`, 200, HOUR);
  const t = JSON.stringify(track(body.track));
  const pl = body.playlist === undefined ? null : JSON.stringify(playlist(body.playlist));
  const now = Date.now();
  const ids = tx(() => to.map((o) => Number(run("INSERT INTO messages (sender, recipient, track, playlist, sent) VALUES (?, ?, ?, ?, ?)", d.id, o.id, t, pl, now).lastInsertRowid)));
  send(c.res, 201, { ids });
}

/**
 * What changed since the last poll: new tracks sent to me (after message id `since`), unread counts per friend, what
 * friends are playing, and the friend list itself when its version moved past `v`.
 */
function updates(c: Ctx) {
  const d = me(c);
  const since = Math.max(0, Number(c.query.get("since") ?? 0) || 0);
  const v = Number(c.query.get("v") ?? -1);
  const messages = all(
    "SELECT m.*, s.code FROM messages m JOIN devices s ON s.id = m.sender WHERE m.recipient = ? AND m.id > ? ORDER BY m.id LIMIT 200",
    d.id,
    since,
  ).map((m) => msgOut(m, false, String(m.code)));
  const unread = Object.fromEntries(
    all("SELECT s.code, COUNT(*) n FROM messages m JOIN devices s ON s.id = m.sender WHERE m.recipient = ? AND m.seen = 0 GROUP BY s.code", d.id).map((r) => [r.code, r.n]),
  );
  // states my friends set on what I sent (heard / liked / queued) change too: the newest few
  const states = all("SELECT id, state FROM messages WHERE sender = ? AND state != '' ORDER BY id DESC LIMIT 200", d.id);
  const f = friendsOf(d);
  // invitations to listening rooms (a field older apps don't read)
  const names = new Map(f.friends.map((x) => [x.code, x.name]));
  const invites = rooms.invitesFor(Number(d.id)).map((i) => ({ ...i, name: names.get(i.by) ?? "" }));
  send(c.res, 200, {
    messages,
    invites,
    unread,
    states: Object.fromEntries(states.map((s) => [s.id, s.state])),
    now: Object.fromEntries(f.friends.filter((x) => x.now).map((x) => [x.code, x.now])),
    ...(v !== f.v ? { friends: f } : {}),
  });
}

/** The newest tracks friends sent me, across friends (the home screen). */
function recent(c: Ctx) {
  const d = me(c);
  const rows = all("SELECT m.*, s.code FROM messages m JOIN devices s ON s.id = m.sender WHERE m.recipient = ? ORDER BY m.id DESC LIMIT 20", d.id);
  send(c.res, 200, { messages: rows.map((m) => msgOut(m, false, String(m.code))) });
}

function chat(c: Ctx) {
  const d = me(c);
  const other = friendOrFail(d, normCode(c.params[0]));
  const before = Number(c.query.get("before") ?? 0) || Number.MAX_SAFE_INTEGER;
  const rows = all(
    `SELECT * FROM messages WHERE ((sender = ? AND recipient = ?) OR (sender = ? AND recipient = ?)) AND id < ?
      ORDER BY id DESC LIMIT 60`,
    d.id,
    other.id,
    other.id,
    d.id,
    before,
  );
  send(c.res, 200, { messages: rows.reverse().map((m) => msgOut(m, m.sender === d.id)) });
}

function chatSeen(c: Ctx) {
  const d = me(c);
  const other = deviceOrNull(normCode(c.params[0]));
  if (other) run("UPDATE messages SET seen = 1 WHERE recipient = ? AND sender = ? AND seen = 0", d.id, other.id);
  send(c.res, 204, null);
}

async function messageState(c: Ctx) {
  const d = me(c);
  const body = await readJson(c.req);
  const state = String(body.state ?? "");
  if (!["heard", "liked", "queued", "saved"].includes(state)) fail(400, "state: heard | liked | queued | saved");
  if (!one("SELECT 1 FROM messages WHERE id = ? AND recipient = ?", Number(c.params[0]), d.id)) fail(404, "no such message");
  // a playlist kept stays "saved" when it is played afterwards
  run("UPDATE messages SET state = ? WHERE id = ? AND recipient = ? AND NOT (state = 'saved' AND ? = 'heard')", state, Number(c.params[0]), d.id, state);
  send(c.res, 204, null);
}

// ---- what Moonwave is playing ------------------------------------------------------------------------------------

/**
 * An app played a track for a while (Settings → Messenger → "Share what I play, anonymously", on by default): its
 * SoundCloud id, nothing else — no device, no address kept (the address only meets the rate limit, in memory).
 */
async function listened(c: Ctx) {
  limit(`listen:${c.ip}`, 60, HOUR);
  const body = await readJson(c.req, 256);
  const id = int(body.id, 1, Number.MAX_SAFE_INTEGER, "id");
  const now = Date.now();
  const hour = Math.floor(now / HOUR) * HOUR;
  tx(() => {
    run(`INSERT INTO listening (track_id, at, plays) VALUES (?, ?, 1)
         ON CONFLICT(track_id) DO UPDATE SET at = excluded.at`, id, now);
    // Cap the number of distinct counters even when requests come from many addresses.
    run(`INSERT INTO listening_buckets (track_id, at, plays)
         SELECT ?, ?, 1 WHERE EXISTS (SELECT 1 FROM listening_buckets WHERE track_id = ? AND at = ?)
           OR (SELECT COUNT(*) FROM listening_buckets) < 100000
         ON CONFLICT(track_id, at) DO UPDATE SET plays = plays + 1`, id, hour, id, hour);
  });
  if (Math.random() < 0.01) run("DELETE FROM listening WHERE at < ?", now - 7 * DAY);
  listeningCache = null;
  send(c.res, 204, null);
}

// Retain the partly overlapping hour, plus at most one cleanup interval during normal operation.
setInterval(() => {
  try { run("DELETE FROM listening_buckets WHERE at < ?", Math.floor((Date.now() - DAY) / HOUR) * HOUR); }
  catch (e) { console.error("listening cleanup:", e); }
}, HOUR).unref();

let listeningCache: { at: number; body: unknown } | null = null;

/** The latest tracks played in Moonwave (the last two days), newest first. */
function listening(c: Ctx) {
  if (!listeningCache || Date.now() - listeningCache.at > 30_000) {
    const now = Date.now();
    const rows = all(`SELECT l.track_id, l.at,
      (SELECT COALESCE(SUM(e.plays), 0) FROM listening_buckets e WHERE e.track_id = l.track_id AND e.at >= ?) AS plays
      FROM listening l WHERE l.at > ? ORDER BY l.at DESC LIMIT 30`, Math.floor((now - DAY) / HOUR) * HOUR, now - 2 * DAY);
    listeningCache = { at: Date.now(), body: { tracks: rows.map((r) => ({ id: r.track_id, at: r.at, plays: r.plays })) } };
  }
  send(c.res, 200, listeningCache.body, { "cache-control": "public, max-age=30" });
}

// ---- the user counter ---------------------------------------------------------------------------------------------

/**
 * The stats look back 30 days at most; older rows would only add up, day by day, to when each install was running —
 * a usage history nobody agreed to. A few days over 30 so a month's count is never cut short.
 */
const PINGS_KEEP_DAYS = 35;
const prunePings = () => run("DELETE FROM pings WHERE day < ?", new Date(Date.now() - PINGS_KEEP_DAYS * DAY).toISOString().slice(0, 10));
prunePings();
setInterval(prunePings, DAY).unref();

async function ping(c: Ctx) {
  limit(`ping:${c.ip}`, 20, HOUR);
  const body = await readJson(c.req, 1024);
  const install = text(body.install, 64, "install");
  if (!/^[a-zA-Z0-9-]{8,64}$/.test(install)) fail(400, "bad install id");
  const version = text(body.version, 24, "version");
  if (!/^[0-9a-z.+-]+$/i.test(version)) fail(400, "bad version");
  run("INSERT OR REPLACE INTO pings (day, install, version) VALUES (?, ?, ?)", new Date().toISOString().slice(0, 10), install, version);
  send(c.res, 204, null);
}

// ---- online now ---------------------------------------------------------------------------------------------------

/** an app counts as running for this long after its last "still on" (it sends one every 5 minutes) */
const ONLINE_MS = 6 * MIN;
/** install id → when it last said it's on; in memory only (a restart starts the count over) */
const lastOn = new Map<string, number>();

export function onlineNow(now = Date.now()) {
  let n = 0;
  for (const [install, at] of lastOn) {
    if (now - at <= ONLINE_MS) n++;
    else lastOn.delete(install);
  }
  return n;
}

/** Once a minute: how many are on now goes into the hour's peak and average. */
export function sampleOnline(now = Date.now()) {
  const n = onlineNow(now);
  const hour = new Date(now).toISOString().slice(0, 13);
  run("INSERT INTO online (hour, peak, total, samples) VALUES (?, ?, ?, 1) ON CONFLICT(hour) DO UPDATE SET peak = MAX(peak, excluded.peak), total = total + excluded.total, samples = samples + 1", hour, n, n);
}
setInterval(() => sampleOnline(), MIN).unref();

/** An app's "still on" (every 5 minutes while it runs, when the user lets it be counted): the same random install id as the daily ping. */
async function stillOn(c: Ctx) {
  limit(`online:${c.ip}`, 60, HOUR);
  const body = await readJson(c.req, 512);
  const install = text(body.install, 64, "install");
  if (!/^[a-zA-Z0-9-]{8,64}$/.test(install)) fail(400, "bad install id");
  if (lastOn.size < 100_000 || lastOn.has(install)) lastOn.set(install, Date.now());
  send(c.res, 204, null);
}

// ---- backups ------------------------------------------------------------------------------------------------------

const BACKUP_MAX = 4 * 1024 * 1024;
const BACKUP_QUOTA = 1024 * 1024 * 1024;
/** copies nobody updated for half a year go */
const BACKUP_KEEP = 183 * DAY;
const backupInt = (name: string, fallback: number, min: number, max: number) => {
  const n = Number(process.env[name]);
  return process.env[name] !== undefined && Number.isInteger(n) && n >= min && n <= max ? n : fallback;
};
const backupPolicy = () => {
  const quota = backupInt("BACKUP_QUOTA", BACKUP_QUOTA, 1024, 100 * 1024 * 1024 * 1024);
  return {
    quota,
    newQuota: backupInt("BACKUP_NEW_QUOTA", Math.floor(quota * 0.85), 0, quota),
    maxSlots: backupInt("BACKUP_MAX_SLOTS", 20_000, 1, 10_000_000),
    hour: backupInt("BACKUP_NEW_GLOBAL_HOUR", 200, 1, 1_000_000),
    day: backupInt("BACKUP_NEW_GLOBAL_DAY", 1_000, 1, 10_000_000),
    bytes: backupInt("BACKUP_NEW_BYTES_GLOBAL_DAY", 128 * 1024 * 1024, 1024, quota),
    perIp: backupInt("BACKUP_NEW_PER_IP_DAY", 15, 1, 10_000),
    perDevice: backupInt("BACKUP_NEW_PER_DEVICE_DAY", 3, 1, 1_000),
    legacyDay: backupInt("BACKUP_LEGACY_NEW_GLOBAL_DAY", 50, 0, 100_000),
    legacyBytes: backupInt("BACKUP_LEGACY_NEW_BYTES_DAY", 16 * 1024 * 1024, 0, quota),
    legacyIp: backupInt("BACKUP_LEGACY_NEW_PER_IP_DAY", 2, 0, 1_000),
    powBits: backupInt("BACKUP_POW_BITS", 18, 1, 24),
  };
}
const backupMode = () => process.env.BACKUP_CREATE_MODE === "enforce" ? "enforce" : "compat";
const backupIpKey = randomBytes(32);
const backupIpHash = (ip: string) => createHmac("sha256", backupIpKey).update(ip).digest("hex");
setInterval(() => {
  run("DELETE FROM backups WHERE updated < ?", Date.now() - BACKUP_KEEP);
  run("DELETE FROM backup_create_events WHERE created < ?", Date.now() - DAY);
  run("DELETE FROM backup_pow_spent WHERE expires < ?", Date.now());
}, DAY).unref();

async function backupChallenge(c: Ctx) {
  const body = await readJson(c.req);
  const id = text(body.id, 64, "id");
  if (!/^[0-9a-f]{64}$/.test(id)) fail(400, "bad backup id");
  if (one("SELECT 1 FROM backups WHERE id = ?", id)) return fail(409, "backup already exists");
  limit(`backup-challenge:${c.ip}`, 30, HOUR);
  const policy = backupPolicy();
  const recent = Number(one("SELECT COUNT(*) AS n FROM backup_create_events WHERE created >= ? AND legacy = 0", Date.now() - HOUR)?.n ?? 0);
  const ratio = recent / policy.hour;
  const difficulty = Math.min(24, policy.powBits + (ratio >= 0.75 ? 3 : ratio >= 0.5 ? 2 : ratio >= 0.25 ? 1 : 0));
  send(c.res, 200, issueBackupChallenge(id, Date.now(), difficulty));
}

/** A sealed copy, put by the app holding its transfer key; the first put names it, later ones must bring the same write token. */
async function putBackup(c: Ctx) {
  const id = c.params[0]!;
  const token = String(c.req.headers["x-backup-write"] ?? "");
  if (!/^[0-9a-f]{64}$/.test(token)) fail(401, "write token missing");
  limit(`backup-put:${c.ip}`, 60, HOUR);
  const policy = backupPolicy();
  const was = one("SELECT write_hash FROM backups WHERE id = ?", id);
  if (was && was.write_hash !== sha(token)) fail(403, "not your backup");
  let proof: ReturnType<typeof verifyBackupProof> = null;
  let legacy = false;
  let backupDeviceId: number | null = null;
  const ipHash = backupIpHash(c.ip);
  if (!was) {
    const challenge = String(c.req.headers["x-backup-pow-challenge"] ?? "");
    const nonce = String(c.req.headers["x-backup-pow"] ?? "");
    proof = challenge && nonce ? verifyBackupProof(id, challenge, nonce) : null;
    if (!proof && backupMode() === "enforce") return send(c.res, 428, { error: "backup proof required" });
    legacy = !proof;
    limit(`backup-new:${c.ip}`, legacy ? policy.legacyIp : policy.perIp, DAY);
    const auth = String(c.req.headers.authorization ?? "");
    const bearer = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
    const device = bearer.length >= 20 && bearer.length <= 100 ? one("SELECT id FROM devices WHERE secret = ?", sha(bearer)) : undefined;
    if (device && proof) {
      backupDeviceId = Number(device.id);
      limit(`backup-new-device:${backupDeviceId}`, 3, DAY);
    }
  }
  const data = await readBody(c.req, BACKUP_MAX);
  if (data.length < 32 || data.subarray(0, 4).toString() !== "SCB1") fail(400, "not a backup");
  // All admission, quota checks and the write happen synchronously under one SQLite transaction.
  tx(() => {
    const current = one("SELECT write_hash, length(data) AS size FROM backups WHERE id = ?", id);
    if (current && current.write_hash !== sha(token)) fail(403, "not your backup");
    const priorSize = Number(current?.size ?? 0);
    const used = Number(one("SELECT COALESCE(SUM(length(data)), 0) AS size FROM backups")?.size ?? 0);
    const slots = Number(one("SELECT COUNT(*) AS n FROM backups")?.n ?? 0);
    const isNew = !current;
    if (used - priorSize + data.length > policy.quota) fail(507, "backup storage quota reached");
    if (isNew && (slots >= policy.maxSlots || used + data.length > policy.newQuota)) fail(507, "new backup quota reached");
    if (isNew) {
      const now = Date.now();
      const sinceHour = now - HOUR, sinceDay = now - DAY;
      const legacyWhere = legacy ? " AND legacy = 1" : " AND legacy = 0";
      const counts = one(`SELECT SUM(CASE WHEN created >= ? THEN 1 ELSE 0 END) AS hour_count, SUM(CASE WHEN created >= ? THEN 1 ELSE 0 END) AS day_count, SUM(CASE WHEN created >= ? THEN bytes ELSE 0 END) AS day_bytes FROM backup_create_events WHERE 1=1${legacyWhere}`, sinceHour, sinceDay, sinceDay);
      const hourCount = Number(counts?.hour_count ?? 0), dayCount = Number(counts?.day_count ?? 0), dayBytes = Number(counts?.day_bytes ?? 0);
      const maxHour = legacy ? Math.min(policy.legacyDay, 10) : policy.hour;
      const maxDay = legacy ? policy.legacyDay : policy.day;
      const maxBytes = legacy ? policy.legacyBytes : policy.bytes;
      if (hourCount >= maxHour || dayCount >= maxDay || dayBytes + data.length > maxBytes) fail(429, "backup creation budget reached");
      const ipCount = Number(one("SELECT COUNT(*) AS n FROM backup_create_events WHERE created >= ? AND ip_hash = ? AND legacy = ?", sinceDay, ipHash, legacy ? 1 : 0)?.n ?? 0);
      if (ipCount >= (legacy ? policy.legacyIp : policy.perIp)) fail(429, "backup address creation budget reached");
      if (backupDeviceId !== null) {
        const deviceCount = Number(one("SELECT COUNT(*) AS n FROM backup_create_events WHERE created >= ? AND device_id = ? AND legacy = 0", sinceDay, backupDeviceId)?.n ?? 0);
        if (deviceCount >= policy.perDevice) fail(429, "backup device creation budget reached");
      }
      if (proof) {
        if (one("SELECT 1 FROM backup_pow_spent WHERE nonce_key = ?", proof.nonceKey)) fail(409, "backup proof already used");
        run("INSERT INTO backup_pow_spent (nonce_key, expires) VALUES (?, ?)", proof.nonceKey, proof.expires);
      }
      run("INSERT INTO backup_create_events (created, ip_hash, device_id, legacy, bytes) VALUES (?, ?, ?, ?, ?)", now, ipHash, backupDeviceId, legacy ? 1 : 0, data.length);
    }
    run("INSERT INTO backups (id, write_hash, data, updated) VALUES (?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data, updated = excluded.updated", id, sha(token), data, Date.now());
  });
  send(c.res, 204, null);
}

/** The sealed copy to whoever names it (the name is a hash of a key nobody else has). */
function getBackup(c: Ctx) {
  limit(`backup-get:${c.ip}`, 30, HOUR);
  const r = one("SELECT data FROM backups WHERE id = ?", c.params[0]!);
  if (!r) return fail(404, "no backup");
  const data = Buffer.from(r.data as Uint8Array);
  c.res.writeHead(200, { "content-type": "application/octet-stream", "content-length": data.length, "cache-control": "no-store" });
  c.res.end(data);
}

let statsCache: { at: number; body: unknown } | null = null;

function stats(c: Ctx) {
  if (!statsCache || Date.now() - statsCache.at > 5 * MIN) {
    const day = (n: number) => new Date(Date.now() - n * DAY).toISOString().slice(0, 10);
    const count = (from: string) => Number(one("SELECT COUNT(DISTINCT install) n FROM pings WHERE day >= ?", from)?.n ?? 0);
    statsCache = {
      at: Date.now(),
      body: {
        today: count(day(0)),
        week: count(day(6)),
        month: count(day(29)),
        versions: all("SELECT version, COUNT(*) n FROM pings WHERE day = ? GROUP BY version ORDER BY n DESC LIMIT 10", day(0)),
        themes: Number(one("SELECT COUNT(*) n FROM themes WHERE published = 1 AND hidden = 0")?.n ?? 0),
        online: onlineNow(),
        onlinePeakToday: Number(one("SELECT MAX(peak) n FROM online WHERE hour >= ?", day(0))?.n ?? 0),
      },
    };
  }
  send(c.res, 200, statsCache.body, { "cache-control": "public, max-age=300" });
}

// ---- the workshop -------------------------------------------------------------------------------------------------

/** The appearance a theme sets: the same knobs as Settings → Appearance (per-machine ones like "lite" left out). */
function look(v: unknown) {
  if (!v || typeof v !== "object") return fail(400, "look missing");
  const l = v as Record<string, unknown>;
  const pick = <T extends string>(x: unknown, ok: readonly T[], field: string): T => (ok.includes(x as T) ? (x as T) : fail(400, `look.${field} bad`));
  const colour = (x: unknown, field: string) => (x === undefined || x === "" ? "" : typeof x === "string" && /^#[0-9a-f]{6}$/i.test(x) ? x : fail(400, `look.${field} bad`));
  return {
    design: pick(l.design, ["studio", "og"] as const, "design"),
    bg: pick(l.bg, ["liquid", "cover", "file", "none"] as const, "bg"),
    bgBlur: int(l.bgBlur, 0, 40, "look.bgBlur"),
    bgDim: int(l.bgDim, 0, 100, "look.bgDim"),
    bgReact: int(l.bgReact, 0, 100, "look.bgReact"),
    panelOpacity: int(l.panelOpacity, 10, 100, "look.panelOpacity"),
    panelBlur: int(l.panelBlur, 0, 60, "look.panelBlur"),
    neutralBg: l.neutralBg === true,
    accent: colour(l.accent, "accent"),
    surface: colour(l.surface, "surface"),
  };
}

/**
 * A theme's own CSS, checked with the same sanitiser the app uses (theme-css.ts, an exact copy of
 * src/shared/themeCss.ts): a white list of properties and values, scoped selectors, only @media and @keyframes.
 * A new publication with anything the sanitiser would drop is refused with the reasons, so authors see what is wrong
 * before other people install their theme; themes published before this check keep working, because the app sanitises
 * whatever arrives before it applies it.
 */
export function checkCss(v: unknown): string {
  if (v === undefined || v === null || v === "") return "";
  if (typeof v !== "string") return fail(400, "css must be text");
  const problems = themeCssProblems(v);
  if (problems.length) return fail(400, `css: ${problems.slice(0, 3).join("; ")}${problems.length > 3 ? ` (and ${problems.length - 3} more)` : ""}`);
  return v;
}

const THEME_PAGE = 24;
const themeOut = (t: Row, extra: Record<string, unknown> = {}) => ({
  id: t.id,
  name: t.name,
  description: t.description,
  author: t.author_name ?? "",
  likes: t.likes,
  installs: t.installs,
  created: t.created,
  background: t.bg ? String(t.bg_type) : "",
  ...extra,
});

function optionalMe(c: Ctx): Row | null {
  const auth = String(c.req.headers.authorization ?? "");
  if (!auth || auth.startsWith("Admin ")) return null;
  try { return me(c); } catch (e) {
    if (e instanceof HttpError && e.status === 401) return null;
    throw e;
  }
}

function listThemes(c: Ctx) {
  const d = optionalMe(c);
  const sort = c.query.get("sort") === "top" ? "t.likes DESC, t.created DESC" : "t.created DESC";
  const page = Math.max(0, Math.min(200, Number(c.query.get("page") ?? 0) || 0));
  const mine = c.query.get("mine") === "1" && d;
  const q = (c.query.get("q") ?? "").slice(0, 40).replace(/[%_]/g, "");
  const rows = all(
    `SELECT t.*, a.name author_name FROM themes t JOIN devices a ON a.id = t.author
      WHERE ${mine ? "t.author = ?" : "t.published = 1 AND t.hidden = 0 AND ? = ?"} AND t.name LIKE ?
      ORDER BY ${sort} LIMIT ? OFFSET ?`,
    ...(mine ? [d.id] : [1, 1]),
    `%${q}%`,
    THEME_PAGE + 1,
    page * THEME_PAGE,
  );
  const liked = new Set(d ? all("SELECT theme FROM theme_votes WHERE device = ? AND kind = 'like'", d.id).map((r) => r.theme) : []);
  send(c.res, 200, {
    themes: rows.slice(0, THEME_PAGE).map((t) => themeOut(t, { liked: liked.has(t.id), ...(mine ? { published: !!t.published, hidden: !!t.hidden } : {}) })),
    more: rows.length > THEME_PAGE,
  });
}

function themeRow(id: string) {
  if (!/^[a-zA-Z0-9_-]{10}$/.test(id)) fail(404, "no such theme");
  return one("SELECT t.*, a.name author_name FROM themes t JOIN devices a ON a.id = t.author WHERE t.id = ?", id) ?? fail(404, "no such theme");
}

function getTheme(c: Ctx) {
  const t = themeRow(c.params[0]!);
  const d = optionalMe(c);
  if ((!t.published || t.hidden) && t.author !== d?.id && !isAdmin(c)) fail(404, "no such theme");
  const liked = d ? !!one("SELECT 1 FROM theme_votes WHERE theme = ? AND device = ? AND kind = 'like'", t.id, d.id) : false;
  send(c.res, 200, themeOut(t, { look: JSON.parse(String(t.look)), css: t.css, mine: t.author === d?.id, liked }));
}

async function createTheme(c: Ctx) {
  const d = me(c);
  limit(`theme:${d.id}`, 10, DAY);
  const body = await readJson(c.req, 64 * 1024);
  // Check after reading the body: no await between the count and insert, even for concurrent requests.
  if (Number(one("SELECT COUNT(*) AS n FROM themes WHERE author = ?", d.id)?.n) >= 30) fail(409, "theme limit reached");
  const id = randomBytes(8).toString("base64url").slice(0, 10);
  run(
    "INSERT INTO themes (id, author, name, description, look, css, created, draft_updated) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    id,
    d.id,
    text(body.name, 40, "name"),
    text(body.description, 300, "description", false),
    JSON.stringify(look(body.look)),
    checkCss(body.css),
    Date.now(),
    Date.now(),
  );
  send(c.res, 201, { id });
}

/** Files the workshop keeps: the type from the first bytes, not from what the client says. */
function sniff(b: Buffer): string | null {
  const hex = b.subarray(0, 12).toString("hex");
  if (hex.startsWith("89504e47")) return "image/png";
  if (hex.startsWith("ffd8ff")) return "image/jpeg";
  if (hex.startsWith("47494638")) return "image/gif";
  if (hex.startsWith("52494646") && b.subarray(8, 12).toString() === "WEBP") return "image/webp";
  if (b.subarray(4, 8).toString() === "ftyp") return "video/mp4";
  if (hex.startsWith("1a45dfa3")) return "video/webm";
  return null;
}
const EXT: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/webp": "webp", "video/mp4": "mp4", "video/webm": "webm" };

// A process-wide queue covers the quota check, write, row update and cleanup together. Count actual files,
// including orphaned files left by a crash; never subtract the old file before the replacement is on disk.
// Deployments must run a single API writer for this data directory (as in the supplied compose setup).
const THEME_QUOTA = 1024 * 1024 * 1024;
let themeWrites: Promise<void> = Promise.resolve();
async function withThemeWrite<T>(work: () => Promise<T>): Promise<T> {
  const previous = themeWrites;
  let release!: () => void;
  themeWrites = new Promise<void>((resolve) => { release = resolve; });
  await previous;
  try { return await work(); } finally { release(); }
}
async function checkThemeQuota(bytes: number) {
  const dir = join(DATA, "themes");
  let used = 0;
  for (const name of await readdir(dir)) {
    try { used += (await stat(join(dir, name))).size; }
    catch (e) { if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e; }
  }
  if (used + bytes > THEME_QUOTA) fail(507, "theme storage quota reached");
}

/** Authenticate before waiting, then recheck the row and mark activity under the same lock as cleanup. */
async function beginThemeUpload(c: Ctx): Promise<Row[string]> {
  const device = me(c);
  return withThemeWrite(async () => {
    const theme = themeRow(c.params[0]!);
    if (theme.author !== device.id) fail(403, "not your theme");
    run("UPDATE themes SET draft_updated = ? WHERE id = ? AND published = 0", Date.now(), theme.id);
    return theme.author;
  });
}

async function putBackground(c: Ctx) {
  const owner = await beginThemeUpload(c);
  const body = await readBody(c.req, 25 * 1024 * 1024);
  const type = sniff(body) ?? fail(415, "png, jpeg, gif, webp, mp4 or webm only");
  await saveThemeFile(c, body, type, "bg", owner);
}

/** The preview is the last step of making a theme: with it the theme shows in the workshop. */
async function putPreview(c: Ctx) {
  const owner = await beginThemeUpload(c);
  const body = await readBody(c.req, 1.5 * 1024 * 1024);
  const type = sniff(body);
  if (!type?.startsWith("image/") || type === "image/gif") fail(415, "png, jpeg or webp only");
  await saveThemeFile(c, body, type!, "preview", owner);
}

async function saveThemeFile(c: Ctx, body: Buffer, type: string, which: "bg" | "preview", owner: Row[string]) {
  await withThemeWrite(async () => {
    const t = themeRow(c.params[0]!); // recheck ownership/existence after waiting for other writers
    if (t.author !== owner) fail(403, "not your theme");
    await checkThemeQuota(body.length);
    const old = t[which] ? String(t[which]) : "";
    const name = `${t.id}-${which === "bg" ? "bg" : "pv"}-${randomBytes(12).toString("hex")}.${EXT[type]}`;
    const path = join(DATA, "themes", name);
    const file = await open(path, "wx");
    try {
      try { await file.writeFile(body); } finally { await file.close(); }
      if (which === "bg") run("UPDATE themes SET bg = ?, bg_type = ? WHERE id = ?", name, type, t.id);
      else run("UPDATE themes SET preview = ?, published = 1 WHERE id = ?", name, t.id);
    } catch (e) {
      await safeUnlink(name);
      throw e;
    }
    if (old) await safeUnlink(old);
  });
  send(c.res, 204, null);
}

async function themeFile(c: Ctx, which: "bg" | "preview") {
  const t = themeRow(c.params[0]!);
  if ((!t.published || t.hidden) && !isAdmin(c)) fail(404, "no such theme");
  const name = String(t[which] ?? "");
  if (!name) fail(404, "none");
  const path = join(DATA, "themes", name);
  let size = 0;
  try {
    size = (await stat(path)).size;
  } catch {
    fail(404, "none");
  }
  const type = which === "bg" ? String(t.bg_type) : `image/${name.split(".").pop() === "jpg" ? "jpeg" : name.split(".").pop()}`;
  c.res.writeHead(200, {
    "content-type": type,
    "content-length": String(size),
    // the file name changes with every upload, so the old one can be cached for good
    "cache-control": "public, max-age=31536000, immutable",
    "x-content-type-options": "nosniff",
    "content-security-policy": "default-src 'none'",
  });
  // a read that fails halfway (the file removed under it, the disk busy) drops this connection instead of the server:
  // the headers are out, so there is no answer left to give
  createReadStream(path).on("error", () => c.res.destroy()).pipe(c.res);
}

async function vote(c: Ctx, kind: "like" | "install" | "report") {
  const d = me(c);
  limit(`vote:${d.id}`, 120, HOUR);
  const t = themeRow(c.params[0]!);
  if (!t.published || t.hidden) fail(404, "no such theme");
  const had = !!one("SELECT 1 FROM theme_votes WHERE theme = ? AND device = ? AND kind = ?", t.id, d.id, kind);
  // the body is always read: like/install send nothing useful, but an unread body tears the keep-alive connection
  const body = await readJson(c.req);
  const reason = kind === "report" ? text(body.reason, 300, "reason", false) : "";
  tx(() => {
    if (kind === "like" && had) {
      run("DELETE FROM theme_votes WHERE theme = ? AND device = ? AND kind = 'like'", t.id, d.id);
      run("UPDATE themes SET likes = likes - 1 WHERE id = ?", t.id);
    } else if (!had) {
      run("INSERT INTO theme_votes (theme, device, kind, reason, created) VALUES (?, ?, ?, ?, ?)", t.id, d.id, kind, reason, Date.now());
      const col = kind === "like" ? "likes" : kind === "install" ? "installs" : "reports";
      run(`UPDATE themes SET ${col} = ${col} + 1 WHERE id = ?`, t.id);
      // three reports take it down until a moderator looks
      if (kind === "report") run("UPDATE themes SET hidden = 1 WHERE id = ? AND reports >= 3", t.id);
    }
  });
  const now = one("SELECT likes, installs FROM themes WHERE id = ?", t.id)!;
  send(c.res, 200, { likes: now.likes, installs: now.installs, liked: kind === "like" ? !had : undefined });
}

/**
 * Everything the workshop writes to disk goes through the promises API: a background may be 25 MB, and a synchronous
 * write or stat would keep the one thread that answers every request busy for as long as the disk takes.
 */
async function safeUnlink(name: string): Promise<void> {
  try {
    // force: a file that is already gone is what this wanted anyway
    await rm(join(DATA, "themes", name), { force: true });
  } catch {
    /* not ours to remove, or the disk said no: the row is gone either way, and nobody may be kept waiting for it */
  }
}

async function removeThemeFiles(id: string): Promise<void> {
  const t = one("SELECT bg, preview FROM themes WHERE id = ?", id);
  const files = [t?.bg ? String(t.bg) : "", t?.preview ? String(t.preview) : ""].filter(Boolean);
  await Promise.all(files.map((f) => safeUnlink(f)));
}

/** Expire abandoned drafts, never published themes. Shared lock prevents races with uploads. */
export async function pruneThemeDrafts(now = Date.now()): Promise<void> {
  await withThemeWrite(async () => {
    const cutoff = now - 48 * HOUR;
    const drafts = all("SELECT id FROM themes WHERE published = 0 AND draft_updated < ?", cutoff);
    for (const draft of drafts) {
      // Atomically claim the still-inactive draft before touching its files. Persist names for retries after a crash
      // or a disk error; a no-longer-eligible row yields no files to remove.
      tx(() => {
        const removed = one("DELETE FROM themes WHERE id = ? AND published = 0 AND draft_updated < ? RETURNING bg, preview", draft.id, cutoff);
        if (!removed) return;
        for (const name of [removed.bg, removed.preview]) {
          if (name) run("INSERT OR IGNORE INTO theme_cleanup_files (name) VALUES (?)", String(name));
        }
      });
    }
    for (const file of all("SELECT name FROM theme_cleanup_files")) {
      try {
        await rm(join(DATA, "themes", String(file.name)), { force: true });
        run("DELETE FROM theme_cleanup_files WHERE name = ?", file.name);
      } catch (e) { console.error("theme draft cleanup:", e); }
    }
  });
}
setInterval(() => void pruneThemeDrafts().catch((e: unknown) => console.error("theme draft cleanup:", e)), HOUR).unref();

async function deleteTheme(c: Ctx) {
  const t = themeRow(c.params[0]!);
  if (!isAdmin(c) && t.author !== me(c).id) fail(403, "not your theme");
  await withThemeWrite(async () => {
    await removeThemeFiles(String(t.id));
    run("DELETE FROM themes WHERE id = ?", t.id);
  });
  send(c.res, 204, null);
}

// ---- lyrics people made -------------------------------------------------------------------------------------------

/** Timed lyrics from an app: line breaks kept, other control characters dropped; at least two timed lines. */
function lrcText(v: unknown): string {
  if (typeof v !== "string") return fail(400, "lrc must be text");
  // eslint-disable-next-line no-control-regex
  const s = v.replace(/\r\n?/g, "\n").replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, " ").trim();
  if (s.length > 30_000) fail(400, "lrc too long");
  if ((s.match(/^\s*\[\d{1,2}:\d{2}(?:[.:]\d{1,3})?\]/gm) ?? []).length < 2) fail(400, "lrc: at least two timed lines");
  return s;
}

/** Someone's timed lyrics for a track, waiting for the moderator; a newer one from them replaces their waiting one. */
async function suggestLyrics(c: Ctx) {
  const d = me(c);
  limit(`lyrics:${d.id}`, 20, DAY);
  const body = await readJson(c.req, 128 * 1024);
  const trackId = int(body.track, 1, Number.MAX_SAFE_INTEGER, "track");
  const title = text(body.title, 300, "title");
  const artist = text(body.artist, 200, "artist");
  const duration = int(body.durationMs ?? 0, 0, 24 * HOUR, "durationMs");
  const lrc = lrcText(body.lrc);
  const id = tx(() => {
    run("DELETE FROM lyrics WHERE track = ? AND author = ? AND status = 'pending'", trackId, d.id);
    return Number(run("INSERT INTO lyrics (track, author, author_name, title, artist, duration, lrc, created) VALUES (?, ?, ?, ?, ?, ?, ?, ?)", trackId, d.id, d.name, title, artist, duration, lrc, Date.now()).lastInsertRowid);
  });
  send(c.res, 201, { id, status: "pending" });
}

/** What became of my latest lyrics for a track: pending | approved | rejected | replaced, or "" (none sent). */
function myLyrics(c: Ctx) {
  const d = me(c);
  const r = one("SELECT status FROM lyrics WHERE track = ? AND author = ? ORDER BY id DESC LIMIT 1", int(Number(c.query.get("track")), 1, Number.MAX_SAFE_INTEGER, "track"), d.id);
  send(c.res, 200, { status: r?.status ?? "" });
}

/** The approved lyrics of a track, for every app: the words and the name of who made them. */
function trackLyrics(c: Ctx) {
  limit(`lyrics-get:${c.ip}`, 1200, HOUR);
  const r = one(
    "SELECT l.lrc, COALESCE(d.name, l.author_name) by_name FROM lyrics l LEFT JOIN devices d ON d.id = l.author WHERE l.track = ? AND l.status = 'approved' ORDER BY l.decided DESC LIMIT 1",
    Number(c.params[0]),
  );
  if (!r) return fail(404, "no lyrics");
  send(c.res, 200, { lrc: r.lrc, by: r.by_name });
}

function adminLyrics(c: Ctx) {
  admin(c);
  const rows = all(
    `SELECT l.*, COALESCE(d.name, l.author_name) by_name, d.code by_code,
            (SELECT COUNT(*) FROM lyrics a WHERE a.track = l.track AND a.status = 'approved') approved
       FROM lyrics l LEFT JOIN devices d ON d.id = l.author WHERE l.status = 'pending' ORDER BY l.created LIMIT 100`,
  );
  send(c.res, 200, {
    lyrics: rows.map((r) => ({ id: r.id, track: r.track, title: r.title, artist: r.artist, durationMs: r.duration, lrc: r.lrc, created: r.created, by: r.by_name, byCode: r.by_code ?? "", replaces: Number(r.approved) > 0 })),
  });
}

/** Approved: shown for everyone, in place of an earlier approved version. Rejected: the words are dropped. */
function adminDecideLyrics(c: Ctx, approve: boolean) {
  admin(c);
  const l = one("SELECT id, track FROM lyrics WHERE id = ? AND status = 'pending'", Number(c.params[0]));
  if (!l) return fail(404, "no such lyrics");
  tx(() => {
    if (approve) run("UPDATE lyrics SET status = 'replaced' WHERE track = ? AND status = 'approved'", l.track);
    run(`UPDATE lyrics SET status = ?, decided = ?${approve ? "" : ", lrc = ''"} WHERE id = ?`, approve ? "approved" : "rejected", Date.now(), l.id);
  });
  send(c.res, 204, null);
}

// ---- moderation ---------------------------------------------------------------------------------------------------

const adminChecks = new WeakMap<IncomingMessage, boolean>();
function isAdmin(c: Ctx) {
  const cached = adminChecks.get(c.req);
  if (cached !== undefined) return cached;
  const token = process.env.ADMIN_TOKEN ?? "";
  const auth = String(c.req.headers.authorization ?? "");
  if (!auth.startsWith("Admin ")) return false;
  const valid = token.length >= 24 && timingSafeEqual(Buffer.from(sha(auth.slice(6).trim())), Buffer.from(sha(token)));
  if (!valid) limit(`admin-miss:${c.ip}`, 10, HOUR);
  adminChecks.set(c.req, valid);
  return valid;
}

function admin(c: Ctx) {
  if (!isAdmin(c)) {
    // Missing or non-Admin credentials are also limited on moderation endpoints.
    if (!String(c.req.headers.authorization ?? "").startsWith("Admin ")) limit(`admin-miss:${c.ip}`, 10, HOUR);
    fail(404, "not found");
  }
}

function adminThemes(c: Ctx) {
  admin(c);
  const rows = all(
    `SELECT t.*, a.name author_name, a.code author_code,
            (SELECT group_concat(reason, ' | ') FROM theme_votes v WHERE v.theme = t.id AND v.kind = 'report') reasons
       FROM themes t JOIN devices a ON a.id = t.author
      WHERE t.reports > 0 OR t.hidden = 1 OR ? = 1 ORDER BY t.reports DESC, t.created DESC LIMIT 200`,
    c.query.get("all") === "1" ? 1 : 0,
  );
  send(c.res, 200, { themes: rows.map((t) => themeOut(t, { authorCode: t.author_code, reports: t.reports, hidden: !!t.hidden, reasons: t.reasons ?? "", css: t.css })) });
}

function adminSet(c: Ctx, hidden: boolean) {
  admin(c);
  const t = themeRow(c.params[0]!);
  tx(() => {
    run("UPDATE themes SET hidden = ? WHERE id = ?", hidden ? 1 : 0, t.id);
    // kept after a look: the old reports are settled
    if (!hidden) {
      run("DELETE FROM theme_votes WHERE theme = ? AND kind = 'report'", t.id);
      run("UPDATE themes SET reports = 0 WHERE id = ?", t.id);
    }
  });
  send(c.res, 204, null);
}

// ---- the routes ---------------------------------------------------------------------------------------------------

type Handler = (c: Ctx) => unknown;
const CODE = "([A-Za-z0-9-]{4,16})";
const TID = "([A-Za-z0-9_-]{10})";

/**
 * A friend link (Moonwave: Inbox → Copy invite link): a small page that opens the app with the code
 * (moonwave://friend/SKY-XXXXX), or says where to get it. It shows only the code — nothing about its owner.
 */
function invitePage(c: Ctx) {
  const code = c.params[0]!;
  const app = `moonwave://friend/${code}`;
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Add ${code} on Moonwave</title>
<style>
  :root { color-scheme: dark; }
  body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: #050506; color: #ececef; font: 16px/1.55 system-ui, "Segoe UI", sans-serif; }
  main { max-width: 440px; padding: 32px 20px; text-align: center; }
  h1 { font-size: 22px; font-weight: 600; margin: 0 0 6px; }
  p { color: #9b9ba4; margin: 0 0 22px; }
  .code { font: 600 20px ui-monospace, monospace; letter-spacing: 0.08em; margin: 0 0 22px; }
  a.open { display: inline-block; padding: 10px 22px; border-radius: 8px; background: #ececef; color: #050506; font-weight: 600; text-decoration: none; }
  .get { display: block; margin-top: 18px; color: #9b9ba4; font-size: 14px; }
  .get a { color: #ececef; }
</style></head>
<body><main>
  <h1>A friend invites you to Moonwave</h1>
  <p>Open the app to add them as a friend: then you can send each other tracks and listen together.</p>
  <div class="code">${code}</div>
  <a class="open" href="${app}">Open Moonwave</a>
  <span class="get">No Moonwave yet? <a href="https://github.com/xsitraxs/Moonwave/releases/latest">Download it</a>, then open this link again.</span>
</main></body></html>`;
  c.res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "public, max-age=3600", "x-content-type-options": "nosniff", "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'" });
  c.res.end(html);
}

const ROUTES: [string, RegExp, Handler][] = [
  ["GET", /^\/v1\/health$/, (c) => send(c.res, 200, { ok: true })],
  ["GET", /^\/v1\/invite\/(SKY-[2-9A-HJ-NP-Z]{5})$/, invitePage],
  ["POST", /^\/v1\/register$/, register],
  ["GET", /^\/v1\/me$/, getMe],
  ["PUT", /^\/v1\/me$/, putMe],
  ["DELETE", /^\/v1\/me$/, deleteMe],
  ["POST", /^\/v1\/me\/now\/session$/, startNowSession],
  ["PUT", /^\/v1\/me\/now$/, putNow],
  ["GET", /^\/v1\/friends$/, getFriends],
  ["POST", /^\/v1\/friends$/, addFriend],
  ["POST", new RegExp(`^/v1/friends/${CODE}/accept$`), acceptFriend],
  ["DELETE", new RegExp(`^/v1/friends/${CODE}$`), removeFriend],
  ["POST", /^\/v1\/send$/, sendTrack],
  ["GET", /^\/v1\/updates$/, updates],
  ["GET", /^\/v1\/recent$/, recent],
  ["GET", new RegExp(`^/v1/chat/${CODE}$`), chat],
  ["POST", new RegExp(`^/v1/chat/${CODE}/seen$`), chatSeen],
  ["POST", /^\/v1\/messages\/(\d{1,15})\/state$/, messageState],
  ["POST", /^\/v1\/ping$/, ping],
  ["POST", /^\/v1\/online$/, stillOn],
  ["POST", /^\/v1\/backup\/challenge$/, backupChallenge],
  ["PUT", /^\/v1\/backup\/([0-9a-f]{64})$/, putBackup],
  ["GET", /^\/v1\/backup\/([0-9a-f]{64})$/, getBackup],
  ["POST", /^\/v1\/listening$/, listened],
  ["GET", /^\/v1\/listening$/, listening],
  ["GET", /^\/v1\/stats$/, stats],
  ["GET", /^\/v1\/themes$/, listThemes],
  ["POST", /^\/v1\/themes$/, createTheme],
  ["GET", new RegExp(`^/v1/themes/${TID}$`), getTheme],
  ["DELETE", new RegExp(`^/v1/themes/${TID}$`), deleteTheme],
  ["PUT", new RegExp(`^/v1/themes/${TID}/background$`), putBackground],
  ["GET", new RegExp(`^/v1/themes/${TID}/background$`), (c) => themeFile(c, "bg")],
  ["PUT", new RegExp(`^/v1/themes/${TID}/preview$`), putPreview],
  ["GET", new RegExp(`^/v1/themes/${TID}/preview$`), (c) => themeFile(c, "preview")],
  ["POST", new RegExp(`^/v1/themes/${TID}/like$`), (c) => vote(c, "like")],
  ["POST", new RegExp(`^/v1/themes/${TID}/install$`), (c) => vote(c, "install")],
  ["POST", new RegExp(`^/v1/themes/${TID}/report$`), (c) => vote(c, "report")],
  ["POST", /^\/v1\/lyrics$/, suggestLyrics],
  ["GET", /^\/v1\/lyrics\/mine$/, myLyrics],
  ["GET", /^\/v1\/lyrics\/(\d{1,15})$/, trackLyrics],
  ["GET", /^\/v1\/admin\/lyrics$/, adminLyrics],
  ["POST", /^\/v1\/admin\/lyrics\/(\d{1,15})\/approve$/, (c) => adminDecideLyrics(c, true)],
  ["POST", /^\/v1\/admin\/lyrics\/(\d{1,15})\/reject$/, (c) => adminDecideLyrics(c, false)],
  ["GET", /^\/v1\/admin\/themes$/, adminThemes],
  ["POST", new RegExp(`^/v1/admin/themes/${TID}/hide$`), (c) => adminSet(c, true)],
  ["POST", new RegExp(`^/v1/admin/themes/${TID}/keep$`), (c) => adminSet(c, false)],
  ...roomRoutes({ me, friend: friendOrFail, code: normCode, track }),
];

export async function route(c: Omit<Ctx, "params" | "query">) {
  const u = new URL(c.req.url ?? "/", "http://x");
  let pathMatched = false;
  for (const [method, re, handler] of ROUTES) {
    const m = re.exec(u.pathname);
    if (!m) continue;
    pathMatched = true;
    if (method !== c.req.method) continue;
    const ctx = { ...c, params: m.slice(1), query: u.searchParams };
    if (String(c.req.headers.authorization ?? "").startsWith("Admin ")) isAdmin(ctx);
    await handler(ctx);
    return;
  }
  throw new HttpError(pathMatched ? 405 : 404, pathMatched ? "method not allowed" : "not found");
}
