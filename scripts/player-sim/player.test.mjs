// The player and its audio engine, run for real against a fake <audio> (dom.mjs) and a stubbed bridge to main
// (stubs/sky.mjs). Each test is a bug that once reached people; the comments say what they heard.
import assert from "node:assert/strict";
import { register } from "node:module";
import { beforeEach, test } from "node:test";
import "./dom.mjs";
import { elements } from "./dom.mjs";
import { calls, handlers } from "./stubs/sky.mjs";

register("./loader.mjs", import.meta.url);
const { usePlayer, player } = await import("../../src/renderer/src/state/player.ts");
const engine = await import("../../src/renderer/src/audio/engine.ts");

const flush = (ms = 0) => new Promise((r) => setTimeout(r, ms));
const T = (id, extra = {}) => ({ id, title: `t${id}`, artist: "a", durationMs: 200_000, playability: "ok", waveformUrl: null, ...extra });
/** the element that has a source: the deck playing */
const playing = () => elements.find((e) => e.src);
let urlN = 0;
const stream = async (id) => ({ url: `https://cf.example/${id}/${++urlN}.mp3`, protocol: "progressive", mime: "audio/mpeg", snipped: false });
/** a request that hangs (a slow network) until the next test begins, so no test inherits another's fill in flight */
const hanging = [];
const hang = () => new Promise((r) => hanging.push(() => r([])));
const streamsOf = (id) => calls.filter((c) => c[0] === "data:stream" && (id === undefined || c[1] === id)).length;

beforeEach(async () => {
  for (const release of hanging.splice(0)) release();
  await flush(5);
  engine.stop();
  engine.setCrossfade(0);
  usePlayer.setState({ repeat: "off", shuffle: false, status: "idle", error: null });
  handlers["data:stream"] = stream;
  handlers["data:related"] = async () => [];
  handlers["data:tracks"] = async (ids) => ids.map((id) => T(id));
});

