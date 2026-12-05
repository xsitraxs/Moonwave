// ScHttp's cache policy (soundcloud/http.ts): an eviction takes the least recently used entry, and a ♥ / follow /
// playlist edit drops the lists it changed while the track metadata it cannot change stays cached.
import assert from "node:assert/strict";
import { test } from "node:test";
import { LruCache, survivesListWrite } from "./cache-policy.ts";

const key = (path: string, method = "GET", token = 1) => `${method} ${token} https://api-v2.soundcloud.com${path}`;

test("a write keeps a track's metadata and its related list, and nothing else", () => {
  for (const path of ["/tracks?ids=1%2C2%2C3", "/tracks/123", "/tracks/123/related"]) {
    assert.ok(survivesListWrite(key(path)), `${path} survives`);
    assert.ok(survivesListWrite(key(path, "GET", 0)), `${path} survives signed out too`);
  }
  for (const path of [
    "/stream",
    "/me",
    "/me/library/all",
    "/users/1/track_likes",
    "/users/1/track_likes?limit=200&linked_partitioning=1",
    "/users/1/likes",
    "/users/1/followings",
    "/users/1/playlists",
    "/users/1",
    "/search/tracks?q=midnight",
    "/playlists/99",
    "/tracks/123/comments",
    "/tracks/123/stream",
  ])
    assert.ok(!survivesListWrite(key(path)), `${path} is dropped`);
});

test("a write itself is never a cache entry", () => {
  assert.ok(!survivesListWrite(key("/users/1/track_likes/7", "PUT")));
  assert.ok(!survivesListWrite(key("/me/followings/2", "POST")));
});

test("a key this build did not write is dropped, never kept", () => {
  assert.ok(!survivesListWrite(""));
  assert.ok(!survivesListWrite("GET"));
  assert.ok(!survivesListWrite("GET 1 not-a-url"));
});

test("the cache forgets the least recently used entry, not the oldest inserted", () => {
  const cache = new LruCache<number>(3);
  cache.set("a", 1);
  cache.set("b", 2);
  cache.set("c", 3);
  assert.equal(cache.get("a"), 1, "a is used again…");
  cache.set("d", 4); // …so b is the least recently used one
  assert.equal(cache.get("b"), undefined);
  assert.equal(cache.get("a"), 1);
  assert.equal(cache.get("c"), 3);
  assert.equal(cache.get("d"), 4);
  assert.equal(cache.size, 3, "never more than the limit");
});

test("a hit counts as use, again and again", () => {
  const cache = new LruCache<string>(2);
  cache.set("a", "A");
  cache.set("b", "B");
  for (let i = 0; i < 5; i++) {
    assert.equal(cache.get("a"), "A");
    cache.set(`x${i}`, "X");
    assert.equal(cache.get("a"), "A", `a stays through write ${i}`);
  }
  assert.equal(cache.size, 2);
});

test("an expired entry is dropped before the request that replaces it", () => {
  const cache = new LruCache<number>(2);
  cache.set("a", 1);
  cache.set("b", 2);
  cache.delete("a");
  cache.set("c", 3);
  assert.equal(cache.get("b"), 2, "the expired one left room");
  assert.equal(cache.get("a"), undefined);
});

test("retain drops the lists and keeps the tracks, in any order", () => {
  const cache = new LruCache<string>(10);
  for (const path of ["/tracks?ids=1", "/tracks/5", "/tracks/5/related", "/stream", "/users/1/track_likes", "/search/tracks?q=x"]) cache.set(key(path), path);
  cache.retain(survivesListWrite);
  assert.equal(cache.size, 3);
  assert.ok(cache.get(key("/tracks?ids=1")));
  assert.ok(cache.get(key("/tracks/5/related")));
  assert.equal(cache.get(key("/stream")), undefined);
});

test("clear empties it (a new session reads everything again)", () => {
  const cache = new LruCache<number>(10);
  cache.set("a", 1);
  cache.clear();
  assert.equal(cache.size, 0);
  assert.equal(cache.get("a"), undefined);
});
