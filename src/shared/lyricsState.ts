import type { Lyrics } from "./types";

/** What the lyrics area has to show for the current track. */
export type LyricsPhase = "loading" | "error" | "instrumental" | "empty" | "ready";

export function hasLyricsWords(l: Lyrics | null | undefined): boolean {
  return !!(l?.synced?.length || l?.plain?.trim());
}

/**
 * The empty/loading/error decision, in one place for the full screen and the side panel. A loaded lyric always wins
 * over a stale error, and an instrumental is only an instrumental once there really are no words.
 */
export function lyricsPhase(l: Lyrics | null | undefined, pending: boolean, error: boolean): LyricsPhase {
  if (pending) return "loading";
  if (hasLyricsWords(l)) return "ready";
  if (error) return "error";
  if (l?.instrumental) return "instrumental";
  return "empty";
}