import { randomUUID } from "node:crypto";
import { join as joinPath } from "node:path";
import { app, nativeImage, net, Notification, type BrowserWindow } from "electron";
import type { Look } from "@shared/ipc";
import { sanitizeThemeCss } from "@shared/themeCss";
import { cleanThemeLook, type Friends, type Message, type RoomInvite, type SocialProfile, type SocialStatus, type SocialTrack, type SocialUpdate, type ThemeLook, type WsPage, type WsReported, type WsSort, type WsThemeFull, type SharedPlaylist } from "@shared/social";
import { ScError } from "./soundcloud";
import { NowPublisher } from "./social-now";
import { prefs } from "./store";
import { JsonFile } from "./store/json-file";
import { forgetSecret, getSecret, setSecret } from "./store/secrets";
import { readBackground, saveBackground } from "./system/background";
import { log } from "./system/log";
import { appIcon, showWindow } from "./system/tray";
import { send } from "./windows/main-window";

/**
 * Moonwave's own server (server/README.md): the messenger, the workshop, the user count. The address comes with the
 * build (server.local.json); in development SC_API may point at a local one. The device's secret is kept encrypted;
 * the page never sees it or the server's address beyond picture links.
 */
const BASE = (!app.isPackaged && process.env.SC_API?.replace(/\/$/, "")) || __SC_API__;

let win: () => BrowserWindow | null = () => null;
let profile: SocialProfile | null = null;
let friends: Friends | null = null;
let timer: ReturnType<typeof setInterval> | null = null;

// Profile and identity changes cannot interleave their pause/drain/update/resume sequences.
let identityWrites: Promise<void> = Promise.resolve();
function serialIdentity<T>(work: () => Promise<T>): Promise<T> {
  const result = identityWrites.then(work);
  identityWrites = result.then(() => undefined, () => undefined);
  return result;
}

// ---- small local state: where the last poll stopped, the install id for the count -------------------------------

interface Local {
  since: number;
  v: number;
  install: string;
  pinged: string;
}
const localPath = () => joinPath(app.getPath("userData"), "social.json");
let localFile: JsonFile<Local> | null = null;
const localStore = () =>
  (localFile ??= new JsonFile<Local>(localPath(), { since: 0, v: -1, install: "", pinged: "" }, 1000, (m) => log("main", m)));

function loc(): Readonly<Local> {
  const s = localStore();
  if (!s.get().install) s.patch({ install: randomUUID() });
  return s.get();
}

/** social.json out now, synchronously (on quit). */
export function flushSocial() {
  localFile?.flush();
}

// ---- requests -----------------------------------------------------------------------------------------------------

export async function api<T>(
  method: string,
  path: string,
  opts: { body?: unknown; raw?: Buffer; auth?: boolean; timeout?: number; admin?: string; headers?: Record<string, string>; binary?: boolean } = {},
): Promise<T> {
  if (!BASE) throw new ScError("unavailable", "no server in this build");
  // what this app can do: the server sends room invitations only to apps that can join
  const headers: Record<string, string> = { "user-agent": `moonwave/${app.getVersion()}`, "x-sc-features": "rooms" };
  const secret = getSecret("socialSecret");
  if (opts.admin) headers.authorization = `Admin ${opts.admin}`;
  else if (opts.auth !== false && secret) headers.authorization = `Bearer ${secret}`;
  if (opts.body !== undefined) headers["content-type"] = "application/json";
  Object.assign(headers, opts.headers);
  let res: Response;
  try {
    res = await net.fetch(BASE + path, {
      method,
      headers,
      body: opts.raw ? new Uint8Array(opts.raw) : opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
      signal: AbortSignal.timeout(opts.timeout ?? 15_000),
    });
  } catch {
    throw new ScError("offline", "Moonwave's server didn't answer");
  }
  // the backup's sealed bytes
  if (opts.binary && res.ok) return (await res.arrayBuffer()) as T;
  const text = await res.text();
  const data = text && res.headers.get("content-type")?.includes("json") ? (JSON.parse(text) as unknown) : null;
  if (res.ok) return data as T;
  const message = (data as { error?: string } | null)?.error ?? `HTTP ${res.status}`;
  if (res.status === 401 && opts.auth !== false && secret && !opts.admin) {
    // the server doesn't know this device (its data was reset, or the profile was deleted elsewhere)
    setSecret("socialSecret", null);
    profile = null;
  }
  throw new ScError(res.status === 401 ? "unauthorized" : res.status === 429 ? "rate_limited" : res.status === 404 ? "not_found" : "unknown", message, res.status);
}