test("a start position left over from a dropped load does not move the next track", async () => {
  // restored at 120 s; the person picks another track before the first one's length is known
  await engine.load(T(1), { autoplay: false, startAt: 120 });
  player.playFrom([T(2)], 0, { kind: "static" });
  await flush();
  const el = playing();
  assert.match(el.src, /\/2\//);
  el.meta(200);
  assert.equal(el.currentTime, 0, "the new track jumped to 2:00");
});

test("a seek made while the stream URL is on its way is where playback starts", async () => {
  let release;
  handlers["data:stream"] = (id) => new Promise((r) => (release = () => r(stream(id))));
  player.playFrom([T(3)], 0, { kind: "static" });
  await flush();
  player.seek(75);
  release();
  await flush();
  const el = playing();
  el.meta(200);
  assert.equal(el.currentTime, 75, "the seek was lost and the track started from 0:00");
});

test("a pause while the stream URL is still loading keeps the track from starting when it arrives", async () => {
  // heard: pressed pause while the first track was still loading; a moment later it started playing on its own
  let release;
  handlers["data:stream"] = (id) => new Promise((r) => (release = () => r(stream(id))));
  player.playFrom([T(1)], 0, { kind: "static" });
  await flush();
  assert.equal(usePlayer.getState().status, "loading");
  player.toggle();
  assert.equal(usePlayer.getState().status, "paused", "the pause did not reach the player while the URL was on its way");
  release();
  await flush();
  const el = playing();
  assert.ok(el, "the stream never attached");
  assert.equal(el.paused, true, "the track started playing although it had been paused");
  assert.equal(usePlayer.getState().status, "paused");
  player.toggle();
  await flush();
  assert.equal(playing().paused, false, "play after the pause must start the track");
  assert.equal(usePlayer.getState().status, "playing");
});

test("a pause while a substitute upload is searched for keeps the substitute from starting", async () => {
  // heard: paused right when the app went looking for another upload of a protected track; the substitute began anyway
  const { useSettings } = await import("./stubs/settings.mjs");
  const prefs = useSettings.getState().prefs;
  useSettings.setState({ prefs: { ...prefs, substitute: true } });
  let release;
  handlers["data:alternatives"] = () => new Promise((r) => (release = () => r([T(77)])));
  try {
    player.playFrom([T(2, { playability: "drm" })], 0, { kind: "static" });
    await flush();
    assert.equal(usePlayer.getState().status, "loading");
    player.toggle();
    assert.equal(usePlayer.getState().status, "paused", "the pause did not reach the player while the search was out");
    release();
    await flush();
    const el = playing();
    assert.ok(el, "the substitute never attached");
    assert.match(el.src, /\/77\//);
    assert.equal(el.paused, true, "the substitute started playing although it had been paused");
    assert.equal(usePlayer.getState().status, "paused");
  } finally {
    useSettings.setState({ prefs });
  }
});

test("a long mix refreshes its URL more than once, 30 s apart; one failing again at once is an error", async () => {
  const realNow = performance.now.bind(performance);
  let shift = 0;
  performance.now = () => realNow() + shift;
  try {
    player.playFrom([T(4, { durationMs: 3_600_000 })], 0, { kind: "static" });
    await flush();
    playing().meta(3600);
    const before = streamsOf(4);
    playing().fail(); // the first URL expires
    await flush();
    assert.equal(streamsOf(4), before + 1);
    shift += 40_000; // and the second one, later in the set
    playing().fail();
    await flush();
    assert.equal(streamsOf(4), before + 2, "the second expiry ended the mix with \"offline\"");
    assert.notEqual(usePlayer.getState().status, "error");
    playing().fail(); // right away again: that is not an expiry
    await flush();
    assert.equal(streamsOf(4), before + 2);
    assert.equal(usePlayer.getState().status, "error");
  } finally {
    performance.now = realNow;
  }
});

test("the next stream is asked for before the end and used at the change", async () => {
  player.playFrom([T(5), T(6)], 0, { kind: "static" });
  await flush();
  const el = playing();
  el.meta(200);
  el.tick(100);
  await flush();
  assert.equal(streamsOf(6), 0, "too early, 100 s left");
  el.tick(185);
  el.tick(186);
  await flush();
  assert.equal(streamsOf(6), 1, "asked once, 15 s before the end");
  el.end();
  await flush(5);
  const s = usePlayer.getState();
  assert.equal(s.queue[s.index].id, 6);
  assert.equal(streamsOf(6), 1, "the change asked again instead of using it");
  assert.match(playing().src, /\/6\//);
});

test("a crossfade lasts as long as the outgoing track has left once the next stream is there", async () => {
  engine.setCrossfade(6);
  let release;
  handlers["data:stream"] = (id) => (id === 8 ? new Promise((r) => (release = () => r(stream(id)))) : stream(id));
  player.playFrom([T(7), T(8)], 0, { kind: "static" });
  await flush();
  const from = playing();
  from.meta(200);
  from.tick(195); // 5 s left: the next stream is asked for
  await flush();
  from.tick(198.5); // it took a while to come: 1.5 s left now
  release();
  await flush(5);
  assert.equal(usePlayer.getState().queue[usePlayer.getState().index].id, 8);
  await flush(1700);
  assert.equal(from.src, "", "planned on the old 5 s, the fade outlasted the track that was fading out");
  assert.equal(streamsOf(8), 1, "the next stream was fetched twice");
});

test("seeking during crossfade preparation cancels the pending deck and keeps the current track", async () => {
  engine.setCrossfade(6);
  let release;
  handlers["data:stream"] = (id) => (id === 32 ? new Promise((resolve) => (release = () => resolve(stream(id)))) : stream(id));
  player.playFrom([T(31), T(32)], 0, { kind: "static" });
  await flush();
  const from = playing();
  from.meta(200);
  from.tick(195);
  await flush();
  assert.ok(release, "crossfade should be waiting for the next stream");

  player.seek(60);
  release();
  await flush();
  const state = usePlayer.getState();
  assert.equal(state.queue[state.index]?.id, 31, "the prepared track switched in after seeking backward");
  assert.ok(playing().src.includes("/31/"));
  assert.equal(playing().currentTime, 60);
});

test("manual Next while a crossfade is preparing invalidates the old prepared load", async () => {
  engine.setCrossfade(6);
  let release;
  let first = true;
  handlers["data:stream"] = (id) => {
    if (id === 42 && first) {
      first = false;
      return new Promise((resolve) => (release = () => resolve(stream(id))));
    }
    return stream(id);
  };
  player.playFrom([T(41), T(42), T(43)], 0, { kind: "static" });
  await flush();
  const from = playing();
  from.meta(200);
  from.tick(195);
  await flush();
  assert.ok(release, "crossfade should be waiting for the next stream");

  player.next();
  await flush();
  release();
  await flush();
  const state = usePlayer.getState();
  assert.equal(state.queue[state.index]?.id, 42);
  assert.ok(playing().src.includes("/42/"));
  assert.notEqual(state.status, "error");
});

test("moving the queue tail during crossfade preparation cancels the stale upcoming track", async () => {
  engine.setCrossfade(6);
  let release;
  handlers["data:stream"] = (id) => (id === 52 ? new Promise((resolve) => (release = () => resolve(stream(id)))) : stream(id));
  player.playFrom([T(51), T(52), T(53)], 0, { kind: "static" });
  await flush();
  const from = playing();
  from.meta(200);
  from.tick(195);
  await flush();
  assert.ok(release, "crossfade should be waiting for the next stream");

  player.move(2, 1);
  release();
  await flush();
  const state = usePlayer.getState();
  assert.equal(state.queue[state.index]?.id, 51);
  assert.equal(state.queue[state.index + 1]?.id, 53, "the moved queue order should be retained");
  assert.ok(playing().src.includes("/51/"));
});

test("a list where nothing plays is not walked forever with repeat on", async () => {
  handlers["data:stream"] = async () => {
    throw Object.assign(new Error("drm"), { code: "unavailable" });
  };
  usePlayer.setState({ repeat: "all" });
  // the skips wait 1.2 s each; time runs fast for this test
  const realTimeout = globalThis.setTimeout;
  globalThis.setTimeout = (fn, ms, ...args) => realTimeout(fn, ms >= 600 ? 1 : ms, ...args);
  const before = streamsOf();
  try {
    player.playFrom([T(9), T(10), T(11)], 0, { kind: "static" });
    await flush(300);
  } finally {
    globalThis.setTimeout = realTimeout;
  }
  const tried = streamsOf() - before;
  assert.ok(tried <= 16, `asked for ${tried} streams and counting`);
  assert.equal(usePlayer.getState().status, "error");
});

test("a queued next track starts without waiting for the queue to be topped up", async () => {
  // the fill at the start finds nothing; the one at the track's end would hang (a slow network)
  let asked = 0;
  handlers["data:related"] = () => (++asked === 1 ? Promise.resolve([]) : hang());
  player.playFrom([T(40), T(41)], 0, { kind: "static" });
  await flush(5);
  playing().meta(200);
  playing().end();
  await flush(5);
  const s = usePlayer.getState();
  assert.equal(s.queue[s.index]?.id, 41, "waited for the autopilot before the track that was already there");
});

test("at a list's end the next track waits for the autopilot's tracks on their way, not for the whole fill", async () => {
  let give;
  let asked = 0;
  // the first answer comes when the test says; any later one never does (the fill goes on asking)
  handlers["data:related"] = () => (++asked === 1 ? new Promise((r) => (give = () => r([T(21), T(22)]))) : hang());
  player.playFrom([T(20)], 0, { kind: "static" });
  await flush();
  playing().meta(200);
  playing().end();
  await flush();
  give();
  await flush(5);
  const s = usePlayer.getState();
  assert.equal(s.queue[s.index]?.id, 21, `the queue ended on ${s.queue[s.index]?.id} (${s.status})`);
});

test("giving up after repeated audio-service crashes pauses the element (no infinite respawn loop), and Retry resumes", async () => {
  const realNow = performance.now.bind(performance);
  let shift = 0;
  performance.now = () => realNow() + shift;
  try {
    player.playFrom([T(50)], 0, { kind: "static" });
    await flush();
    playing().meta(200);
    playing().tick(42);
    assert.equal(playing().paused, false);

    // two automatic rebuilds within the 60 s budget reload the stream; the third crash gives up and pauses the deck
    await engine.recoverSound("the audio service died, 1×");
    await flush();
    playing().meta(200);
    await engine.recoverSound("the audio service died, 2×");
    await flush();
    playing().meta(200);
    await engine.recoverSound("the audio service died, 3×");
    await flush();

    assert.equal(usePlayer.getState().status, "error");
    assert.equal(usePlayer.getState().error, "audio");
    assert.equal(playing().paused, true, "unpaused <audio> keeps respawning a crashing AudioService 4×/sec");

    // pressing Retry resets the budget and resumes playback from where the track stopped
    player.retry();
    await flush(5);
    playing().meta(200);
    assert.equal(playing().paused, false, "Retry must resume playback after give-up paused the deck");
    assert.equal(playing().currentTime, 42, "Retry must keep the playback position");
    assert.notEqual(usePlayer.getState().status, "error");
  } finally {
    shift += 120_000;
    engine.recoveryBudget();
    performance.now = realNow;
  }
});


test("a manual pick right after a failed track survives the auto-skip that was armed for the failure", async () => {
  // heard: one track failed and the app moved on by itself; the track I picked a moment later was skipped too
  const pending = new Map();
  const realSetTimeout = globalThis.setTimeout;
  const realClearTimeout = globalThis.clearTimeout;
  let nextTimer = 1;
  // the auto-skip arms a 1200 ms timer; capture those (they must be cancelled) and keep every short timer real
  globalThis.setTimeout = (fn, ms, ...args) => {
    if (ms >= 600) {
      const id = nextTimer++;
      pending.set(id, { fn, ms, args });
      return id;
    }
    return realSetTimeout(fn, ms, ...args);
  };
  globalThis.clearTimeout = (id) => {
    if (pending.delete(id)) return;
    return realClearTimeout(id);
  };
  try {
    handlers["data:stream"] = (id) => (id === 1 ? Promise.reject({ code: "unavailable" }) : stream(id));
    const streamsBefore = streamsOf(2);
    player.playFrom([T(1), T(2), T(3)], 0, { kind: "static" });
    await flush();
    assert.equal(usePlayer.getState().status, "error");
    assert.equal(pending.size, 1, "the failed track armed its auto-skip");
    player.jumpTo(2);
    await flush();
    playing().meta(200);
    assert.equal(pending.size, 0, "the auto-skip must not outlive the manual pick it would undo");
    const s = usePlayer.getState();
    assert.equal(s.queue[s.index].id, 3, "the picked track stays the current one");
    assert.equal(streamsOf(2), streamsBefore, "the skipped-over track must not be fetched by the stale timer");
  } finally {
    globalThis.setTimeout = realSetTimeout;
    globalThis.clearTimeout = realClearTimeout;
    handlers["data:stream"] = stream;
  }
});

test("Retry after giving up with the equalizer on starts the track again instead of hanging on loading", async () => {
  // heard: the audio service died a few times, Retry was pressed — and the player sat on loading forever
  const realNow = performance.now.bind(performance);
  let shift = 0;
  performance.now = () => realNow() + shift;
  const originalContext = globalThis.AudioContext;
  const contexts = [];
  const node = () => ({ connect: (next) => next, disconnect: () => undefined });
  globalThis.AudioContext = class {
    state = "running";
    destination = node();
    #handlers = [];
    constructor() {
      contexts.push(this);
    }
    addEventListener(event, fn) {
      if (event === "statechange") this.#handlers.push(fn);
    }
    #statechange() {
      for (const fn of this.#handlers) fn();
    }
    createGain() {
      return { ...node(), gain: { value: 1 } };
    }
    createBiquadFilter() {
      return { ...node(), type: "", frequency: { value: 0 }, Q: { value: 0 }, gain: { value: 0 } };
    }
    createMediaElementSource() {
      return node();
    }
    createAnalyser() {
      return { ...node(), fftSize: 0, smoothingTimeConstant: 0, frequencyBinCount: 512, getByteFrequencyData: (data) => data.fill(255) };
    }
    async resume() {
      this.state = "running";
      this.#statechange();
    }
    async suspend() {
      this.state = "suspended";
      this.#statechange();
    }
    async close() {
      this.state = "closed";
      this.#statechange();
    }
    async setSinkId() {}
  };
  try {
    // the chain is only built where an element may be routed at all, and only while the equalizer wants it
    engine.setGraphicsStatus({ gpuCompositing: "enabled" });
    engine.setEq({ enabled: true, gains: [] });
    player.playFrom([T(1)], 0, { kind: "static" });
    await flush();
    playing().meta(200);
    playing().tick(42);
    assert.equal(playing().paused, false);
    assert.ok(contexts.length >= 1, "the equalizer should have built the chain");

    // two automatic rebuilds within the budget reload the stream; the third crash gives up and suspends the context
    await engine.recoverSound("the audio service died, 1×");
    await flush();
    playing().meta(200);
    await engine.recoverSound("the audio service died, 2×");
    await flush();
    playing().meta(200);
    await engine.recoverSound("the audio service died, 3×");
    await flush();

    assert.equal(usePlayer.getState().status, "error");
    assert.equal(playing().paused, true, "give-up must pause the deck");
    assert.equal(contexts.at(-1).state, "suspended", "give-up must suspend the context");

    // pressing Retry resets the budget: a suspended context with paused decks needs the tract rebuilt, not a resume
    player.retry();
    await flush(5);
    const el = playing();
    el.meta(200);
    assert.equal(el.paused, false, "Retry must start the track again after give-up");
    assert.notEqual(usePlayer.getState().status, "error");
    assert.equal(el.currentTime, 42, "Retry must keep the playback position");
  } finally {
    if (originalContext) globalThis.AudioContext = originalContext;
    else delete globalThis.AudioContext;
    engine.setEq({ enabled: false, gains: [] });
    engine.setGraphicsStatus(null);
    shift += 120_000;
    engine.recoveryBudget();
    performance.now = realNow;
  }
});

test("the sound-reactive background observes the first track without taking over its output", async () => {
  const contexts = [];
  const track = { readyState: "live", stop: () => { track.readyState = "ended"; } };
  const streamCopy = { getAudioTracks: () => [track], getTracks: () => [track] };
  const node = { connect: (next) => next, disconnect: () => undefined };
  const gain = { ...node, gain: { value: 1 } };
  const analyser = { fftSize: 0, smoothingTimeConstant: 0 };
  const originalContext = globalThis.AudioContext;
  globalThis.AudioContext = class {
    state = "running";
    constructor(options) {
      contexts.push(this);
      assert.deepEqual(options.sinkId, { type: "none" });
    }
    createMediaStreamSource(copy) {
      assert.equal(copy, streamCopy);
      return node;
    }
    createGain() { return gain; }
    createAnalyser() { return analyser; }
    async close() { this.state = "closed"; }
  };
  try {
    engine.setGraphicsStatus({ gpuCompositing: "enabled" });
    engine.setVolume(0.8, false);
    engine.setReactive(true);
    await engine.load(T(80), { autoplay: true });
    const el = playing();
    el.captureStream = () => streamCopy;
    assert.equal(engine.analyser(), null, "the tap should not attach before playback has media data");
    el.readyState = 4;
    assert.equal(engine.analyser(), analyser);
    assert.equal(contexts.length, 1);
    assert.ok(el.volume > 0, "the original audio must not be muted by the background");
    assert.equal(el.paused, false);
    el.tick(2);
    assert.equal(engine.analyser(), analyser);
    assert.equal(contexts.length, 1);
    assert.equal(engine.currentTime(), 2);
    engine.setVolume(0.8, true);
    engine.analyser();
    assert.equal(gain.gain.value, 0, "the background observes the mute setting too");
    engine.setVolume(0.8, false);
    engine.setReactive(false);
    assert.equal(track.readyState, "ended");
    assert.equal(contexts[0].state, "closed");
    assert.equal(engine.currentTime(), 2, "turning effects off must not reload the playing track");
    assert.ok(el.volume > 0);

    // Capture may be refused on a particular stream: direct playback must still continue without any retries.
    let attempts = 0;
    el.captureStream = () => { attempts++; throw new Error("capture unavailable"); };
    engine.setReactive(true);
    assert.equal(engine.analyser(), null);
    assert.equal(engine.analyser(), null);
    assert.equal(attempts, 1);
    assert.ok(el.volume > 0);
    assert.equal(el.paused, false);
  } finally {
    engine.setReactive(false);
    engine.setGraphicsStatus(null);
    const el = playing();
    if (el) delete el.captureStream;
    if (originalContext) globalThis.AudioContext = originalContext;
    else delete globalThis.AudioContext;
  }
});

test("the reactive analyser keeps the outgoing deck and mixes both copies through a crossfade", async () => {
  const originalContext = globalThis.AudioContext;
  let contexts = 0;
  const analyser = {};
  const gains = new Map();
  const connected = new Set();
  const attach = (el) => {
    const track = { readyState: "live", stop: () => { track.readyState = "ended"; } };
    const copy = { getAudioTracks: () => [track], getTracks: () => [track] };
    el.captureStream = () => copy;
    el.readyState = 4;
    return { copy, track };
  };
  globalThis.AudioContext = class {
    state = "running";
    constructor() { contexts++; }
    createAnalyser() { return analyser; }
    createGain() { return { gain: { value: 1 }, connect: () => undefined, disconnect: () => undefined }; }
    createMediaStreamSource(copy) {
      return {
        connect: (gain) => { gains.set(copy, gain.gain); connected.add(copy); return gain; },
        disconnect: () => { connected.delete(copy); },
      };
    }
    async close() { this.state = "closed"; }
  };
  let from, to;
  try {
    engine.setVolume(1, false);
    engine.setCrossfade(5);
    engine.setReactive(true);
    player.playFrom([T(81), T(82)], 0, { kind: "static" });
    await flush();
    from = playing();
    from.meta(200);
    const outgoing = attach(from);
    assert.equal(engine.analyser(), analyser);

    from.tick(196);
    await flush(5);
    to = elements.find((el) => /\/82\//.test(el.src));
    assert.ok(to);
    assert.equal(usePlayer.getState().queue[usePlayer.getState().index].id, 82);
    assert.equal(engine.analyser(), analyser, "the new track is active but not ready to sample yet");
    assert.deepEqual([...connected], [outgoing.copy]);
    assert.ok(gains.get(outgoing.copy).value > 0);

    const incoming = attach(to);
    await flush(65);
    assert.equal(engine.analyser(), analyser);
    assert.deepEqual([...connected], [outgoing.copy, incoming.copy]);
    assert.equal(contexts, 1, "both captures should feed the same analyser");
    assert.ok(to.volume > 0);
    assert.equal(gains.get(outgoing.copy).value, from.volume);
    assert.equal(gains.get(incoming.copy).value, to.volume);

    engine.seek(2); // ends the fade early, leaving the incoming deck playing
    assert.equal(outgoing.track.readyState, "ended");
    assert.equal(incoming.track.readyState, "live");
    assert.deepEqual([...connected], [incoming.copy]);
    assert.equal(engine.analyser(), analyser);
    assert.equal(gains.get(incoming.copy).value, 1);
    assert.equal(contexts, 1);
  } finally {
    engine.setReactive(false);
    engine.setVolume(0.8, false);
    if (from) delete from.captureStream;
    if (to) delete to.captureStream;
    if (originalContext) globalThis.AudioContext = originalContext;
    else delete globalThis.AudioContext;
  }
});

test("the backdrop returns to rest when capture loses its audio track mid-playback", async () => {
  const { initReactive, onLevels } = await import("../../src/renderer/src/lib/reactive.ts");
  const { useSettings } = await import("./stubs/settings.mjs");
  const { setActivity } = await import("./stubs/activity.mjs");
  const originalContext = globalThis.AudioContext;
  const originalRaf = globalThis.requestAnimationFrame;
  const originalPrefs = useSettings.getState().prefs;
  const track = { readyState: "live", stop: () => { track.readyState = "ended"; } };
  const copy = { getAudioTracks: () => [track], getTracks: () => [track] };
  const node = { connect: (next) => next, disconnect: () => undefined };
  globalThis.AudioContext = class {
    state = "running";
    sampleRate = 48000;
    createAnalyser() { return { context: this, frequencyBinCount: 512, getByteFrequencyData: (data) => data.fill(255) }; }
    createGain() { return { ...node, gain: { value: 1 } }; }
    createMediaStreamSource() { return node; }
    async close() { this.state = "closed"; }
  };
  let tick;
  globalThis.requestAnimationFrame = (fn) => {
    // Drive the shared 30-fps frame (lib/playingLoop) manually to test the exact tick when signal disappears:
    // the scheduler waits out its budget on a timeout, then asks for one rAF — capture that callback, don't run it.
    tick = () => fn(performance.now());
    return 1;
  };
  const levels = [];
  const off = onLevels((l) => levels.push(l));
  let el;
  try {
    setActivity("active");
    useSettings.setState({ prefs: { ...originalPrefs, look: { design: "studio", bgReact: 40, bg: "liquid" } } });
    initReactive();
    player.playFrom([T(83)], 0, { kind: "static" });
    // a few ms, not flush(): the shared 30-fps scheduler spends its first budget on a timeout before it asks
    // for the rAF this stub captures, and that timeout has to land before tick() below is called
    await flush(10);
    el = playing();
    el.readyState = 4;
    el.captureStream = () => copy;
    tick();
    assert.ok(levels.at(-1).bass > 0);

    track.readyState = "ended";
    assert.equal(usePlayer.getState().status, "playing");
    tick();
    assert.deepEqual(levels.at(-1), { bass: 0, treble: 0, beat: 0, energy: 0 });
    const settled = levels.length;
    tick();
    assert.equal(levels.length, settled, "don't keep republishing the same resting state");
    assert.equal(el.paused, false);
  } finally {
    off();
    engine.stop();
    useSettings.setState({ prefs: { ...originalPrefs, look: { design: "studio", bgReact: 0, bg: "none" } } });
    setActivity("visible");
    if (el) delete el.captureStream;
    if (originalRaf) globalThis.requestAnimationFrame = originalRaf;
    else delete globalThis.requestAnimationFrame;
    if (originalContext) globalThis.AudioContext = originalContext;
    else delete globalThis.AudioContext;
  }
});

test("a pause pressed while an expired stream's URL is refreshed keeps the track paused when the fresh URL lands", async () => {
  // heard: the sound dropped mid-track (the signed URL expired), pause was pressed while a new URL was fetched — and
  // the track came back playing on its own
  let hang = false;
  let release;
  handlers["data:stream"] = (id) => (hang ? new Promise((r) => (release = () => r(stream(id)))) : stream(id));
  player.playFrom([T(13)], 0, { kind: "static" });
  await flush();
  const el = playing();
  el.meta(200);
  el.tick(100);
  hang = true;
  el.fail(); // the first URL expired: the deck asks main for a fresh one
  await flush();
  assert.ok(release, "the deck should have asked for a new URL");
  player.toggle(); // the person pauses meanwhile
  await flush();
  assert.equal(usePlayer.getState().status, "paused");
  release();
  await flush();
  const fresh = playing();
  fresh.meta(200);
  assert.equal(fresh.paused, true, "the refreshed stream resumed although pause was pressed while it was fetched");
  assert.equal(fresh.currentTime, 100, "the refreshed stream must still start where the old one stopped");
  assert.equal(usePlayer.getState().status, "paused");
});

test("pause, then play, while a protected track's substitute is searched for: the substitute plays", async () => {
  // heard: on a fresh player pressed play on a protected track, pause while the app looked for another upload, then
  // play again — the substitute came up paused, as if the last press had been pause
  const { useSettings } = await import("./stubs/settings.mjs");
  const prefs = useSettings.getState().prefs;
  useSettings.setState({ prefs: { ...prefs, substitute: true } });
  let release;
  handlers["data:alternatives"] = () => new Promise((r) => (release = () => r([T(120)])));
  try {
    player.playFrom([T(12, { playability: "drm" })], 0, { kind: "static" });
    await flush();
    player.toggle(); // pause
    await flush();
    assert.equal(usePlayer.getState().status, "paused");
    player.toggle(); // play again while the search is still out
    await flush();
    assert.equal(usePlayer.getState().status, "loading", "a load is on its way: the button must show that, not a dead play");
    release();
    await flush();
    const el = playing();
    assert.match(el.src, /\/120\//);
    el.meta(200);
    assert.equal(el.paused, false, "the substitute loaded paused although play was the last thing pressed");
    assert.equal(usePlayer.getState().status, "playing");
  } finally {
    useSettings.setState({ prefs });
  }
});

test("recovering a deck invalidates a pending play rejection instead of pausing the UI", async () => {
  let releaseRefresh;
  let requests = 0;
  handlers["data:stream"] = (id) => (++requests <= 2 ? stream(id) : new Promise((resolve) => { releaseRefresh = () => resolve(stream(id)); }));
  player.playFrom([T(71)], 0, { kind: "static" });
  await flush();
  const el = playing();
  let rejectPlay;
  try {
    el.play = () => {
      el.paused = false;
      return new Promise((_resolve, reject) => { rejectPlay = reject; });
    };
    // Restart the current deck with a pending play promise, then make recovery's teardown abort it.
    await engine.load(T(71), { autoplay: true });
    el.load = () => rejectPlay?.(Object.assign(new Error("aborted by load"), { name: "AbortError" }));
    el.fail();
    await flush();
    assert.ok(releaseRefresh, "recovery should be waiting for a fresh stream");
    await flush();
    assert.notEqual(usePlayer.getState().status, "paused", "an AbortError from the superseded play() must not pause the UI");
    releaseRefresh();
    await flush();
  } finally {
    delete el.play;
    delete el.load;
  }
});

test("canceling and restarting crossfade preparation makes the old load harmless", async () => {
  engine.setCrossfade(6);
  const releases = [];
  handlers["data:stream"] = (id) => id === 81 ? stream(id) : new Promise((resolve) => { releases.push(() => resolve(stream(id))); });
  player.playFrom([T(81), T(82)], 0, { kind: "static" });
  await flush();
  const from = playing();
  from.meta(200);
  from.tick(195);
  await flush();
  assert.equal(releases.length, 1, "first crossfade load should be pending");

  engine.cancelUpcomingPrefetch();
  from.tick(195);
  await flush();
  assert.equal(releases.length, 2, "replacement crossfade load should be pending");
  releases[0]();
  await flush();
  releases[1]();
  await flush(5);
  assert.equal(usePlayer.getState().queue[usePlayer.getState().index]?.id, 82);
  assert.ok(elements.some((el) => /\/82\//.test(el.src)), "the old failed load stopped the replacement crossfade deck");
});

test("cycling repeat to one while a crossfade is preparing cancels the transition", async () => {
  engine.setCrossfade(6);
  let release;
  handlers["data:stream"] = (id) => id === 92 ? new Promise((resolve) => { release = () => resolve(stream(id)); }) : stream(id);
  player.playFrom([T(91), T(92)], 0, { kind: "static" });
  await flush();
  const from = playing();
  from.meta(200);
  from.tick(195);
  await flush();
  assert.ok(release, "crossfade preparation should be pending");
  player.cycleRepeat();
  player.cycleRepeat();
  assert.equal(usePlayer.getState().repeat, "one");
  release();
  await flush();
  assert.equal(usePlayer.getState().queue[usePlayer.getState().index]?.id, 91);
  assert.ok(playing().src.includes("/91/"));
});
