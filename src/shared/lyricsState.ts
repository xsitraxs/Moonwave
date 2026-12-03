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

/** The actions the empty/error card offers, in display order. */
export type LyricsEmptyAction = "retry" | "search" | "own";

/**
 * What the empty/error card must always offer, decided here and drawn by the panel: a failed load keeps its
 * «Try again» next to the ways forward, an instrumental (possibly a false one) keeps «Find lyrics» so the words can
 * be searched by hand, and every dead end keeps «Paste your own text». No phase may leave the card without a way out.
 */
export function lyricsEmptyActions(phase: Exclude<LyricsPhase, "loading" | "ready">): LyricsEmptyAction[] {
  if (phase === "error") return ["retry", "search", "own"];
  // instrumental and plain empty: the search stays one click away (an instrumental can be mislabelled)
  return ["search", "own"];
}