// "Liked tracks" with this computer's likes in front of SoundCloud's (local-likes.ts): the pages are 50 of this
// computer's likes at a time, SoundCloud is asked for track metadata once per page and for its own likes only once
// this computer's run out. The store here is an in-memory seam (localLikesProvider's third argument), so nothing
// touches electron or the disk.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { MusicProvider } from "@shared/provider";
import type { Page, Track } from "@shared/types";
import { LOCAL_CURSOR, LOCAL_PAGE, SC_START_CURSOR, cursorPlan, localLikesProvider, type LocalLikes } from "./local-likes-pages.ts";

const track = (id: number): Track => ({
  id,
  title: `Track ${id}`,
  artist: "Someone",
  user: { id: 1, username: "someone", permalinkUrl: "https://soundcloud.com/someone" },
  durationMs: 180_000,
  artworkUrl: null,
  waveformUrl: null,
  permalinkUrl: `https://soundcloud.com/someone/track-${id}`,
  playability: "ok",
});

/** A store that only lives in memory, shaped like JsonFile's get/patch. */
function memoryStore(initial: LocalLikes) {
  let data: LocalLikes = { ...initial };
  return {
    get: () => data,
    patch: (patch: Partial<LocalLikes>) => {
      data = { ...data, ...patch };
    },
  };
}

/** A provider that records what it is asked for; SoundCloud's own likes are 9001, 9002, … */
function fakeProvider(scLikes = 60) {
  const calls = { tracks: [] as number[][], likes: [] as (string | null | undefined)[] };
  const scPage = (cursor?: string | null): Page<Track> => {
    const from = cursor ? Number(cursor.slice("sc:".length)) : 0;
    const items = Array.from({ length: 50 }, (_, i) => track(9001 + from + i));
    return { items, next: from + 50 < scLikes ? `sc:${from + 50}` : null };
  };
  const provider = {
    async getTracks(ids: number[]) {
      calls.tracks.push(ids);
      return ids.map(track);
    },
    async getLikes(cursor?: string | null) {
      calls.likes.push(cursor);
      return scPage(cursor);
    },
    async getLikedIds() {
      return Array.from({ length: scLikes }, (_, i) => 9001 + i);
    },
  } as unknown as MusicProvider;
  return { provider, calls };
}

const wrap = localLikesProvider;

const likes = (n: number): LocalLikes => ({ liked: Array.from({ length: n }, (_, i) => ({ id: i + 1, at: i + 1 })), hidden: [] });

test("cursors: our pages, SoundCloud's start, SoundCloud's own, and a bad one", () => {
  assert.deepEqual(cursorPlan(null), { kind: "local", offset: 0 });
  assert.deepEqual(cursorPlan(undefined), { kind: "local", offset: 0 });
  assert.deepEqual(cursorPlan(`${LOCAL_CURSOR}50`), { kind: "local", offset: 50 });
  assert.deepEqual(cursorPlan(SC_START_CURSOR), { kind: "sc" });
  assert.deepEqual(cursorPlan("https://api-v2.soundcloud.com/users/1/track_likes?offset=50"), { kind: "scHref" });
  assert.deepEqual(cursorPlan(`${LOCAL_CURSOR}-5`), { kind: "bad" });
  assert.deepEqual(cursorPlan(`${LOCAL_CURSOR}2.5`), { kind: "bad" });
  // a page's cursor check allows 4096 characters: ours stay far below it
  assert.ok(`${LOCAL_CURSOR}1000000000`.length < 4096 && SC_START_CURSOR.length < 4096);
});

test("no likes here: SoundCloud's first page, filtered by the hidden ones", async () => {
  const store = memoryStore({ liked: [], hidden: [9002] });
  const { provider, calls } = fakeProvider();
  const p = wrap(provider, () => true, () => store);
  const page = await p.getLikes(null);
  assert.equal(page.items.length, 49, "the hidden like is left out");
  assert.ok(!page.items.some((t) => t.id === 9002));
  assert.equal(page.next, "sc:50");
  assert.deepEqual(calls.tracks, [], "no track batch was asked for");
  assert.deepEqual(calls.likes, [null], "only SoundCloud's first page");
});