export const joined = () => !!BASE && !!getSecret("socialSecret");
/** the friend code's secret, for the backup (main/backup) */
export const friendSecret = () => getSecret("socialSecret");
/** A friend code from a backup becomes this computer's (the old one, if any, stays among the sealed old secrets). */
export async function adoptFriendSecret(secret: string) {
  await serialIdentity(async () => {
    await nowPublisher.pause();
    nowSession = null;
    try {
      setSecret("socialSecret", secret);
      profile = null;
      friends = null;
      await status().catch(() => undefined);
    } finally { nowPublisher.resume(); }
  });
}
/** the server's address and the device's secret, for a room's event stream (main/rooms.ts) */
export const serverBase = () => BASE;
export const myCode = () => profile?.code ?? "";
export const friendName = (code: string) => friends?.friends.find((f) => f.code === code)?.name || code;
const needProfile = () => {
  if (!joined()) throw new ScError("unauthorized", "no profile yet");
};

// ---- the messenger ------------------------------------------------------------------------------------------------

export async function status(): Promise<SocialStatus> {
  if (!BASE) return { available: false, profile: null };
  if (joined() && !profile) {
    try {
      profile = await api<SocialProfile>("GET", "/v1/me");
    } catch (e) {
      // offline: show what we know (the code is in the secret's profile cache next time)
      if (!(e instanceof ScError) || e.code !== "unauthorized") throw e;
    }
  }
  return { available: true, profile };
}

export async function join(name: string): Promise<SocialStatus> {
  if (joined()) return status();
  const r = await api<{ code: string; secret: string; name: string }>("POST", "/v1/register", { body: { name }, auth: false });
  setSecret("socialSecret", r.secret);
  profile = { code: r.code, name: r.name, shareNow: false };
  localStore().patch({ since: 0, v: -1 });
  startPolling();
  return { available: true, profile };
}

export async function updateProfile(patch: { name?: string; shareNow?: boolean }): Promise<SocialStatus> {
  return serialIdentity(async () => {
    needProfile();
    if (patch.shareNow === undefined) {
      profile = await api<SocialProfile>("PUT", "/v1/me", { body: patch });
    } else {
      await nowPublisher.pause();
      nowSession = null;
      try { profile = await api<SocialProfile>("PUT", "/v1/me", { body: patch }); }
      finally { nowPublisher.resume(); }
    }
    return { available: true, profile };
  });
}

export async function leave(): Promise<SocialStatus> {
  return serialIdentity(async () => {
    await nowPublisher.pause();
    nowSession = null;
    try {
      if (joined()) await api("DELETE", "/v1/me");
      // the profile is deleted on the server: no copy of its secret has any use left on this computer
      forgetSecret("socialSecret");
      profile = null;
      friends = null;
      localStore().patch({ since: 0, v: -1 });
      return { available: !!BASE, profile: null };
    } finally { nowPublisher.resume(); }
  });
}

export async function getFriends(): Promise<Friends> {
  needProfile();
  return (friends = await api<Friends>("GET", "/v1/friends"));
}

export async function friendAction(kind: "add" | "accept" | "remove", code: string): Promise<Friends> {
  needProfile();
  const c = encodeURIComponent(code.trim());
  friends =
    kind === "add"
      ? await api<Friends>("POST", "/v1/friends", { body: { code } })
      : kind === "accept"
        ? await api<Friends>("POST", `/v1/friends/${c}/accept`)
        : await api<Friends>("DELETE", `/v1/friends/${c}`);
  return friends;
}

