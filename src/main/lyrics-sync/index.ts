import { createHash } from "node:crypto";
import { createWriteStream, existsSync, statSync } from "node:fs";
import { mkdir, rename, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { app, net, utilityProcess, type UtilityProcess } from "electron";
import { fitTiming } from "@shared/fitTiming";
import type { LyricsSyncStatus, SyncRequest, SyncResult } from "@shared/types";
import { m as msg } from "../i18n";
import { prefs } from "../store";
import { JsonFile } from "../store/json-file";
import { log } from "../system/log";
import { trustworthy } from "./align";
import { MODELS, modelBytes, modelUrl, type ModelName } from "./model-files";
import type { Job, Reply } from "./worker";

/**
 * Words matched to the song on this computer (Settings → Lyrics → Auto-sync): the model download (checked file by
 * file), the worker process (started for a job, closed after a minute without one) and the answers, kept per track
 * and per words so a song is done once. The page decodes the sound (it has Web Audio) and sends it here.
 */

/** bumped when the alignment changes: older answers are worked out again */
const ALIGN_VERSION = 7;
/**
 * The worker holds 300–500 MB (Whisper and onnxruntime) while it lives, so it goes a minute after its last job: a
 * track's words and the next one's are worked out back to back, and a skip to the next track finds it still warm
 * (starting it again means reloading and re-quantizing the 80–250 MB model from disk). Once playback settles, the
 * minute passes and the memory goes back.
 */
const IDLE_MS = 60_000;
const JOB_TIMEOUT_MS = 5 * 60_000;

const root = () => join(app.getPath("userData"), "models");
/** the model the settings ask for: small in the accurate mode */
const current = (): ModelName => (prefs().accurateSync ? "small" : "base");
const fileOf = (m: ModelName, path: string) => join(root(), MODELS[m].id, path);

let downloading: { model: ModelName; progress: number } | null = null;
let failed: string | null = null;
let busy = false;
let onStatus: (s: LyricsSyncStatus) => void = () => undefined;

export function onSyncStatus(fn: (s: LyricsSyncStatus) => void) {
  onStatus = fn;
}

const present = (m: ModelName, f: { path: string; size: number }) => {
  try {
    return existsSync(fileOf(m, f.path)) && statSync(fileOf(m, f.path)).size === f.size;
  } catch {
    return false;
  }
};

/**
 * Files on disk are checked once and remembered: syncStatus is asked often (download progress, every page), and the
 * check is a synchronous existsSync + statSync for each of the seven files. In memory only, dropped when this module
 * downloads or deletes a model, and re-checked before a job starts.
 */
const complete = new Map<ModelName, boolean>();
const forgetModels = () => complete.clear();
function haveModel(m: ModelName, recheck = false): boolean {
  if (recheck) complete.delete(m);
  const known = complete.get(m);
  if (known !== undefined) return known;
  const ok = MODELS[m].files.every((f) => present(m, f));
  complete.set(m, ok);
  return ok;
}

/** onnxruntime (what runs Whisper) ships no build for Intel Macs */
const SUPPORTED = !(process.platform === "darwin" && process.arch === "x64");

export function syncStatus(): LyricsSyncStatus {
  const name = current();
  if (!SUPPORTED) return { name, model: "error", progress: 0, error: msg().lyricsSyncIntelMac, sizeMb: Math.round(modelBytes(name) / 1e6), busy: false };
  const model = downloading?.model === name ? "downloading" : haveModel(name) ? "ready" : failed ? "error" : "missing";
  return { name, model, progress: downloading?.model === name ? downloading.progress : 0, error: model === "error" ? failed! : "", sizeMb: Math.round(modelBytes(name) / 1e6), busy };
}
const changed = () => onStatus(syncStatus());

/** Downloads what is missing of the model the settings ask for, file by file, each checked against its SHA-256. */
export function downloadModel(): LyricsSyncStatus {
  const m = current();
  forgetModels();
  if (!SUPPORTED || downloading || haveModel(m)) return syncStatus();
  const total = modelBytes(m);
  downloading = { model: m, progress: 0 };
  failed = null;
  changed();
  void (async () => {
    let done = MODELS[m].files.filter((f) => present(m, f)).reduce((n, f) => n + f.size, 0);
    let last = 0;
    for (const f of MODELS[m].files) {
      const target = fileOf(m, f.path);
      if (present(m, f)) continue;
      await mkdir(dirname(target), { recursive: true });
      const tmp = `${target}.part`;
      const res = await net.fetch(modelUrl(m, f.path), { signal: AbortSignal.timeout(10 * 60_000) });
      if (!res.ok || !res.body) throw new Error(`${f.path}: the server answered ${res.status}`);
      const hash = createHash("sha256");
      const out = createWriteStream(tmp);
      const reader = res.body.getReader();
      for (;;) {
        const { done: end, value } = await reader.read();
        if (end) break;
        hash.update(value);
        if (!out.write(value)) await new Promise((r) => out.once("drain", r));
        done += value.byteLength;
        downloading!.progress = done / total;
        if (Date.now() - last > 250) {
          last = Date.now();
          changed();
        }
      }
      await new Promise<void>((resolve, reject) => out.end((err?: Error | null) => (err ? reject(err) : resolve())));
      if (hash.digest("hex") !== f.sha256) {
        await rm(tmp, { force: true });
        throw new Error(`${f.path}: the file is damaged (checksum)`);
      }
      await rename(tmp, target);
    }
  })()
    .catch((err: unknown) => {
      failed = err instanceof Error ? err.message : String(err);
      log("main", `lyrics sync: model download: ${failed}`);
    })
    .finally(() => {
      downloading = null;
      // what is on disk now is what counts: check it again on the next question
      forgetModels();
      changed();
    });
  return syncStatus();
}

/** Removes both models (Settings → Lyrics, with Auto-sync off). */
export function deleteModel(): LyricsSyncStatus {
  if (!downloading) {
    stopWorker();
    for (const m of Object.keys(MODELS) as ModelName[]) {
      // it is on its way out: no need to look at the disk to say so
      complete.set(m, false);
      void rm(join(root(), MODELS[m].id), { recursive: true, force: true }).finally(forgetModels);
    }
  }
  return syncStatus();
}

// ---- the worker ------------------------------------------------------------------------------------------------------

let worker: UtilityProcess | null = null;
let idle: NodeJS.Timeout | null = null;
let nextId = 1;
const waiting = new Map<number, (r: Reply) => void>();

function stopWorker() {
  worker?.kill();
  worker = null;
}

function startWorker() {
  if (worker) return worker;
  const w = utilityProcess.fork(join(import.meta.dirname, "lyrics-worker.js"), [], { serviceName: "Moonwave lyrics sync" });
  w.on("message", (r: Reply) => waiting.get(r.id)?.(r));
  w.on("exit", (code) => {
    if (worker === w) worker = null;
    for (const [id, resolve] of waiting) resolve({ id, ok: false, error: `the worker stopped (${code})` });
    waiting.clear();
  });
  return (worker = w);
}

let workerModel: ModelName | null = null;

/**
 * A job for the worker: `pcm` is sent once per track (`audioKey` tells the worker which sound that is), and a second
 * job for the same track leaves it out — the worker still holds those samples, so 20–76 MB are not structured-cloned
 * across IPC again. `keepAudio` asks the worker to hold on to them for that fallback.
 */
function runJob(
  job: { pcm?: Float32Array; audioKey: string; keepAudio?: boolean },
  lines: string[],
  times?: number[],
): Promise<Reply> {
  if (idle) clearTimeout(idle);
  const id = nextId++;
  const m = current();
  // the other model is loaded: a fresh worker rather than both in memory
  if (worker && workerModel !== m) stopWorker();
  workerModel = m;
  const w = startWorker();
  return new Promise<Reply>((resolve) => {
    const timer = setTimeout(() => {
      // stuck: start over next time
      stopWorker();
      resolve({ id, ok: false, error: "took too long" });
    }, JOB_TIMEOUT_MS);
    waiting.set(id, (r) => {
      clearTimeout(timer);
      waiting.delete(id);
      resolve(r);
    });
    w.postMessage({
      id,
      root: root(),
      model: MODELS[m].id,
      audioKey: job.audioKey,
      lines,
      ...(job.pcm ? { pcm: job.pcm } : {}),
      ...(job.keepAudio ? { keepAudio: true } : {}),
      ...(times ? { times } : {}),
    } satisfies Job);
  }).finally(() => {
    if (idle) clearTimeout(idle);
    idle = setTimeout(stopWorker, IDLE_MS);
  });
}

// ---- answers -----------------------------------------------------------------------------------------------------

type Saved = { result: SyncResult | null; at: number };
let saved: JsonFile<{ byKey: Record<string, Saved> }> | null = null;
const savedFile = () => (saved ??= new JsonFile<{ byKey: Record<string, Saved> }>(join(app.getPath("userData"), "lyrics-sync.json"), { byKey: {} }, 1000));

/** The lines of plain words, as the page shows them: one per non-empty line. */
export const plainLines = (plain: string) =>
  plain
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

const keyOf = (q: SyncRequest) => `${ALIGN_VERSION}:${current()}:${q.trackId}:${q.source}:${q.lyricsId}:${q.times ? "check:" : ""}${createHash("sha1").update(q.plain).digest("hex").slice(0, 12)}`;

/** A song already worked out: its lines or its shift, null when the words didn't fit the song; undefined when not yet. */
export function syncedBefore(q: SyncRequest): SyncResult | null | undefined {
  return savedFile().get().byKey[keyOf(q)]?.result;
}

// one song at a time; the others wait their turn
let queue: Promise<unknown> = Promise.resolve();

/**
 * Plain words: placed in the song (their lines). A source's synced lines (`times`): checked at a few places, and the
 * shift or stretch most of them share (shared/fitTiming), or none — they are then left as they are.
 */
export function syncWords(q: SyncRequest, pcm: Float32Array): Promise<SyncResult | null> {
  const key = keyOf(q);
  const job = queue.then(async () => {
    const before = savedFile().get().byKey[key];
    if (before) return before.result;
    // checked here rather than trusted from an earlier status: a file can go between the two
    if (!haveModel(current(), true)) throw new Error("the model isn't downloaded");
    busy = true;
    changed();
    try {
      const lines = plainLines(q.plain);
      const times = q.times?.length === lines.length ? q.times : undefined;
      const audio = { pcm, audioKey: key, keepAudio: !!times };
      const r = await runJob(audio, lines, times);
      if (!r.ok) throw new Error(r.error);
      // the optional addon failed once and the worker fell back to JavaScript: worth a line in the diagnostics log
      if (r.nativeError) log("main", `lyrics sync: the native addon failed (${r.nativeError}), used the JavaScript path`);
      let result: SyncResult | null;
      if (times) {
        const heard = r.heard ?? [];
        let fit = fitTiming(
          heard.map((h) => h.source),
          heard.map((h) => h.heard),
        );
        log("main", `lyrics sync: track ${q.trackId}, ${r.language}, ${(r.ms / 1000).toFixed(1)} s, checked the source's timing: ${heard.length} lines heard, ${fit ? `× ${fit.scale.toFixed(3)} + ${fit.shift.toFixed(1)} s` : "no common timing"}`);
        // too few lines heard to be sure (fast, dense rap): the whole words placed in the song, and the timing that
        // most of the source's lines agree with
        // (the worker still holds this track's sound: only the words go over IPC again)
        if (!fit || heard.length < 5) {
          let all = await runJob({ audioKey: key }, lines);
          // the worker was replaced in between (a timeout, a crash): it has no sound to work on, so send it again
          if (!all.ok && all.error === "the sound is no longer in memory") all = await runJob({ pcm, audioKey: key }, lines);
          if (!all.ok) throw new Error(all.error);
          const placed = all.alignment!.lines;
          fit = placed.length === times.length ? fitTiming(times, placed.map((l) => l.t)) : null;
          log("main", `lyrics sync: track ${q.trackId}, matched the whole words in ${(all.ms / 1000).toFixed(1)} s: ${fit ? `× ${fit.scale.toFixed(3)} + ${fit.shift.toFixed(1)} s` : "no common timing"}`);
        }
        result = fit ?? { scale: 1, shift: 0 };
      } else {
        const a = r.alignment!;
        const ok = trustworthy(a);
        log("main", `lyrics sync: track ${q.trackId}, ${r.language}, ${(r.ms / 1000).toFixed(1)} s, ${a.lines.length} lines, confidence ${a.confidence.toFixed(2)}, coverage ${a.coverage.toFixed(2)}${ok ? "" : " — not used"}`);
        result = ok ? { lines: a.lines } : null;
      }
      const all = { ...savedFile().get().byKey, [key]: { result, at: Date.now() } };
      // the newest 500 songs
      const keys = Object.keys(all).sort((a, b) => all[a]!.at - all[b]!.at);
      for (const old of keys.slice(0, Math.max(0, keys.length - 500))) delete all[old];
      savedFile().patch({ byKey: all });
      return result;
    } finally {
      busy = false;
      changed();
    }
  });
  queue = job.catch(() => undefined);
  return job;
}

export function flushLyricsSync() {
  saved?.flush();
  stopWorker();
}
