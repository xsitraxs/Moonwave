import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { register } from "node:module";
import { setFetch, reset, troubleCount } from "./stubs.mjs";

register("./loader.mjs", import.meta.url);
const { ScHttp } = await import("../../src/main/soundcloud/http.ts");

beforeEach(() => reset());

const client = (get, recheck) => ({ get, recheck: recheck ?? (async () => false) });
const jsonResponse = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const errorCode = (result) => result.status === "rejected" ? result.reason?.code : undefined;

test("parallel 401s retry with the client id another request already refreshed", async () => {
  let current = "old-client-id";
  const used = [];
  const http = new ScHttp(client(async () => current, async (from) => {
    if (from !== current) return true;
    current = "new-client-id";
    return true;
  }), () => null);
  setFetch(async (input) => {
    const id = new URL(String(input)).searchParams.get("client_id");
    used.push(id);
    return id === "old-client-id" ? new Response("", { status: 401 }) : jsonResponse({ id });
  });

  const result = await Promise.all([
    http.json("/tracks/1", {}, { auth: "none" }),
    http.json("/tracks/2", {}, { auth: "none" }),
  ]);
  assert.deepEqual(result, [{ id: "new-client-id" }, { id: "new-client-id" }]);
  assert.deepEqual(used.sort(), ["new-client-id", "new-client-id", "old-client-id", "old-client-id"].sort());
});

test("429 Retry-After is rate_limited, does not look like a network failure, and drains queued slots", async () => {
  let active = 0;
  let peak = 0;
  let requests = 0;
  const http = new ScHttp(client(() => "client-id"), () => null);
  setFetch(async () => {
    requests++;
    active++;
    peak = Math.max(peak, active);
    await new Promise((resolve) => setImmediate(resolve));
    active--;
    return new Response("slow down", { status: 429, headers: { "Retry-After": "60" } });
  });

  const results = await Promise.allSettled(Array.from({ length: 12 }, (_, i) => http.json(`/test/${i}`, {}, { auth: "none" })));
  assert.ok(results.every((result) => errorCode(result) === "rate_limited"));
  assert.equal(peak, 4, "at most four fetches may hold slots simultaneously");
  assert.equal(requests, 4, "the shared long pause should fail queued requests before they fetch");
  assert.equal(troubleCount(), 0, "429 must not trigger auto-proxy network-trouble handling");
});

test("a GET started before a list-changing write cannot repopulate the list cache", async () => {
  let releaseOld;
  let listFetches = 0;
  const http = new ScHttp(client(() => "client-id"), () => null);
  setFetch(async (input, init) => {
    const url = new URL(String(input));
    if (url.pathname === "/users/1/track_likes/7" && init?.method === "PUT") return new Response(null, { status: 204 });
    if (url.pathname === "/users/1/track_likes") {
      listFetches++;
      if (listFetches === 1) return new Promise((resolve) => { releaseOld = resolve; });
      return jsonResponse({ generation: "fresh" });
    }
    return jsonResponse({ ok: true });
  });

  const staleGet = http.json("/users/1/track_likes", {}, { auth: "none", ttl: 60_000 });
  await new Promise((resolve) => setImmediate(resolve));
  await http.json("/users/1/track_likes/7", {}, { method: "PUT", auth: "none" });
  assert.deepEqual(await http.json("/users/1/track_likes", {}, { auth: "none", ttl: 60_000 }), { generation: "fresh" });
  assert.equal(listFetches, 2, "a GET after the write must not join the stale in-flight request");
  releaseOld(jsonResponse({ generation: "stale" }));
  assert.deepEqual(await staleGet, { generation: "stale" });

  assert.deepEqual(await http.json("/users/1/track_likes", {}, { auth: "none", ttl: 60_000 }), { generation: "fresh" });
  assert.equal(listFetches, 2, "the pre-write GET result must not be returned from cache");
});

test("clearCache invalidates an in-flight GET and its late response cannot poison the next cache entry", async () => {
  let releaseOld;
  let calls = 0;
  const http = new ScHttp(client(() => "client-id"), () => null);
  setFetch(async () => {
    calls++;
    if (calls === 1) return new Promise((resolve) => { releaseOld = resolve; });
    return jsonResponse({ generation: "new" });
  });

  const oldGet = http.json("/tracks/99", {}, { auth: "none", ttl: 60_000 });
  await new Promise((resolve) => setImmediate(resolve));
  http.clearCache();
  assert.deepEqual(await http.json("/tracks/99", {}, { auth: "none", ttl: 60_000 }), { generation: "new" });
  releaseOld(jsonResponse({ generation: "old" }));
  assert.deepEqual(await oldGet, { generation: "old" });
  assert.deepEqual(await http.json("/tracks/99", {}, { auth: "none", ttl: 60_000 }), { generation: "new" });
  assert.equal(calls, 2, "the late pre-clear result must not be cached or returned to a new caller");
});

test("parallel 401 responses retry with the replacement oauth token returned by renew", async () => {
  let token = "old-oauth-token";
  let renewals = 0;
  const http = new ScHttp(client(() => "client-id"), () => token, async () => {
    renewals++;
    token = "new-oauth-token";
    return true;
  });
  const used = [];
  setFetch(async (_input, init) => {
    const auth = new Headers(init?.headers).get("Authorization");
    used.push(auth);
    if (auth === "OAuth old-oauth-token") {
      await new Promise((resolve) => setImmediate(resolve));
      return new Response("", { status: 401 });
    }
    return jsonResponse({ token: auth });
  });

  const results = await Promise.all([
    http.json("/tracks/101", {}, { auth: "required" }),
    http.json("/tracks/102", {}, { auth: "required" }),
  ]);
  assert.deepEqual(results, [{ token: "OAuth new-oauth-token" }, { token: "OAuth new-oauth-token" }]);
  assert.ok(renewals >= 1);
  assert.equal(used.filter((value) => value === "OAuth new-oauth-token").length, 2);
});