/** `playlist`: one of my own playlists goes with it, `track` being its first track (what older apps show) */
export async function sendTrack(codes: string[], track: SocialTrack, playlist?: SharedPlaylist): Promise<number[]> {
  needProfile();
  return (await api<{ ids: number[] }>("POST", "/v1/send", { body: { to: codes, track, ...(playlist ? { playlist } : {}) } })).ids;
}

export async function chat(code: string, before?: number): Promise<Message[]> {
  needProfile();
  const r = await api<{ messages: Message[] }>("GET", `/v1/chat/${encodeURIComponent(code)}${before ? `?before=${before}` : ""}`);
  return r.messages;
}

export async function recent(): Promise<Message[]> {
  if (!joined()) return [];
  return (await api<{ messages: Message[] }>("GET", "/v1/recent")).messages;
}

export async function seen(code: string) {
  needProfile();
  await api("POST", `/v1/chat/${encodeURIComponent(code)}/seen`);
}

export async function setState(id: number, state: "heard" | "liked" | "queued" | "saved") {
  needProfile();
  await api("POST", `/v1/messages/${id}/state`, { body: { state } });
}

let nowSession: { generation: number; seq: number } | null = null;
const nowPublisher = new NowPublisher<SocialTrack | null>(async (track) => {
  if (!nowSession) {
    const session = await api<{ generation: number }>("POST", "/v1/me/now/session");
    nowSession = { generation: session.generation, seq: 0 };
  }
  const session = nowSession;
  try {
    await api("PUT", "/v1/me/now", { body: { track, generation: session.generation, seq: ++session.seq } });
  } catch (e) {
    if (e instanceof ScError && e.message === "now session expired") nowSession = null;
    throw e;
  }
});
export async function now(track: SocialTrack | null) {
  if (!joined() || !profile?.shareNow) return;
  await nowPublisher.update(track);
}

// ---- polling and pop-ups ------------------------------------------------------------------------------------------

let polling = false;

export async function poll() {
  if (!joined() || polling) return;
  polling = true;
  try {
    const s = loc();
    const first = s.v === -1;
    const u = await api<SocialUpdate>("GET", `/v1/updates?since=${s.since}&v=${s.v}`);
    // the poll's place is only written when it actually moved: an empty answer (nothing new) touches no disk at all
    let since = s.since;
    let v = s.v;
    if (u.friends) {
      friends = u.friends;
      v = u.friends.v;
    }
    if (u.messages.length) {
      since = Math.max(since, ...u.messages.map((m) => m.id));
      // the very first poll after joining or reinstalling only catches up, without pop-ups
      if (!first) void popups(u.messages);
    }
    for (const inv of u.invites ?? []) {
      if (shownInvites.has(`${inv.room}:${inv.at}`)) continue;
      shownInvites.add(`${inv.room}:${inv.at}`);
      if (!first) invitePopup(inv);
    }
    if (since !== s.since || v !== s.v) localStore().patch({ since, v });
    send(win(), "social:update", u);
  } catch (e) {
    if (!(e instanceof ScError) || e.code !== "offline") log("main", `social poll: ${e instanceof Error ? e.message : String(e)}`);
  } finally {
    polling = false;
  }
}

async function popups(messages: Message[]) {
  const w = win();
  if (!prefs().socialPopups || !Notification.isSupported() || (w?.isVisible() && w.isFocused())) return;
  const byFriend = new Map<string, Message[]>();
  for (const m of messages) if (m.from) byFriend.set(m.from, [...(byFriend.get(m.from) ?? []), m]);
  for (const [code, list] of byFriend) {
    const who = friends?.friends.find((f) => f.code === code)?.name || code;
    const first = list[0]!.track;
    let icon = appIcon();
    if (first.artworkUrl && /^https:\/\/[a-z0-9.-]+\.sndcdn\.com\//.test(first.artworkUrl)) {
      try {
        const r = await net.fetch(first.artworkUrl.replace(/-(large|t\d+x\d+)\./, "-t300x300."), { signal: AbortSignal.timeout(4000) });
        if (r.ok) icon = nativeImage.createFromBuffer(Buffer.from(await r.arrayBuffer()));
      } catch {
        /* the app icon then */
      }
    }
    const n = new Notification({
      title: list.length > 1 ? `${who} sent you ${list.length} tracks` : `${who} sent you a track`,
      body: `${first.title} — ${first.artist}`,
      icon,
      silent: false,
    });
    n.on("click", () => {
      showWindow(win());
      send(win(), "social:open", code);
    });
    n.show();
  }
}

