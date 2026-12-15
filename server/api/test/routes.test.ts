/**
 * The API's doors, checked through a real HTTP server: who may read or change what, and where the limits are. Each
 * request picks its own client address (the rate-limit buckets are per address and live for the whole file), and the
 * database is a throwaway folder, so nothing here touches real data.
 */
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer, request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { HttpError, send } from "../src/http.ts";

// db.ts reads DATA_DIR when it is first imported: set it before routing is loaded
const testDataDir = mkdtempSync(join(tmpdir(), "moonwave-routes-"));
process.env.DATA_DIR = testDataDir;
const { db } = await import("../src/db.ts");
const { route, pruneThemeDrafts } = await import("../src/routes.ts");
const { rooms } = await import("../src/room-routes.ts");

const server = createServer(async (req, res) => {
  try {
    await route({ req, res, ip: String(req.headers["x-test-ip"] ?? "192.0.2.1") });
  } catch (e) {
    if (res.headersSent) return void res.destroy();
    if (e instanceof HttpError) return send(res, e.status, { error: e.message });
    console.error(e);
    send(res, 500, { error: "server error" });
  }
});
await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
const BASE = `http://127.0.0.1:${(server.address() as { port: number }).port}`;

after(async () => {
  await new Promise<void>((resolve, reject) => {
    server.close((err) => (err ? reject(err) : resolve()));
    server.closeAllConnections();
  });
  db.close(); // Windows cannot remove the SQLite file while the connection is open
  rmSync(testDataDir, { recursive: true, force: true });
});

let n = 0;
/** an address no other request in this file uses */
const freshIp = () => `10.1.${Math.floor(++n / 250)}.${n % 250}`;

async function api(
  method: string,
  path: string,
  opts: { ip?: string; secret?: string; admin?: string; write?: string; body?: unknown; raw?: Buffer } = {},
) {
  const headers: Record<string, string> = { "x-test-ip": opts.ip ?? freshIp() };
  if (opts.secret) headers.authorization = `Bearer ${opts.secret}`;
  if (opts.admin !== undefined) headers.authorization = `Admin ${opts.admin}`;
  if (opts.write !== undefined) headers["x-backup-write"] = opts.write;
  if (opts.body !== undefined) headers["content-type"] = "application/json";
  const r = await fetch(BASE + path, {
    method,
    headers,
    body: opts.raw ? new Uint8Array(opts.raw) : opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
  });
  const text = await r.text();
  return { status: r.status, body: text && r.headers.get("content-type")?.includes("json") ? JSON.parse(text) : text };
}

async function device(name = "") {
  const r = await api("POST", "/v1/register", { body: { name } });
  assert.equal(r.status, 201);
  return r.body as { code: string; secret: string; name: string };
}

/** everything look() asks for, at its plainest */
const LOOK = {
  design: "studio",
  bg: "none",
  bgBlur: 0,
  bgDim: 0,
  bgReact: 0,
  panelOpacity: 100,
  panelBlur: 0,
  neutralBg: false,
  accent: "",
  surface: "",
};
/** the first eight bytes of a PNG: enough for the type sniff */
const PNG = Buffer.from("89504e470d0a1a0a", "hex");
const SEALED = Buffer.concat([Buffer.from("SCB1"), Buffer.alloc(40)]);

test("a device the server doesn't know is refused with 401", async () => {
  assert.equal((await api("GET", "/v1/me", { secret: "n".repeat(43) })).status, 401, "a secret nobody has");
  assert.equal((await api("GET", "/v1/me")).status, 401, "no secret at all");
  assert.equal((await api("GET", "/v1/friends", { secret: "short" })).status, 401, "too short to be one");
  const a = await device("someone");
  assert.equal((await api("GET", "/v1/me", { secret: a.secret })).status, 200, "a real one still works");
});

test("another device's theme can be neither given a background nor deleted (403)", async () => {
  const owner = await device("owner");
  const other = await device("other");
  const made = await api("POST", "/v1/themes", { secret: owner.secret, body: { name: "Mine", description: "", look: LOOK, css: "" } });
  assert.equal(made.status, 201);
  const id = (made.body as { id: string }).id;

  assert.equal((await api("PUT", `/v1/themes/${id}/background`, { secret: other.secret, raw: PNG })).status, 403);
  assert.equal((await api("DELETE", `/v1/themes/${id}`, { secret: other.secret })).status, 403);

  // the owner may, so the 403 was about who asked and not about the route
  assert.equal((await api("PUT", `/v1/themes/${id}/background`, { secret: owner.secret, raw: PNG })).status, 204);
  assert.equal((await api("DELETE", `/v1/themes/${id}`, { secret: owner.secret })).status, 204);
});

