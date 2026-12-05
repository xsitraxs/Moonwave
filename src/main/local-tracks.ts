import { access, mkdir, readdir, rm, stat, writeFile } from "node:fs/promises";
import { basename, extname, join } from "node:path";
import { app, dialog, protocol, shell, type BrowserWindow } from "electron";
import type { MusicProvider } from "@shared/provider";
import { isLocalTrack, LOCAL_TRACK_BASE, type StreamInfo, type Track, type TrackDetails } from "@shared/types";
import { ScError } from "./soundcloud";
import { JsonFile } from "./store/json-file";
import { serveFile } from "./system/background";
import { log } from "./system/log";

/**
 * Music from this computer (mp3, m4a, flac, ogg, wav), for oneself only: the files stay where they are, their tags give
 * the title, artist and cover, and they play from sclocal://file/<id>. Their ids sit far above SoundCloud's
 * (LOCAL_BASE + n, still plain safe integers), so the queue, history, playlists and lyrics take them as they are, while
 * whatever goes to SoundCloud, friends or rooms leaves them out — nobody else has the file.
 */
export const LOCAL_SCHEME = "sclocal";
const LOCAL_BASE = LOCAL_TRACK_BASE;
export { isLocalTrack };

const AUDIO: Record<string, string> = { ".mp3": "audio/mpeg", ".m4a": "audio/mp4", ".aac": "audio/aac", ".flac": "audio/flac", ".ogg": "audio/ogg", ".opus": "audio/ogg", ".wav": "audio/wav" };
const MAX_FILES = 5000;
const VERIFY_CONCURRENCY = 32;
const VERIFY_THROTTLE_MS = 30_000;

interface LocalFile {
  id: number;
  path: string;
  title: string;
  artist: string;
  durationMs: number;
  /** a cover was found in the tags (kept as local-covers/<id>.jpg) */
  cover: boolean;
  added: number;
}

let file: JsonFile<{ next: number; files: LocalFile[] }> | null = null;
const store = () => {
  if (!file) {
    file = new JsonFile<{ next: number; files: LocalFile[] }>(join(app.getPath("userData"), "local-tracks.json"), { next: 1, files: [] }, 500);
    // the files may have moved since they were added: check in the background, never on the caller's time
    verifyLocalFiles();
  }
  return file;
};
const covers = () => join(app.getPath("userData"), "local-covers");

/**
 * id -> file, kept in step with the store (rebuilt only when the store's files array is replaced, i.e. on a patch),
 * so byId stays O(1) however many files there are.
 */
const index = new Map<number, LocalFile>();
let indexedFiles: LocalFile[] | null = null;
function syncIndex(): Map<number, LocalFile> {
  const files = store().get().files;
  if (indexedFiles !== files) {
    index.clear();
    for (const f of files) index.set(f.id, f);
    indexedFiles = files;
  }
  return index;
}
const byId = (id: number) => syncIndex().get(id) ?? null;

/**
 * Paths a background check found missing. A file is assumed "ok" unless it is in here: checking every path with a
 * synchronous existsSync on each library read (up to 5,000 syscalls) blocked the main process, so existence is now
 * verified off the synchronous path (see verifyLocalFiles) and learned from failed serves/plays instead.
 */
const missingPaths = new Set<string>();
let verifying: Promise<void> | null = null;
let lastVerifyAt = 0;

/**
 * Checks every local file still exists, 32 at a time, without blocking anyone: throttled, and only one pass runs at
 * a time. Called when the store loads and when the library is asked for; the results land in missingPaths for the
 * next read (a file that vanished shows as blocked from then on, and one that came back clears).
 */
function verifyLocalFiles(): void {
  if (verifying) return;
  const now = Date.now();
  if (now - lastVerifyAt < VERIFY_THROTTLE_MS) return;
  lastVerifyAt = now;
  verifying = (async () => {
    const files = [...store().get().files];
    let next = 0;
    const workers = Array.from({ length: Math.min(VERIFY_CONCURRENCY, files.length) }, async () => {
      while (next < files.length) {
        const f = files[next++]!;
        try {
          await access(f.path);
          missingPaths.delete(f.path);
        } catch {
          missingPaths.add(f.path);
        }
      }
    });
    await Promise.all(workers);
  })().finally(() => {
    verifying = null;
  });
  void verifying.catch(() => undefined);
}