/** invitations already announced (this run): each pops up once */
const shownInvites = new Set<string>();

function invitePopup(inv: RoomInvite) {
  const w = win();
  if (!prefs().socialPopups || !Notification.isSupported() || (w?.isVisible() && w.isFocused())) return;
  const n = new Notification({
    title: `${inv.name || inv.by} invites you to listen together`,
    body: inv.track ? `Now: ${inv.track.title} — ${inv.track.artist}` : "Open Moonwave to join",
    icon: appIcon(),
  });
  n.on("click", () => {
    showWindow(win());
    send(win(), "social:open", inv.by);
  });
  n.show();
}

// ---- what Moonwave is playing --------------------------------------------------------------------------------------

/** A track played for a while: its id to the server, anonymously (no device secret goes with it). */
export async function listened(trackId: number) {
  if (!BASE || !prefs().shareListening) return;
  await api("POST", "/v1/listening", { body: { id: trackId }, auth: false }).catch(() => undefined);
}

export async function listening(): Promise<{ id: number; at: number; plays: number }[]> {
  if (!BASE) return [];
  return (await api<{ tracks: { id: number; at: number; plays: number }[] }>("GET", "/v1/listening", { auth: false })).tracks;
}

/** Polls a little sooner when something is expected (an invitation just sent, a room just left). */
export function pollSoon() {
  setTimeout(() => void poll(), 1500);
}

function startPolling() {
  if (timer || !joined()) return;
  timer = setInterval(() => void poll(), 20_000);
  void poll();
}

// ---- the anonymous count ------------------------------------------------------------------------------------------

/** Count me as a user (Settings); the start check on GitHub's machines (SC_NO_COUNT) is nobody */
const counted = () => !!BASE && prefs().countMe && !process.env.SC_NO_COUNT;

async function ping() {
  if (!counted()) return;
  const s = loc();
  const today = new Date().toISOString().slice(0, 10);
  if (s.pinged === today) return;
  try {
    await api("POST", "/v1/ping", { body: { install: s.install, version: app.getVersion() }, auth: false });
    localStore().patch({ pinged: today });
  } catch {
    /* tomorrow, or on the next start */
  }
}

// ---- the workshop -------------------------------------------------------------------------------------------------

const withPreview = <T extends { id: string }>(t: T) => ({ ...t, previewUrl: `${BASE}/v1/themes/${t.id}/preview` });

export async function wsList(sort: WsSort, page: number, q: string, mine: boolean): Promise<WsPage> {
  const qs = new URLSearchParams({ sort, page: String(page), q, ...(mine ? { mine: "1" } : {}) });
  const r = await api<WsPage>("GET", `/v1/themes?${qs}`);
  return { ...r, themes: r.themes.map(withPreview) };
}

export async function wsGet(id: string): Promise<WsThemeFull> {
  return withPreview(await api<WsThemeFull>("GET", `/v1/themes/${encodeURIComponent(id)}`));
}

function themeLook(l: Look): ThemeLook {
  return { design: l.design, bg: l.bg, bgBlur: l.bgBlur, bgDim: l.bgDim, bgReact: l.bgReact, panelOpacity: l.panelOpacity, panelBlur: l.panelBlur, neutralBg: l.neutralBg, accent: l.accent, surface: l.surface };
}