test("registering is limited to five an hour per address (429)", async () => {
  const ip = freshIp();
  for (let i = 0; i < 5; i++) assert.equal((await api("POST", "/v1/register", { ip, body: {} })).status, 201, `register ${i + 1}`);
  assert.equal((await api("POST", "/v1/register", { ip, body: {} })).status, 429, "the sixth is over the limit");
  assert.equal((await api("POST", "/v1/register", { body: {} })).status, 201, "another address is not affected");
});

test("a device's own requests are limited too (429)", async () => {
  const a = await device("busy");
  let status = 0;
  // 600 a minute per device, whatever route: every request comes from its own address, so the per-address limit (300)
  // can't be what stops this one
  for (let i = 0; i < 601 && status !== 429; i++) status = (await api("GET", "/v1/me", { secret: a.secret })).status;
  assert.equal(status, 429);
});

test("an admin token shorter than 24 characters never opens the moderation routes", async () => {
  const kept = process.env.ADMIN_TOKEN;
  try {
    process.env.ADMIN_TOKEN = "short-admin-token";
    assert.equal((await api("GET", "/v1/admin/themes", { admin: "short-admin-token" })).status, 404, "the right value, but too short");
    assert.equal((await api("GET", "/v1/admin/themes", { admin: "short-admin-token-longer" })).status, 404);

    const long = "long-enough-admin-token-0123456789"; // 34 characters
    process.env.ADMIN_TOKEN = long;
    assert.equal((await api("GET", "/v1/admin/themes", { admin: long })).status, 200, "a long one works");
    assert.equal((await api("GET", "/v1/admin/themes", { admin: "x".repeat(long.length) })).status, 404, "a wrong one does not");
  } finally {
    if (kept === undefined) delete process.env.ADMIN_TOKEN;
    else process.env.ADMIN_TOKEN = kept;
  }
});

test("a backup belongs to the write token that put it there (403)", async () => {
  const id = "a".repeat(64);
  const token = "1".repeat(64);
  assert.equal((await api("PUT", `/v1/backup/${id}`, { write: token, raw: SEALED })).status, 204);

  const taken = await api("PUT", `/v1/backup/${id}`, { write: "2".repeat(64), raw: Buffer.concat([Buffer.from("SCB1"), Buffer.alloc(64, 0x41)]) });
  assert.equal(taken.status, 403, "another write token cannot replace it");

  const got = Buffer.from(await (await fetch(`${BASE}/v1/backup/${id}`)).arrayBuffer());
  assert.deepEqual(got, SEALED, "the copy is still the one the first token put there");
});

test("a put with a wrong write token is refused with 401", async () => {
  const id = "b".repeat(64);
  assert.equal((await api("PUT", `/v1/backup/${id}`, { raw: SEALED })).status, 401, "no token");
  assert.equal((await api("PUT", `/v1/backup/${id}`, { write: "not hex at all", raw: SEALED })).status, 401, "not a token's shape");
  assert.equal((await api("PUT", `/v1/backup/${id}`, { write: "1".repeat(63), raw: SEALED })).status, 401, "one character short");
  assert.equal((await api("PUT", `/v1/backup/${id}`, { write: "1".repeat(64), raw: Buffer.from("not a sealed copy") })).status, 400, "a token alone is not enough");
});

test("invalid admin tokens are rate limited across theme and moderation routes", async () => {
  process.env.ADMIN_TOKEN = "a".repeat(32);
  const owner = await device("rate test");
  const made = await api("POST", "/v1/themes", { secret: owner.secret, body: { name: "Private", look: LOOK, css: "" } });
  assert.equal(made.status, 201);
  const id = made.body.id;
  assert.equal((await api("GET", `/v1/themes/${id}`, { admin: "a".repeat(32) })).status, 200);
  const ip = freshIp();
  for (let i = 0; i < 10; i++) {
    const path = i % 2 ? `/v1/themes/${id}/background` : `/v1/themes/${id}`;
    assert.equal((await api("GET", path, { ip, admin: "wrong" })).status, 404);
  }
  assert.equal((await api("DELETE", `/v1/themes/${id}`, { ip, admin: "wrong" })).status, 429);
});