test("ten likes here: those ten, then SoundCloud's first page, with nothing twice", async () => {
  const store = memoryStore({ liked: likes(10).liked, hidden: [9005] });
  const { provider, calls } = fakeProvider();
  const p = wrap(provider, () => true, () => store);
  const page = await p.getLikes(null);
  assert.deepEqual(
    page.items.slice(0, 10).map((t) => t.id),
    [10, 9, 8, 7, 6, 5, 4, 3, 2, 1],
    "newest first",
  );
  assert.equal(page.items.length, 59, "ten here and SoundCloud's 49 visible (one hand-hidden)");
  // SoundCloud's page is deduplicated against the ones liked here and the ones hidden here
  const ids = page.items.map((t) => t.id);
  assert.equal(new Set(ids).size, ids.length, "no track twice");
  assert.ok(!ids.includes(9005), "the hidden SoundCloud like stays out");
  assert.deepEqual(calls.tracks, [[10, 9, 8, 7, 6, 5, 4, 3, 2, 1]], "one batch, for the ten");
  assert.deepEqual(calls.likes, [null]);
});

test("120 likes here: pages of 50, 50 and 20 + SoundCloud, one batch of 50 per page", async () => {
  const store = memoryStore({ liked: likes(120).liked, hidden: [] });
  const { provider, calls } = fakeProvider();
  const p = wrap(provider, () => true, () => store);
  const first = await p.getLikes(null);
  assert.equal(first.items.length, LOCAL_PAGE);
  assert.equal(first.items[0]!.id, 120, "newest first");
  assert.equal(first.next, `${LOCAL_CURSOR}50`);
  assert.equal(calls.tracks.length, 1);
  assert.equal(calls.tracks[0]!.length, 50, "the opening page asks for 50 ids, not every one");
  assert.deepEqual(calls.likes, [], "SoundCloud's own likes are not asked for yet");

  const second = await p.getLikes(`${LOCAL_CURSOR}50`);
  assert.equal(second.items.length, 50);
  assert.equal(second.next, `${LOCAL_CURSOR}100`);
  assert.equal(calls.tracks.length, 2);
  assert.equal(calls.likes.length, 0, "still no SoundCloud call");

  const third = await p.getLikes(`${LOCAL_CURSOR}100`);
  assert.deepEqual(
    third.items.slice(0, 20).map((t) => t.id),
    Array.from({ length: 20 }, (_, i) => 20 - i),
    "the remaining twenty",
  );
  assert.equal(calls.tracks[2]!.length, 20, "the last batch holds the twenty left");
  assert.deepEqual(calls.likes, [null], "now SoundCloud's first page comes along");
  assert.equal(third.items.length, 70, "twenty here + SoundCloud's first page");
  assert.equal(third.next, "sc:50");
});

test("a full page at the very end hands the next one to SoundCloud (no early request)", async () => {
  const store = memoryStore({ liked: likes(100).liked, hidden: [] });
  const { provider, calls } = fakeProvider();
  const p = wrap(provider, () => true, () => store);
  await p.getLikes(null);
  const second = await p.getLikes(`${LOCAL_CURSOR}50`);
  assert.equal(second.items.length, 50);
  assert.equal(second.next, SC_START_CURSOR, "a full page: SoundCloud's first page is the next scroll");
  assert.deepEqual(calls.likes, [], "nothing from SoundCloud yet");
  const third = await p.getLikes(SC_START_CURSOR);
  assert.equal(third.items.length, 50);
  assert.deepEqual(calls.likes, [null], "…and then its first page");
});

test("the likes were removed while the list scrolled: SoundCloud's first page", async () => {
  const store = memoryStore({ liked: likes(80).liked, hidden: [] });
  const { provider } = fakeProvider();
  const p = wrap(provider, () => true, () => store);
  await p.getLikes(null);
  store.patch({ liked: [] });
  const page = await p.getLikes(`${LOCAL_CURSOR}50`);
  assert.equal(page.items[0]!.id, 9001);
  assert.equal(page.next, "sc:50");
});

test("a cursor this build never wrote is an empty page", async () => {
  const { provider, calls } = fakeProvider();
  const p = wrap(provider, () => true, () => memoryStore({ liked: [], hidden: [] }));
  assert.deepEqual(await p.getLikes(`${LOCAL_CURSOR}nope`), { items: [], next: null });
  assert.deepEqual(calls.likes, []);
});

test("a signed-out SoundCloud is nothing to be afraid of", async () => {
  const store = memoryStore({ liked: likes(3).liked, hidden: [] });
  const provider = {
    async getTracks(ids: number[]) {
      return ids.map(track);
    },
    async getLikes() {
      throw new Error("unauthorized");
    },
  } as unknown as MusicProvider;
  const page = await wrap(provider, () => true, () => store).getLikes(null);
  assert.deepEqual(page.items.map((t) => t.id), [3, 2, 1]);
  assert.equal(page.next, null);
});

