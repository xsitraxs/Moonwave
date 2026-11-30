/** A warning, never a reason to prevent choosing a different recording. Unknown lengths don't warn. */
export function lyricsDurationMismatch(trackMs: number, candidateMs: number): boolean {
  return Number.isFinite(trackMs) && Number.isFinite(candidateMs) && trackMs > 0 && candidateMs > 0
    && Math.abs(trackMs - candidateMs) > Math.max(10_000, trackMs * 0.05);
}

/** Search owns Escape even inside an input; a dialog on top owns it before either search or player. */
export function lyricsEscape(searching: boolean, blocked: boolean): "search" | "player" | null {
  return blocked ? null : searching ? "search" : "player";
}

/** A single-use, guarded undo: an old toast must never undo a newer selection. */
export class ChoiceUndo<T> {
  private saved = new Map<number, { choice: number; previous: T }>();
  save(trackId: number, choice: number, previous: T) {
    this.saved.set(trackId, { choice, previous });
  }
  take(trackId: number, choice: number): T | undefined {
    const saved = this.saved.get(trackId);
    if (!saved || saved.choice !== choice) return undefined;
    this.saved.delete(trackId);
    return saved.previous;
  }
  clear(trackId: number) {
    this.saved.delete(trackId);
  }
}

/** Search already contains the full text. Keep the IPC payload small, with no LRC metadata in the preview. */
export function lyricsPreview(plain: string | null, synced: string | null): string {
  return (plain || synced || "").split("\n").map((line) => line.replace(/\[[^\]]*\]/g, "").trim())
    .filter(Boolean).slice(0, 5).map((line) => line.slice(0, 240)).join("\n");
}

/** The caller publishes the result only after this resolves. A cancelled/unmounted search rolls back a late pick. */
export async function confirmLyricsChoice<T>(pick: () => Promise<T>, stillWanted: () => boolean, undo: () => Promise<unknown>): Promise<{ accepted: true; lyrics: T } | { accepted: false }> {
  const lyrics = await pick();
  if (!stillWanted()) {
    await undo();
    return { accepted: false };
  }
  return { accepted: true, lyrics };
}