/** The picture of the look a theme is shown with: taken while the page has stepped aside (the background shows). */
let preview: Buffer | null = null;
export async function wsCapture() {
  const w = win();
  if (!w) throw new ScError("unknown", "no window");
  const shot = await w.webContents.capturePage();
  preview = shot.resize({ width: Math.min(1200, shot.getSize().width) }).toJPEG(84);
}

/** Publish the current look: the theme, its background (optional), then the picture taken by wsCapture. */
export async function wsPublish(t: { name: string; description: string; withBackground: boolean; video?: Uint8Array }): Promise<string> {
  needProfile();
  const look = prefs().look;
  // a big video comes fitted to 25 MB by the page (2K, shortened to a smooth loop when needed)
  const bg = !t.withBackground || look.bg !== "file" ? null : t.video ? { data: Buffer.from(t.video), ext: "mp4" } : await readBackground(look.bgFile);
  if (bg && bg.data.length > 25 * 1024 * 1024) throw new ScError("unknown", "The background is too big for the workshop (25 MB at most)");
  const picture = preview;
  if (!picture) throw new ScError("unknown", "no picture of the look");
  preview = null;
  const { id } = await api<{ id: string }>("POST", "/v1/themes", { body: { name: t.name, description: t.description, look: { ...themeLook(look), bg: look.bg === "file" && !bg ? "liquid" : look.bg }, css: "" } });
  if (bg) await api("PUT", `/v1/themes/${id}/background`, { raw: bg.data, timeout: 120_000 });
  await api("PUT", `/v1/themes/${id}/preview`, { raw: picture, timeout: 60_000 });
  return id;
}

const EXT: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/webp": "webp", "video/mp4": "mp4", "video/webm": "webm" };

/** Download a theme and its background; the look to apply (the machine's own "lite" stays). */
export async function wsInstall(id: string): Promise<Look> {
  const t = await wsGet(id);
  const current = prefs().look;
  // only the knobs a theme sets, in range: the look is spread into this machine's settings below
  const look = cleanThemeLook(t.look, themeLook(current));
  let file = { bgFile: current.bgFile, bgFileType: current.bgFileType };
  let bg = look.bg;
  if (t.background && EXT[t.background]) {
    const res = await net.fetch(`${BASE}/v1/themes/${encodeURIComponent(id)}/background`, { signal: AbortSignal.timeout(180_000) });
    if (!res.ok) throw new ScError("unknown", "The theme's background didn't download");
    const saved = await saveBackground(Buffer.from(await res.arrayBuffer()), EXT[t.background]!);
    file = { bgFile: saved.file, bgFileType: saved.type };
  } else if (bg === "file") bg = "liquid";
  if (joined()) void api("POST", `/v1/themes/${encodeURIComponent(id)}/install`).catch(() => undefined);
  // the theme's own CSS travels with the look; main checks it again before it reaches the page (shared/themeCss.ts),
  // and an older theme with no sheet just sets none
  const { css, dropped } = sanitizeThemeCss(t.css ?? "");
  if (dropped.length) log("main", `theme: ${dropped.length} declaration(s) of "${t.name}" left out (${dropped[0]!.reason})`);
  // themes from the old night design come in as studio ones
  return { ...current, ...look, design: "studio", surface: look.surface ?? "", bg, ...file, lite: current.lite, css };
}

export async function wsLike(id: string) {
  needProfile();
  const r = await api<{ likes: number; liked: boolean }>("POST", `/v1/themes/${encodeURIComponent(id)}/like`);
  return { likes: r.likes, liked: r.liked };
}

export async function wsReport(id: string, reason: string) {
  needProfile();
  await api("POST", `/v1/themes/${encodeURIComponent(id)}/report`, { body: { reason } });
}

/** `moderator`: someone else's theme, deleted with the moderator's key (Settings → Friends) */
export async function wsDelete(id: string, moderator = false) {
  const key = moderator ? getSecret("moderatorToken") : null;
  if (moderator && !key) throw new ScError("unauthorized", "no moderator key on this computer");
  if (!key) needProfile();
  await api("DELETE", `/v1/themes/${encodeURIComponent(id)}`, key ? { admin: key } : {});
}