test("theme count limit survives concurrent creation", async () => {
  const owner = await device("quota test");
  // Insert existing rows directly so the daily creation rate limit does not mask the total quota.
  const row = db.prepare("SELECT id FROM devices WHERE code = ?").get(owner.code)!;
  const insert = db.prepare("INSERT INTO themes (id, author, name, description, look, css, created) VALUES (?, ?, ?, ?, ?, ?, ?)");
  for (let i = 0; i < 29; i++) insert.run(`quota${String(i).padStart(5, "0")}`, row.id, "quota", "", "{}", "", Date.now());
  const results = await Promise.all(Array.from({ length: 3 }, () => api("POST", "/v1/themes", { secret: owner.secret, body: { name: "quota", look: LOOK, css: "" } })));
  assert.deepEqual(results.map((r) => r.status).sort(), [201, 409, 409]);
});

test("creating a theme after its device was deleted is refused", async () => {
  const owner = await device("create race owner");
  const deviceId = Number(db.prepare("SELECT id FROM devices WHERE code = ? ORDER BY id DESC LIMIT 1").get(owner.code)!.id);
  const oldSeen = Date.now() - 120_000;
  db.prepare("UPDATE devices SET seen = ? WHERE id = ?").run(oldSeen, deviceId);
  const body = JSON.stringify({ name: "create race", look: LOOK, css: "" });
  const req = request(`${BASE}/v1/themes`, { method: "POST", headers: { authorization: `Bearer ${owner.secret}`, "x-test-ip": freshIp(), "content-type": "application/json", "content-length": Buffer.byteLength(body) } });
  const response = new Promise<number>((resolve, reject) => {
    req.on("response", (res) => { res.resume(); res.on("end", () => resolve(res.statusCode!)); });
    req.on("error", reject);
  });
  req.write(body.slice(0, 10));
  try {
    // `me` bumps `seen` before it starts waiting for the rest of the body; that bump is the signal that the
    // request is inside createTheme, so deleting the device now exercises the post-body existence check.
    const deadline = Date.now() + 10_000;
    while (Number((db.prepare("SELECT seen FROM devices WHERE id = ?").get(deviceId) as { seen: number }).seen) === oldSeen) {
      if (Date.now() > deadline) throw new Error("create request did not start");
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.equal((await api("DELETE", "/v1/me", { secret: owner.secret })).status, 204);
    req.end(body.slice(10));
    assert.equal(await response, 401);
    assert.equal(Number((db.prepare("SELECT COUNT(*) AS n FROM themes WHERE author = ?").get(deviceId) as { n: number }).n), 0);
  } finally {
    req.destroy();
  }
});

test("theme storage quota accounts for orphaned files and concurrent uploads", async () => {
  const { statSync, truncateSync } = await import("node:fs");
  const owner = await device("file quota");
  const make = () => api("POST", "/v1/themes", { secret: owner.secret, body: { name: "quota", look: LOOK, css: "" } });
  const first = await make();
  const second = await make();
  const dir = join(testDataDir, "themes");
  const used = readdirSync(dir).reduce((sum, name) => sum + statSync(join(dir, name)).size, 0);
  const filler = join(dir, "quota-test-orphan");
  try {
    writeFileSync(filler, "");
    truncateSync(filler, 1024 * 1024 * 1024 - used - PNG.length);
    const results = await Promise.all([first, second].map((t) => api("PUT", `/v1/themes/${t.body.id}/background`, { secret: owner.secret, raw: PNG })));
    assert.deepEqual(results.map((r) => r.status).sort(), [204, 507]);
  } finally { rmSync(filler, { force: true }); }
});

test("public themes accept unknown credentials but private themes remain private", async () => {
  const owner = await device("public owner");
  const made = await api("POST", "/v1/themes", { secret: owner.secret, body: { name: "public", look: LOOK, css: "" } });
  assert.equal(made.status, 201);
  const id = made.body.id as string;
  assert.equal((await api("GET", `/v1/themes/${id}`, { secret: "x".repeat(43) })).status, 404);
  db.prepare("UPDATE themes SET published = 1 WHERE id = ?").run(id);
  assert.equal((await api("GET", `/v1/themes/${id}`, { secret: "x".repeat(43) })).status, 200);
  assert.equal((await api("GET", "/v1/themes", { secret: "x".repeat(43) })).status, 200);
});

test("listening counts bounded hourly buckets including the overlapping first hour", async () => {
  const id = 987654321;
  db.prepare("INSERT INTO listening_buckets (track_id, at, plays) VALUES (?, ?, 50)").run(id, Math.floor((Date.now() - 26 * 60 * 60 * 1000) / 3600000) * 3600000);
  assert.equal((await api("POST", "/v1/listening", { body: { id } })).status, 204);
  assert.equal((await api("POST", "/v1/listening", { body: { id } })).status, 204);
  const response = await api("GET", "/v1/listening");
  assert.equal(response.body.tracks.find((t: { id: number }) => t.id === id).plays, 2);
});

test("late now updates cannot overwrite newer sequences or a disabled share", async () => {
  const owner = await device("ordered");
  assert.equal((await api("PUT", "/v1/me", { secret: owner.secret, body: { shareNow: true } })).status, 200);
  const session = await api("POST", "/v1/me/now/session", { secret: owner.secret });
  assert.equal(session.status, 200);
  const generation = session.body.generation;
  const track = (id: number) => ({ id, title: "t", artist: "a", artworkUrl: null, permalinkUrl: `https://soundcloud.com/a/${id}`, durationMs: 1000 });
  const put = (seq: number, id: number) => api("PUT", "/v1/me/now", { secret: owner.secret, body: { generation, seq, track: track(id) } });
  assert.equal((await put(2, 2)).status, 204);
  assert.equal((await put(1, 1)).status, 204);
  let row = db.prepare("SELECT now_track FROM devices WHERE code = ?").get(owner.code) as { now_track: string | null };
  assert.equal(JSON.parse(row.now_track!).id, 2);
  await api("PUT", "/v1/me", { secret: owner.secret, body: { shareNow: false } });
  assert.equal((await put(3, 3)).status, 204);
  row = db.prepare("SELECT now_track FROM devices WHERE code = ?").get(owner.code) as { now_track: string | null };
  assert.equal(row.now_track, null);
  await api("PUT", "/v1/me", { secret: owner.secret, body: { shareNow: true } });
  assert.equal((await put(4, 4)).status, 409);
});


test("draft cleanup removes only old unpublished themes and their files", async () => {
  const owner = await device("draft owner");
  const ids: string[] = [];
  for (let i = 0; i < 3; i++) {
    const made = await api("POST", "/v1/themes", { secret: owner.secret, body: { name: `draft ${i}`, look: LOOK, css: "" } });
    assert.equal(made.status, 201);
    ids.push(made.body.id as string);
  }
  const old = Date.now() - 49 * 60 * 60 * 1000;
  const path = join(testDataDir, "themes", "draft-cleanup.png");
  writeFileSync(path, PNG);
  db.prepare("UPDATE themes SET draft_updated = ?, bg = ? WHERE id = ?").run(old, "draft-cleanup.png", ids[0]!);
  db.prepare("UPDATE themes SET draft_updated = ?, published = 1 WHERE id = ?").run(old, ids[1]!);
  // A recently active draft survives even if it was created long ago.
  db.prepare("UPDATE themes SET created = ? WHERE id = ?").run(old, ids[2]!);
  await pruneThemeDrafts();
  assert.equal(db.prepare("SELECT id FROM themes WHERE id = ?").get(ids[0]!), undefined);
  assert.equal(existsSync(path), false);
  assert.ok(db.prepare("SELECT id FROM themes WHERE id = ?").get(ids[1]!));
  assert.ok(db.prepare("SELECT id FROM themes WHERE id = ?").get(ids[2]!));
});


test("draft cleanup retries a referenced file that cannot be removed", async () => {
  const owner = await device("draft retry owner");
  const made = await api("POST", "/v1/themes", { secret: owner.secret, body: { name: "retry", look: LOOK, css: "" } });
  const id = made.body.id as string;
  const name = "not-a-regular-file";
  const path = join(testDataDir, "themes", name);
  mkdirSync(path);
  writeFileSync(join(path, "child"), "x");
  db.prepare("UPDATE themes SET draft_updated = ?, bg = ? WHERE id = ?").run(Date.now() - 49 * 3600000, name, id);
  try {
    await pruneThemeDrafts();
    assert.equal(db.prepare("SELECT id FROM themes WHERE id = ?").get(id), undefined);
    assert.ok(db.prepare("SELECT name FROM theme_cleanup_files WHERE name = ?").get(name));
  } finally { rmSync(path, { recursive: true, force: true }); }
  await pruneThemeDrafts();
  assert.equal(db.prepare("SELECT name FROM theme_cleanup_files WHERE name = ?").get(name), undefined);
});

test("listening counter capacity limits new buckets but not increments", async () => {
  db.exec("DELETE FROM listening_buckets");
  const hour = Math.floor(Date.now() / 3600000) * 3600000;
  db.prepare(`WITH RECURSIVE n(x) AS (VALUES(1) UNION ALL SELECT x + 1 FROM n WHERE x < 100000)
    INSERT INTO listening_buckets(track_id, at, plays) SELECT x, ?, 1 FROM n`).run(hour);
  try {
    assert.equal((await api("POST", "/v1/listening", { body: { id: 100001 } })).status, 204);
    assert.equal((db.prepare("SELECT COUNT(*) AS n FROM listening_buckets").get() as { n: number }).n, 100000);
    assert.equal((await api("POST", "/v1/listening", { body: { id: 1 } })).status, 204);
    assert.equal((db.prepare("SELECT plays FROM listening_buckets WHERE track_id = 1 AND at = ?").get(hour) as { plays: number }).plays, 2);
  } finally { db.exec("DELETE FROM listening_buckets"); }
});


test("cleanup never removes files if an inactive draft is no longer eligible at deletion", async () => {
  const owner = await device("cleanup race owner");
  const made = await api("POST", "/v1/themes", { secret: owner.secret, body: { name: "race", look: LOOK, css: "" } });
  const id = made.body.id as string;
  const name = "race-keep.png", path = join(testDataDir, "themes", name);
  writeFileSync(path, PNG);
  db.prepare("UPDATE themes SET draft_updated = ?, bg = ? WHERE id = ?").run(Date.now() - 49 * 3600000, name, id);
  // Deterministically simulate the row becoming ineligible at the delete boundary.
  db.exec(`CREATE TEMP TRIGGER cleanup_race BEFORE DELETE ON themes WHEN OLD.id = '${id}' BEGIN
    UPDATE themes SET draft_updated = ${Date.now()} WHERE id = OLD.id;
    SELECT RAISE(IGNORE);
  END`);
  try {
    await pruneThemeDrafts();
    assert.ok(db.prepare("SELECT id FROM themes WHERE id = ?").get(id));
    assert.equal(existsSync(path), true);
    assert.equal(db.prepare("SELECT name FROM theme_cleanup_files WHERE name = ?").get(name), undefined);
  } finally {
    db.exec("DROP TRIGGER cleanup_race");
    rmSync(path, { force: true });
  }
});

test("an active upload protects its draft and previous file while its body is in flight", async () => {
  const owner = await device("upload race owner");
  const made = await api("POST", "/v1/themes", { secret: owner.secret, body: { name: "upload", look: LOOK, css: "" } });
  const id = made.body.id as string, name = "upload-old.png", path = join(testDataDir, "themes", name);
  writeFileSync(path, PNG);
  const old = Date.now() - 49 * 3600000;
  db.prepare("UPDATE themes SET draft_updated = ?, bg = ? WHERE id = ?").run(old, name, id);
  const req = request(`${BASE}/v1/themes/${id}/background`, { method: "PUT", headers: { authorization: `Bearer ${owner.secret}`, "x-test-ip": freshIp(), "content-length": PNG.length } });
  const response = new Promise<number>((resolve, reject) => {
    req.on("response", (res) => { res.resume(); res.on("end", () => resolve(res.statusCode!)); });
    req.on("error", reject);
  });
  req.write(PNG.subarray(0, 4));
  try {
    const deadline = Date.now() + 5000;
    while (Number((db.prepare("SELECT draft_updated FROM themes WHERE id = ?").get(id) as { draft_updated: number }).draft_updated) === old) {
      if (Date.now() > deadline) throw new Error("upload did not start");
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    await pruneThemeDrafts();
    assert.ok(db.prepare("SELECT id FROM themes WHERE id = ?").get(id));
    assert.equal(existsSync(path), true);
    req.end(PNG.subarray(4));
    assert.equal(await response, 204);
  } finally {
    req.destroy();
    rmSync(path, { force: true });
  }
});

test("deleting a theme removes its files and queues a file that cannot be removed", async () => {
  const owner = await device("delete retry owner");
  const made = await api("POST", "/v1/themes", { secret: owner.secret, body: { name: "delete retry", look: LOOK, css: "" } });
  const id = made.body.id as string;
  const dir = join(testDataDir, "themes");
  const preview = "delete-ok-preview.png";
  writeFileSync(join(dir, preview), PNG);
  const name = "delete-not-a-regular-file", path = join(dir, name);
  mkdirSync(path);
  writeFileSync(join(path, "child"), "x");
  db.prepare("UPDATE themes SET bg = ?, preview = ?, published = 1 WHERE id = ?").run(name, preview, id);
  try {
    assert.equal((await api("DELETE", `/v1/themes/${id}`, { secret: owner.secret })).status, 204);
    assert.equal(db.prepare("SELECT id FROM themes WHERE id = ?").get(id), undefined);
    assert.equal(existsSync(join(dir, preview)), false, "removable files are deleted immediately");
    assert.ok(db.prepare("SELECT name FROM theme_cleanup_files WHERE name = ?").get(name), "the failed removal is queued for retry");
  } finally {
    rmSync(join(dir, preview), { force: true });
    rmSync(path, { recursive: true, force: true });
  }
  await pruneThemeDrafts();
  assert.equal(db.prepare("SELECT name FROM theme_cleanup_files WHERE name = ?").get(name), undefined);
});

test("an upload that was already waiting on a theme the owner deleted does not leave an orphaned file", async () => {
  const owner = await device("delete race owner");
  const made = await api("POST", "/v1/themes", { secret: owner.secret, body: { name: "delete race", look: LOOK, css: "" } });
  const id = made.body.id as string;
  const dir = join(testDataDir, "themes");
  const before = new Set(readdirSync(dir));
  // Mark the draft stale first, so the upload's beginThemeUpload is what makes it fresh and visible in SQLite.
  const stale = Date.now() - 49 * 3600000;
  db.prepare("UPDATE themes SET draft_updated = ? WHERE id = ?").run(stale, id);
  // Hold an upload after beginThemeUpload marked the draft active, so the delete runs while its body is in flight.
  const req = request(`${BASE}/v1/themes/${id}/background`, { method: "PUT", headers: { authorization: `Bearer ${owner.secret}`, "x-test-ip": freshIp(), "content-length": PNG.length } });
  const response = new Promise<number>((resolve, reject) => {
    req.on("response", (res) => { res.resume(); res.on("end", () => resolve(res.statusCode!)); });
    req.on("error", reject);
  });
  req.write(PNG.subarray(0, 4));
  try {
    const deadline = Date.now() + 10_000;
    while (Number((db.prepare("SELECT draft_updated FROM themes WHERE id = ?").get(id) as { draft_updated: number }).draft_updated) === stale) {
      if (Date.now() > deadline) throw new Error("upload did not start");
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.equal((await api("DELETE", `/v1/themes/${id}`, { secret: owner.secret })).status, 204);
    req.end(PNG.subarray(4));
    assert.equal(await response, 404, "the upload rechecks the row after the delete and finds nothing to write into");
    assert.deepEqual(readdirSync(dir).filter((n) => !before.has(n)), []);
  } finally {
    req.destroy();
  }
});

test("leaving removes the device's workshop files and retries the ones it could not remove", async () => {
  const owner = await device("leave files owner");
  for (const label of ["ok", "stuck"]) {
    const made = await api("POST", "/v1/themes", { secret: owner.secret, body: { name: label, look: LOOK, css: "" } });
    db.prepare("UPDATE themes SET bg = ? WHERE id = ?").run(`leave-${label}.png`, made.body.id as string);
  }
  const dir = join(testDataDir, "themes");
  writeFileSync(join(dir, "leave-ok.png"), PNG);
  const stuck = join(dir, "leave-stuck.png");
  mkdirSync(stuck);
  writeFileSync(join(stuck, "child"), "x");
  try {
    assert.equal((await api("DELETE", "/v1/me", { secret: owner.secret })).status, 204);
    assert.equal(existsSync(join(dir, "leave-ok.png")), false);
    assert.ok(db.prepare("SELECT name FROM theme_cleanup_files WHERE name = ?").get("leave-stuck.png"));
  } finally { rmSync(stuck, { recursive: true, force: true }); }
  await pruneThemeDrafts();
  assert.equal(db.prepare("SELECT name FROM theme_cleanup_files WHERE name = ?").get("leave-stuck.png"), undefined);
});

test("leaving also removes the device from its listening room", async () => {
  const owner = await device("leave room owner");
  const made = await api("POST", "/v1/rooms", { secret: owner.secret, body: {} });
  assert.equal(made.status, 201);
  const deviceId = Number(db.prepare("SELECT id FROM devices WHERE code = ? ORDER BY id DESC LIMIT 1").get(owner.code)!.id);
  assert.ok(rooms.roomOf(deviceId), "the device is a room member");
  assert.equal((await api("DELETE", "/v1/me", { secret: owner.secret })).status, 204);
  assert.equal(rooms.roomOf(deviceId), undefined, "the room membership is removed");
});

test("replacing a theme file queues an old file that cannot be removed and retries it later", async () => {
  const owner = await device("replace retry owner");
  const made = await api("POST", "/v1/themes", { secret: owner.secret, body: { name: "replace retry", look: LOOK, css: "" } });
  const id = made.body.id as string;
  const dir = join(testDataDir, "themes");
  const stuckName = "replace-stuck.png", stuckPath = join(dir, stuckName);
  mkdirSync(stuckPath);
  writeFileSync(join(stuckPath, "child"), "x");
  db.prepare("UPDATE themes SET bg = ? WHERE id = ?").run(stuckName, id);
  try {
    assert.equal((await api("PUT", `/v1/themes/${id}/background`, { secret: owner.secret, raw: PNG })).status, 204);
    const updated = db.prepare("SELECT bg FROM themes WHERE id = ?").get(id) as { bg: string };
    assert.notEqual(updated.bg, stuckName);
    assert.ok(db.prepare("SELECT name FROM theme_cleanup_files WHERE name = ?").get(stuckName));
  } finally { rmSync(stuckPath, { recursive: true, force: true }); }
  await pruneThemeDrafts();
  assert.equal(db.prepare("SELECT name FROM theme_cleanup_files WHERE name = ?").get(stuckName), undefined);
});

test("an upload that was already waiting when the owner leaves does not leave an orphaned file", async () => {
  const owner = await device("leave race owner");
  const made = await api("POST", "/v1/themes", { secret: owner.secret, body: { name: "leave race", look: LOOK, css: "" } });
  const id = made.body.id as string;
  const dir = join(testDataDir, "themes");
  const before = new Set(readdirSync(dir));
  const stale = Date.now() - 49 * 3600000;
  db.prepare("UPDATE themes SET draft_updated = ? WHERE id = ?").run(stale, id);
  const req = request(`${BASE}/v1/themes/${id}/background`, { method: "PUT", headers: { authorization: `Bearer ${owner.secret}`, "x-test-ip": freshIp(), "content-length": PNG.length } });
  const response = new Promise<number>((resolve, reject) => {
    req.on("response", (res) => { res.resume(); res.on("end", () => resolve(res.statusCode!)); });
    req.on("error", reject);
  });
  req.write(PNG.subarray(0, 4));
  try {
    const deadline = Date.now() + 10_000;
    while (Number((db.prepare("SELECT draft_updated FROM themes WHERE id = ?").get(id) as { draft_updated: number }).draft_updated) === stale) {
      if (Date.now() > deadline) throw new Error("upload did not start");
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.equal((await api("DELETE", "/v1/me", { secret: owner.secret })).status, 204);
    req.end(PNG.subarray(4));
    assert.equal(await response, 404);
    assert.deepEqual(readdirSync(dir).filter((n) => !before.has(n)), []);
  } finally {
    req.destroy();
  }
});
