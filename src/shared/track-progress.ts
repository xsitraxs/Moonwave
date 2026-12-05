/** Store only meaningful unfinished positions; keep the most recently updated 100 tracks. */
export function updateTrackProgress(before: Record<string, number>, id: number, position: number, duration: number): Record<string, number> {
  const source = before ?? {};
  const key = `t:${id}`;
  const keep = Number.isFinite(position) && Number.isFinite(duration) && duration > 0 && position >= 5 && position < duration - 5 && position / duration < 0.95;
  const keys = Object.keys(source);
  if (!keep) {
    if (!Object.hasOwn(source, key) && keys.length <= 100) return source;
    const next = { ...source };
    delete next[key];
    return keys.length > 100 ? Object.fromEntries(Object.entries(next).slice(-100)) : next;
  }
  const floored = Math.floor(position);
  if (source[key] === floored && (keys.length < 100 || keys[keys.length - 1] === key) && keys.length <= 100) return source;
  const next = { ...source };
  delete next[key];
  next[key] = floored;
  return Object.keys(next).length > 100 ? Object.fromEntries(Object.entries(next).slice(-100)) : next;
}