// ---- lyrics people made -------------------------------------------------------------------------------------------

/** The approved lyrics of a track (null: none). Quick: the words wait for it. */
export async function approvedLyrics(trackId: number): Promise<{ lrc: string; by: string } | null> {
  if (!BASE) return null;
  try {
    return await api<{ lrc: string; by: string }>("GET", `/v1/lyrics/${trackId}`, { auth: false, timeout: 4000 });
  } catch (e) {
    if (e instanceof ScError && e.code === "not_found") return null;
    throw e;
  }
}

export async function suggestLyrics(body: { track: number; title: string; artist: string; durationMs: number; lrc: string }): Promise<string> {
  needProfile();
  return (await api<{ status: string }>("POST", "/v1/lyrics", { body })).status;
}

export async function lyricsStatus(trackId: number): Promise<string> {
  if (!joined()) return "";
  return (await api<{ status: string }>("GET", `/v1/lyrics/mine?track=${trackId}`)).status;
}

function moderatorKey() {
  const key = getSecret("moderatorToken");
  if (!key) throw new ScError("unauthorized", "no moderator key on this computer");
  return key;
}

export async function reviewLyrics() {
  return (await api<{ lyrics: { id: number; track: number; title: string; artist: string; durationMs: number; lrc: string; created: number; by: string; byCode: string; replaces: boolean }[] }>("GET", "/v1/admin/lyrics", { admin: moderatorKey() })).lyrics;
}

export async function decideLyrics(id: number, approve: boolean) {
  await api("POST", `/v1/admin/lyrics/${id}/${approve ? "approve" : "reject"}`, { admin: moderatorKey() });
}

// ---- moderation ---------------------------------------------------------------------------------------------------

/**
 * Reported and hidden themes for the moderator, the most reported first. A hidden theme's preview is served to the
 * moderator only, so it comes along as a data: picture (the page's <img> can't send the key).
 */
export async function wsReports(): Promise<WsReported[]> {
  const key = moderatorKey();
  const { themes } = await api<{ themes: Omit<WsReported, "previewUrl">[] }>("GET", "/v1/admin/themes", { admin: key });
  return Promise.all(
    themes.map(async (t) => {
      if (!t.hidden) return withPreview(t);
      try {
        const bytes = await api<ArrayBuffer>("GET", `/v1/themes/${t.id}/preview`, { admin: key, binary: true });
        return { ...t, previewUrl: `data:image/jpeg;base64,${Buffer.from(bytes).toString("base64")}` };
      } catch {
        return { ...t, previewUrl: "" };
      }
    }),
  );
}

/** Hides a reported theme, or keeps it: shown again with its reports cleared. */
export async function wsModerate(id: string, hide: boolean) {
  await api("POST", `/v1/admin/themes/${encodeURIComponent(id)}/${hide ? "hide" : "keep"}`, { admin: moderatorKey() });
}

/** whether this computer holds the workshop moderator's key */
export const isModerator = () => !!getSecret("moderatorToken");

/** Keeps the moderator's key after the server accepts it (a wrong one is "not found"); null forgets it. */
export async function setModerator(key: string | null): Promise<boolean> {
  if (!key) {
    setSecret("moderatorToken", null);
    return false;
  }
  await api("GET", "/v1/admin/themes", { admin: key });
  setSecret("moderatorToken", key);
  return true;
}

// ---- start --------------------------------------------------------------------------------------------------------

/** "Still on", every 5 minutes while the app runs (Count me as a user): how many people use Moonwave at once. */
function stillOn() {
  if (!counted()) return;
  void api("POST", "/v1/online", { body: { install: loc().install }, auth: false, timeout: 10_000 }).catch(() => undefined);
}

export function initSocial(getWindow: () => BrowserWindow | null) {
  win = getWindow;
  if (!BASE) return;
  startPolling();
  setTimeout(() => void ping(), 30_000);
  setInterval(() => void ping(), 6 * 60 * 60_000);
  setTimeout(stillOn, 20_000);
  setInterval(stillOn, 5 * 60_000);
}
