import assert from "node:assert/strict";
import { test } from "node:test";
import { NowPublisher } from "./social-now.ts";

test("heartbeats refresh long tracks and failures may be retried", async () => {
  let time = 0, fail = true;
  const sent: string[] = [];
  const publisher = new NowPublisher<string>(async (track) => { sent.push(track); if (fail) { fail = false; throw new Error("offline"); } }, () => time, 100);
  await publisher.update("a");
  await publisher.update("a");
  await publisher.update("a");
  assert.deepEqual(sent, ["a", "a"]);
  time = 100;
  await publisher.update("a");
  assert.deepEqual(sent, ["a", "a", "a"]);
});

test("in-flight updates are serialised and latest track wins", async () => {
  const sent: string[] = [];
  let release!: () => void;
  const blocked = new Promise<void>((resolve) => { release = resolve; });
  const publisher = new NowPublisher<string | null>(async (track) => { sent.push(track ?? "paused"); if (track === "a") await blocked; });
  const first = publisher.update("a");
  void publisher.update("b");
  void publisher.update(null);
  release();
  await first;
  assert.deepEqual(sent, ["a", "paused"]);
});

test("pausing drains the old request before a sharing change and invalidates its cache", async () => {
  const sent: string[] = [];
  let release!: () => void;
  const blocked = new Promise<void>((resolve) => { release = resolve; });
  const publisher = new NowPublisher<string>(async (track) => { sent.push(track); if (sent.length === 1) await blocked; });
  void publisher.update("a");
  const pause = publisher.pause();
  await publisher.update("b");
  release();
  await pause;
  publisher.resume();
  await publisher.update("a");
  assert.deepEqual(sent, ["a", "a"]);
});

test("an update arriving as a suppressed heartbeat finishes is not lost", async () => {
  const sent: string[] = [];
  const p = new NowPublisher<string>(async (v) => { sent.push(v); });
  await p.update("a");
  const suppressed = p.update("a");
  void p.update("b");
  await suppressed;
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(sent, ["a", "b"]);
});
