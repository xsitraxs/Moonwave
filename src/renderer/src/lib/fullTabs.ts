/**
 * The full screen player's tabs and their 1 / 2 / 3 keys. Pure decision logic (no DOM, no stores) so the keyboard
 * rules are unit-testable; lib/keys.ts feeds it what the page currently looks like.
 */

/** The full screen player's right-side tabs, in the order of the digits. */
export type FullTabId = "lyrics" | "queue" | "visualizer";

const DIGIT_TABS: FullTabId[] = ["lyrics", "queue", "visualizer"];

export type FullTabShortcutCtx = {
  /** the full screen player is open (its tabs mean nothing anywhere else) */
  fullOpen: boolean;
  /** the focus is in a field the user types into (input, textarea, select, contenteditable) */
  typing: boolean;
  /** something is open on top: a dialog, a menu, the lyrics search, TapSync, the palette or the shortcut list */
  overlay: boolean;
  /** a modifier is held (Ctrl/Alt/Meta; Shift turns the digit into another character anyway) */
  modified: boolean;
  /** an OS key repeat — one switch per press */
  repeat: boolean;
  /** another handler already took the event */
  defaultPrevented: boolean;
};

/**
 * 1 / 2 / 3 switch the full screen player's tabs (Lyrics / Queue / Visualizer). Null when the key is not one of
 * them or the press must be ignored: the player is not open, the user types, an overlay owns the keyboard, a
 * modifier is held, the key repeats, or the event was already handled.
 */
export function fullTabShortcut(key: string, c: FullTabShortcutCtx): FullTabId | null {
  if (!c.fullOpen || c.typing || c.overlay || c.modified || c.repeat || c.defaultPrevented) return null;
  const i = key === "1" ? 0 : key === "2" ? 1 : key === "3" ? 2 : -1;
  return i < 0 ? null : DIGIT_TABS[i]!;
}