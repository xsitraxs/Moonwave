/**
 * The queue's decisions, kept out of the store: which index comes next (skipping what can't play, wrapping when the
 * list repeats), what a shuffle does, when the queue needs filling, and what handing it over to the DJ leaves of it.
 * Nothing here touches React, the engine or SoundCloud, so queue.test.ts can check it on its own.
 */

/**
 * Next index after `from` that may play (wrapping to the start when asked), or -1 when there is none. With a wrap the
 * current track may be the answer itself: a one-track list repeats it.
 */
export function nextPlayableIndex<T>(queue: readonly T[], from: number, wrap: boolean, ok: (track: T) => boolean): number {
  for (let i = from + 1; i < queue.length; i++) if (ok(queue[i]!)) return i;
  if (wrap) for (let i = 0; i <= from && i < queue.length; i++) if (ok(queue[i]!)) return i;
  return -1;
}

/** A shuffled copy (Fisher–Yates); `random` exists so a test can make it repeatable. */
export function shuffled<T>(list: readonly T[], random: () => number = Math.random): T[] {
  const a = [...list];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [a[i], a[j]] = [a[j]!, a[i]!];
  }
  return a;
}

/**
 * Handing the queue over to the DJ: what stands after the current track becomes `picks` (the tail the person queued
 * gives way), while the current track and everything already played stay. Nothing is taken over without a current
 * track or without picks — the queue comes back as it was.
 */
export function handOverTail<T>(queue: readonly T[], index: number, picks: readonly T[]): T[] {
  if (index < 0 || !picks.length) return [...queue];
  return [...queue.slice(0, index + 1), ...picks];
}

/** Is there less than `ahead` tracks left after the current one, i.e. is it time to fill the queue? */
export function needsTopUp(queueLength: number, index: number, ahead: number): boolean {
  return queueLength - index <= ahead;
}

/** Restore a cleared tail only on the same playing track; retain anything queued since clearing. */
export function restoreQueueTail<T extends { id: number }>(queue: readonly T[], index: number, currentId: number | undefined, upcoming: readonly T[]): T[] | null {
  if (currentId === undefined || queue[index]?.id !== currentId) return null;
  return [...queue.slice(0, index + 1), ...upcoming, ...queue.slice(index + 1)];
}
