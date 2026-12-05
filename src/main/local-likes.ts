import { join } from "node:path";
import { app } from "electron";
import type { MusicProvider } from "@shared/provider";
import type { Playlist } from "@shared/types";
import { JsonFile } from "./store/json-file";
import { localLikesProvider, type LocalLikes } from "./local-likes-pages";

export { LOCAL_CURSOR, LOCAL_PAGE, SC_START_CURSOR, cursorPlan } from "./local-likes-pages";

/**
 * Likes kept on this computer (Settings → Playback → Keep likes on this computer, on by default): ♥ never goes to
 * SoundCloud — its bot protection asked for a check on likes, and the check page cost people their sign-in. "Liked
 * tracks" shows them first, then the account's SoundCloud likes; un-♥-ing one of those hides it here (SoundCloud keeps
 * it). Files from this computer can be liked too. The backup (main/backup) carries them to another computer.
 *
 * The shape (LocalLikes) and paging through them live in local-likes-pages.ts, where npm test can reach them.
 */
export type LikesData = LocalLikes;

let file: JsonFile<LikesData> | null = null;
const store = () => (file ??= new JsonFile<LikesData>(join(app.getPath("userData"), "local-likes.json"), { liked: [], hidden: [] }, 500));
export const flushLocalLikes = () => file?.flush();

/** Everything about them, for the backup. */
export const likesData = (): LikesData => store().get();

/** Likes from a backup, added to these (nothing here is lost); how many were new. */
export function mergeLikes(from: LikesData): number {
  const have = store().get();
  const ids = new Set(have.liked.map((l) => l.id));
  const added = (Array.isArray(from.liked) ? from.liked : [])
    .filter((l) => Number.isSafeInteger(l?.id) && l.id > 0 && !ids.has(l.id))
    .map((l) => ({ id: l.id, at: Number.isFinite(l.at) && l.at > 0 ? Math.min(l.at, Date.now() + 1e12) : Date.now() }));
  const hidden = [...new Set([...have.hidden, ...(Array.isArray(from.hidden) ? from.hidden.filter((x) => Number.isSafeInteger(x) && x > 0) : [])])];
  const lists = new Set((have.playlists ?? []).map((l) => l.playlist.id));
  const addedLists = (Array.isArray(from.playlists) ? from.playlists : [])
    .filter((l) => typeof l?.playlist?.id === "string" && !lists.has(l.playlist.id))
    .map((l) => ({ playlist: { ...l.playlist, relation: "liked" as const }, at: Number.isFinite(l.at) && l.at > 0 ? Math.min(l.at, Date.now() + 1e12) : Date.now() }));
  const hiddenPlaylists = [...new Set([...(have.hiddenPlaylists ?? []), ...(Array.isArray(from.hiddenPlaylists) ? from.hiddenPlaylists.filter((x) => typeof x === "string") : [])])];
  store().patch({ liked: [...added, ...have.liked].sort((a, b) => a.at - b.at), hidden, playlists: [...addedLists, ...(have.playlists ?? [])].sort((a, b) => a.at - b.at), hiddenPlaylists });
  if (added.length || addedLists.length) changed();
  return added.length + addedLists.length;
}

// ---- albums and playlists -----------------------------------------------------------------------------------------
// ♥ on an album or a playlist keeps it here, whatever the setting: SoundCloud's bot protection refuses playlist
// changes from the app (see own playlists), so nothing is sent there.

/** The ones ♥-ed here, newest first. */
export const savedPlaylists = (): Playlist[] => [...(store().get().playlists ?? [])].reverse().map((l) => l.playlist);

/** A SoundCloud list of the account's playlists without the ones un-♥-ed here and the ones ♥-ed here too (they come first). */
export function visiblePlaylists(items: Playlist[]): Playlist[] {
  const skip = new Set([...(store().get().hiddenPlaylists ?? []), ...savedPlaylists().map((p) => p.id)]);
  return items.filter((p) => !skip.has(p.id));
}

/** ♥ (with the playlist as it is now) or un-♥ — which also hides it if the account liked it on SoundCloud. */
export function setPlaylistSaved(id: string, playlist: Playlist | null) {
  const s = store().get();
  const list = (s.playlists ?? []).filter((l) => l.playlist.id !== id);
  const hidden = (s.hiddenPlaylists ?? []).filter((x) => x !== id);
  if (playlist) store().patch({ playlists: [...list, { playlist: { ...playlist, relation: "liked" }, at: Date.now() }], hiddenPlaylists: hidden });
  else store().patch({ playlists: list, hiddenPlaylists: [...hidden, id] });
  changed();
}

let onChange: (() => void) | null = null;
/** Called after every change (the backup goes out a little later). */
export const onLikesChange = (fn: () => void) => (onChange = fn);
const changed = () => onChange?.();

/**
 * The provider with this computer's likes in front of SoundCloud's, while `on()` (the setting), paged 50 at a time
 * (local-likes-pages.ts).
 */
export function withLocalLikes(p: MusicProvider, on: () => boolean): MusicProvider {
  return localLikesProvider(p, on, store, changed);
}
