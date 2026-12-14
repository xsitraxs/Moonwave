/** Apply the user's per-track lyrics timing adjustment to playback time (seconds). */
export function lyricsTime(time: number, offset: number): number {
  return Math.max(0, time + offset);
}
