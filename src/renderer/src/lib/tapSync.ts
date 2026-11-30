/** Pure decisions for TapSync. Native controls and dialogs retain their own keyboard behaviour. */
export function tapSyncAction(code: string, { blocked = false, modified = false, repeat = false, nativeControl = false, editable = false }: {
  blocked?: boolean; modified?: boolean; repeat?: boolean; nativeControl?: boolean; editable?: boolean;
} = {}): "tap" | "undo" | "cancel" | "consume" | null {
  if (blocked || modified) return null;
  const action = code === "Space" || code === "Enter" ? "tap" : code === "Backspace" ? "undo" : code === "Escape" ? "cancel" : null;
  if (!action) return null;
  if (editable && action !== "cancel") return null;
  if (nativeControl && action === "tap") return repeat && action === "tap" ? "consume" : null;
  return repeat ? "consume" : action;
}

export const TAP_LEAD = 0.15;

/** Never put a mark before the previous line or before the start; completed drafts are left alone. */
export function addTapMark(times: number[], now: number, lineCount: number): number[] {
  return times.length >= lineCount ? times : [...times, Math.max(0, times[times.length - 1] ?? 0, now - TAP_LEAD)];
}

/** Backspace seeks to three seconds before the removed mark, never before the preceding mark. */
export function undoTapPosition(times: readonly number[]): number | null {
  const last = times[times.length - 1];
  return last === undefined ? null : Math.max(0, times[times.length - 2] ?? 0, last - 3);
}