function toTrack(f: LocalFile): Track {
  return {
    id: f.id,
    title: f.title,
    artist: f.artist,
    user: { id: 0, username: f.artist, permalinkUrl: "" },
    durationMs: f.durationMs,
    artworkUrl: f.cover ? `${LOCAL_SCHEME}://cover/${f.id}` : null,
    waveformUrl: null,
    permalinkUrl: "",
    // a file moved or deleted since: shown, but it can't play (learned in the background, see missingPaths)
    playability: missingPaths.has(f.path) ? "blocked" : "ok",
  };
}

/** Every file added, newest first. */
export const localLibrary = (): Track[] => {
  verifyLocalFiles();
  return [...store().get().files].sort((a, b) => b.added - a.added).map(toTrack);
};

/** The files' tags read and kept; ones added before are skipped. How many were added. */
// Windows and macOS are case-insensitive; a case-sensitive file system treats /Music/A.mp3 and /music/a.mp3
// as different files, so the dedup key is lower-case only where the file system is
const pathKey = (path: string) => process.platform === "win32" ? path.toLowerCase() : path;

async function addPaths(paths: string[]): Promise<number> {
  // music-metadata is over a megabyte of parsers: loaded when local files are actually added, not at start
  const { parseFile } = await import("music-metadata");
  const s = store().get();
  const have = new Set(s.files.map((f) => pathKey(f.path)));
  const added: LocalFile[] = [];
  let next = s.next;
  let coversReady = false;
  for (const path of paths) {
    if (!AUDIO[extname(path).toLowerCase()] || have.has(pathKey(path))) continue;
    if (s.files.length + added.length >= MAX_FILES) break;
    const id = LOCAL_BASE + next++;
    const name = basename(path, extname(path));
    let title = name;
    let artist = "";
    let durationMs = 0;
    let cover = false;
    try {
      const meta = await parseFile(path, { duration: true });
      title = meta.common.title?.trim() || name;
      artist = meta.common.artist?.trim() || meta.common.albumartist?.trim() || "";
      durationMs = Math.round((meta.format.duration ?? 0) * 1000);
      const pic = meta.common.picture?.[0];
      if (pic && pic.data.length < 8 * 1024 * 1024) {
        if (!coversReady) {
          await mkdir(covers(), { recursive: true });
          coversReady = true;
        }
        await writeFile(join(covers(), `${id}.jpg`), pic.data);
        cover = true;
      }
    } catch (e) {
      log("main", `local file: tags not read (${extname(path)}): ${e instanceof Error ? e.message : String(e)}`);
    }
    // "Artist - Title" file names, when the tags say nothing
    if (!artist && / - /.test(title)) [artist, title] = [title.slice(0, title.indexOf(" - ")).trim(), title.slice(title.indexOf(" - ") + 3).trim()];
    added.push({ id, path, title: title.slice(0, 300), artist: (artist || "Unknown artist").slice(0, 200), durationMs, cover, added: Date.now() });
    missingPaths.delete(path);
    have.add(pathKey(path));
  }
  if (added.length) store().patch({ next, files: [...s.files, ...added] });
  return added.length;
}

/** Audio files under a folder (and its folders), up to the limit. */
async function walk(dir: string, out: string[] = [], depth = 0): Promise<string[]> {
  if (depth > 8 || out.length >= MAX_FILES) return out;
  let entries: import("node:fs").Dirent[];
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    if (out.length >= MAX_FILES) break;
    const p = join(dir, e.name);
    try {
      // a Dirent already says what a plain file or folder is; only a link needs its target looked at
      if (e.isDirectory()) await walk(p, out, depth + 1);
      else if (e.isFile()) {
        if (AUDIO[extname(e.name).toLowerCase()]) out.push(p);
      } else if (e.isSymbolicLink()) {
        const target = await stat(p);
        if (target.isDirectory()) await walk(p, out, depth + 1);
        else if (AUDIO[extname(e.name).toLowerCase()]) out.push(p);
      }
    } catch {
      /* unreadable: skipped */
    }
  }
  return out;
}

/** Files (or a whole folder) picked in a dialog; how many were added. */
export async function addLocalFiles(win: BrowserWindow | null, folder: boolean): Promise<number> {
  const options: Electron.OpenDialogOptions = folder
    ? { title: "Add a music folder", properties: ["openDirectory"] }
    : { title: "Add music", properties: ["openFile", "multiSelections"], filters: [{ name: "Music", extensions: Object.keys(AUDIO).map((e) => e.slice(1)) }] };
  const res = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options);
  if (res.canceled || !res.filePaths.length) return 0;
  return addPaths(folder ? await walk(res.filePaths[0]!) : res.filePaths);
}

