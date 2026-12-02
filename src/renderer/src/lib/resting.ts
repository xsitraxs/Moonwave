export type RestingTab = "lyrics" | "queue" | "visualizer";

/** How long the full screen player waits before it steps back; null means it never rests in this tab. */
export const REST_AFTER_MS = 3000;

/**
 * Only the picture/visualizer rests. Lyrics — especially the empty state with its search and "paste your own" actions —
 * stays put while it is being read or used; the queue is a working surface too.
 */
export function restingDelay(tab: RestingTab): number | null {
  return tab === "visualizer" ? REST_AFTER_MS : null;
}