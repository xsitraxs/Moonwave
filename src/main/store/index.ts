import { join } from "node:path";
import { app } from "electron";
import { RENDERER_DEFAULTS, withPrefDefaults, type Prefs, type RendererState } from "@shared/ipc";
import type { Track } from "@shared/types";
import { log } from "../system/log";
import { JsonFile } from "./json-file";

export interface MainState {
  /** api-v2 client_id scraped from soundcloud.com, with the time it was found */
  clientId: { value: string; at: number } | null;
  renderer: RendererState;
  /** where the proxy's "auto" mode sent SoundCloud last: the user's own connection or Moonwave's proxy */
  proxyRoute?: "own" | "ours";
  /** Windows: set once AudioService crashed with STATUS_BREAKPOINT so subsequent starts disable AudioServiceSandbox */
  winAudioSandboxOff?: boolean;
  /** Windows: set once AudioService still crashed with STATUS_BREAKPOINT while AudioServiceSandbox was already off (and runtime files were intact), so subsequent starts disable AudioServiceOutOfProcess */
  winAudioInProcess?: boolean;
  /** Windows: set once the sandboxed GPU process crashed with STATUS_BREAKPOINT so subsequent starts pass --disable-gpu-sandbox */
  winGpuSandboxOff?: boolean;
}

/**
 * Playback state that changes while music plays: the listening history (up to 300 full tracks) and where each
 * recently interrupted track stopped. It lives in its own file (playback-state.json), so the every-5-seconds
 * progress writes never serialize all of settings.json — and settings.json stays tiny.
 */
export interface PlaybackState {
  history: Track[];
  trackProgress: Record<string, number>;
}

let file: JsonFile<MainState> | null = null;
let playbackFile: JsonFile<PlaybackState> | null = null;
let migrated = false;

/** settings.json in userData. Created lazily: the path is only known once the app is ready. */
export function store() {
  file ??= new JsonFile<MainState>(join(app.getPath("userData"), "settings.json"), { clientId: null, renderer: RENDERER_DEFAULTS }, 400, (m) => log("main", m));
  return file;
}

/** playback-state.json in userData (see PlaybackState). Created lazily, like the settings store. */
export function playbackStore() {
  playbackFile ??= new JsonFile<PlaybackState>(join(app.getPath("userData"), "playback-state.json"), { history: [], trackProgress: {} }, 1500, (m) => log("main", m));
  return playbackFile;
}

/**
 * One-time move of history/trackProgress out of settings.json (written there by older versions, and by the folder
 * bringOverOldData copies over): when playback-state.json is still empty, it is seeded from settings; either way the
 * values are emptied inside settings' renderer, so the next settings write persists a tiny settings.json.
 */
function migratePlayback() {
  if (migrated) return;
  migrated = true;
  const settings = store();
  const playback = playbackStore();
  const renderer = settings.get().renderer;
  const inSettings = {
    history: renderer?.history ?? [],
    trackProgress: renderer?.trackProgress ?? {},
  };
  const hasInSettings = inSettings.history.length > 0 || Object.keys(inSettings.trackProgress).length > 0;
  if (!hasInSettings) return;
  const current = playback.get();
  const seed: Partial<PlaybackState> = {};
  if (!current.history.length && inSettings.history.length) seed.history = inSettings.history;
  if (!Object.keys(current.trackProgress).length && Object.keys(inSettings.trackProgress).length) seed.trackProgress = inSettings.trackProgress;
  if (Object.keys(seed).length) playback.patch(seed);
  settings.patch({ renderer: { ...RENDERER_DEFAULTS, ...renderer, history: [], trackProgress: {} } });
}

/** The complete renderer state: settings from settings.json, history and track progress from playback-state.json. */
export function rendererState(): RendererState {
  migratePlayback();
  return {
    ...RENDERER_DEFAULTS,
    ...store().get().renderer,
    history: playbackStore().get().history ?? [],
    trackProgress: playbackStore().get().trackProgress ?? {},
  };
}

/**
 * Routes a renderer patch to the file that owns each key: history/trackProgress go to playback-state.json (without
 * touching settings.json at all), everything else (volume, muted, quality, saved profiles, pinned playlists, search
 * history, prefs, the player snapshot) goes to settings.json — and only when such a key is actually present.
 */
export function patchRenderer(patch: Partial<RendererState>) {
  migratePlayback();
  const playbackPatch: Partial<PlaybackState> = {};
  if ("history" in patch) playbackPatch.history = patch.history ?? [];
  if ("trackProgress" in patch) playbackPatch.trackProgress = patch.trackProgress ?? {};
  if (Object.keys(playbackPatch).length) playbackStore().patch(playbackPatch);

  const { history: _history, trackProgress: _trackProgress, ...settingsPatch } = patch;
  if (Object.keys(settingsPatch).length) {
    const s = store();
    s.patch({ renderer: { ...RENDERER_DEFAULTS, ...s.get().renderer, ...settingsPatch, history: [], trackProgress: {} } });
  }
}

/** Playback state out now, synchronously (on quit, so progress and history survive however the app goes away). */
export function flushPlayback() {
  migratePlayback();
  playbackFile?.flush();
}

/** Both stores out now, synchronously: settings first, then playback (see flushPlayback). */
export function flushStore() {
  migratePlayback();
  store().flush();
  playbackFile?.flush();
}

/** The Settings screen's values, with defaults for anything a newer version added. */
export function prefs(): Prefs {
  return withPrefDefaults(store().get().renderer?.prefs);
}