/** Files dropped onto the window (paths from the page, checked here: audio files and folders only). */
export async function addDroppedFiles(paths: string[]): Promise<number> {
  const expanded: string[] = [];
  for (const p of paths) {
    try {
      expanded.push(...((await stat(p)).isDirectory() ? await walk(p) : [p]));
    } catch {
      expanded.push(p);
    }
  }
  return addPaths(expanded);
}

export function removeLocalTrack(id: number) {
  const f = byId(id);
  if (!f) return;
  missingPaths.delete(f.path);
  void rm(join(covers(), `${id}.jpg`), { force: true });
  store().patch({ files: store().get().files.filter((x) => x.id !== id) });
}

export async function showLocalTrack(id: number) {
  const f = byId(id);
  if (!f) return;
  try {
    await access(f.path);
    missingPaths.delete(f.path);
    shell.showItemInFolder(f.path);
  } catch {
    missingPaths.add(f.path);
  }
}

export const flushLocalTracks = () => file?.flush();

/** sclocal://file/<id> (the music, in pieces as asked) and sclocal://cover/<id>; only files added here. */
export function serveLocalTracks() {
  protocol.handle(LOCAL_SCHEME, async (req) => {
    const u = new URL(req.url);
    const id = Number(basename(u.pathname));
    const f = Number.isSafeInteger(id) ? byId(id) : null;
    if (!f) return new Response("not found", { status: 404 });
    if (u.host === "cover") return f.cover ? serveFile(join(covers(), `${id}.jpg`), null) : new Response("not found", { status: 404 });
    const res = await serveFile(f.path, req.headers.get("range"));
    // the file isn't where it was: remember, so the library shows it as blocked without re-checking everything
    if (res.status === 404) missingPaths.add(f.path);
    return res;
  });
}

/**
 * The provider with this computer's music in it: local ids are answered here (their tracks, streams, details), and
 * SoundCloud is asked only about its own.
 */
export function withLocalTracks(p: MusicProvider): MusicProvider {
  const local = (id: number) => {
    const f = byId(id);
    if (!f) throw new ScError("not_found", "This file isn't in Moonwave any more");
    return f;
  };
  const own: Partial<MusicProvider> = {
    async getTracks(ids: number[]): Promise<Track[]> {
      const sc = ids.filter((id) => !isLocalTrack(id));
      const found = new Map((sc.length ? await p.getTracks(sc) : []).map((t) => [t.id, t]));
      for (const id of ids) if (isLocalTrack(id)) {
        const f = byId(id);
        if (f) found.set(id, toTrack(f));
      }
      return ids.map((id) => found.get(id)).filter((t): t is Track => !!t);
    },
    async getStreamUrl(id: number): Promise<StreamInfo> {
      if (!isLocalTrack(id)) return p.getStreamUrl(id);
      const f = local(id);
      try {
        await access(f.path);
        missingPaths.delete(f.path);
      } catch {
        missingPaths.add(f.path);
        throw new ScError("not_found", "The file isn't where it was — moved or deleted");
      }
      return { url: `${LOCAL_SCHEME}://file/${id}`, protocol: "progressive", mime: AUDIO[extname(f.path).toLowerCase()] ?? "audio/mpeg", snipped: false };
    },
    async getTrackDetails(id: number): Promise<TrackDetails> {
      if (!isLocalTrack(id)) return p.getTrackDetails(id);
      const f = local(id);
      return { track: toTrack(f), plays: null, likes: null, reposts: null, comments: null, genre: null, createdAt: new Date(f.added).toISOString(), releaseDate: null, label: null, description: null, tags: [] };
    },
    async getAlternatives(id: number, deep?: boolean): Promise<Track[]> {
      return isLocalTrack(id) ? [] : p.getAlternatives(id, deep);
    },
    async getRelated(id: number): Promise<Track[]> {
      return isLocalTrack(id) ? [] : p.getRelated(id);
    },
    async like(id: number) {
      if (isLocalTrack(id)) throw new ScError("unknown", "A file from this computer can't be liked on SoundCloud");
      return p.like(id);
    },
    async unlike(id: number) {
      if (!isLocalTrack(id)) return p.unlike(id);
    },
  };
  // everything else goes to SoundCloud's provider itself (bound: its methods keep their own `this`)
  return new Proxy(p, {
    get(target, key, receiver) {
      if (typeof key === "string" && key in own) return own[key as keyof MusicProvider];
      const v: unknown = Reflect.get(target, key, receiver);
      return typeof v === "function" ? (v as (...a: unknown[]) => unknown).bind(target) : v;
    },
  });
}