test("with the setting off, SoundCloud's pages pass through untouched", async () => {
  const { provider, calls } = fakeProvider();
  const p = wrap(provider, () => false, () => memoryStore(likes(0)));
  const page = await p.getLikes(null);
  assert.equal(page.items.length, 50);
  assert.equal(page.next, "sc:50");
  assert.deepEqual(calls.tracks, []);
});

test("like: one write — the like goes in, the id stops being hidden", async () => {
  const store = memoryStore({ liked: [], hidden: [7] });
  const writes: Partial<LocalLikes>[] = [];
  const counted = { get: store.get, patch: (p: Partial<LocalLikes>) => (writes.push(p), store.patch(p)) };
  const p = wrap(fakeProvider().provider, () => true, () => counted);
  await p.like(7);
  assert.equal(writes.length, 1, "a single patch");
  assert.deepEqual(store.get().hidden, []);
  assert.deepEqual(
    store.get().liked.map((l) => l.id),
    [7],
  );
  // liking the same track twice changes nothing
  await p.like(7);
  assert.equal(store.get().liked.length, 1);
});

test("unlike: one write; a SoundCloud like is hidden here instead", async () => {
  const store = memoryStore({ liked: [{ id: 9, at: 1 }, { id: 9001, at: 2 }], hidden: [] });
  const writes: Partial<LocalLikes>[] = [];
  const counted = { get: store.get, patch: (p: Partial<LocalLikes>) => (writes.push(p), store.patch(p)) };
  const p = wrap(fakeProvider().provider, () => true, () => counted);
  await p.unlike(9);
  assert.equal(writes.length, 1);
  assert.deepEqual(
    store.get().liked.map((l) => l.id),
    [9001],
  );
  assert.deepEqual(store.get().hidden, [], "a like only kept here is not hidden anywhere");
  // a SoundCloud like: taken out here, and hidden so the account's list does not bring it back
  await p.unlike(9001);
  assert.equal(writes.length, 2, "one write per unlike");
  assert.deepEqual(
    store.get().liked.map((l) => l.id),
    [],
  );
  assert.deepEqual(store.get().hidden, [9001]);
});

test("first page keeps paging past 50 even when a liked track was deleted on SoundCloud, and exactly 50 hands off to local:sc", async () => {
  // 80 local likes, with track 75 missing on SoundCloud -> first batch returns 49 items, must still point to local:50
  const store80 = memoryStore({ liked: likes(80).liked, hidden: [] });
  const providerWithDeleted = {
    ...fakeProvider().provider,
    async getTracks(ids: number[]) {
      return ids.filter((id) => id !== 75).map(track);
    },
  } as unknown as MusicProvider;
  const p80 = wrap(providerWithDeleted, () => true, () => store80);
  const first80 = await p80.getLikes(null);
  assert.equal(first80.items.length, 49);
  assert.equal(first80.next, `${LOCAL_CURSOR}50`, "more local likes follow even if one track in the first 50 is gone");

  // exactly 50 local likes, all present -> next is local:sc (not local:50), avoiding a redundant local round-trip
  const store50 = memoryStore({ liked: likes(50).liked, hidden: [] });
  const { provider, calls } = fakeProvider();
  const p50 = wrap(provider, () => true, () => store50);
  const first50 = await p50.getLikes(null);
  assert.equal(first50.items.length, 50);
  assert.equal(first50.next, SC_START_CURSOR);
  assert.deepEqual(calls.likes, []);
});

test("unlike preserves a concurrent like added while getLikedIds is awaiting", async () => {
  const store = memoryStore({ liked: [{ id: 9001, at: 1 }], hidden: [] });
  const provider = {
    ...fakeProvider().provider,
    async getLikedIds() {
      // user likes track 42 while scIds() is in flight
      store.patch({ liked: [...store.get().liked, { id: 42, at: 2 }] });
      return [9001];
    },
  } as unknown as MusicProvider;
  const p = wrap(provider, () => true, () => store);
  await p.unlike(9001);
  assert.deepEqual(store.get().liked.map((l) => l.id), [42], "concurrent like 42 is preserved");
  assert.deepEqual(store.get().hidden, [9001]);
});
