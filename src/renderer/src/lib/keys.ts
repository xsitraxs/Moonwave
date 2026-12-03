import { tr as t } from "@/i18n";
import { useNav } from "@/state/nav";
import { player, usePlayer } from "@/state/player";
import { useUi } from "@/state/ui";
import { openLink } from "./links";
import { call } from "./sky";
import { fullTabShortcut } from "./fullTabs";

/**
 * Shortcuts inside the window: Space plays / pauses, ← / → jump 5 s, Ctrl+F goes to search, Ctrl+L opens the
 * SoundCloud link on the clipboard. Typing in a field, a slider or the shortcut recorder keeps its keys.
 */
const typing = (el: Element | null) =>
  !!el && (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement || el instanceof HTMLButtonElement || el instanceof HTMLAnchorElement || (el as HTMLElement).isContentEditable || el.getAttribute("role") === "slider" || !!el.closest("[data-keys-own]"));

function focusSearch() {
  // studio: the box in the title bar
  const top = document.querySelector<HTMLInputElement>("[data-titlebar-search] input");
  if (top) {
    top.focus();
    top.select();
    return;
  }
  useNav.getState().open("search", { name: "search" });
  // the screen mounts on the next frames
  let tries = 0;
  const focus = () => {
    const box = document.querySelector<HTMLInputElement>('input[type="search"]');
    if (box) {
      box.focus();
      box.select();
    } else if (++tries < 10) requestAnimationFrame(focus);
  };
  requestAnimationFrame(focus);
}

async function openClipboardLink() {
  const text = (await call("clipboard:read").catch(() => "")).trim();
  if (!/^(https?:\/\/)?(www\.|m\.|on\.)?soundcloud\.(com|app\.goo\.gl)\//i.test(text)) {
    useUi.getState().showToast(t.noClipboardLink);
    return;
  }
  try {
    await openLink(text);
  } catch {
    useUi.getState().showToast(t.linkDidntOpen);
  }
}

export function initKeys() {
  window.addEventListener("keydown", (e) => {
    if (e.defaultPrevented || e.altKey || e.metaKey) return;
    if (document.querySelector("[data-onboarding-dialog]")) return;
    const ctrl = e.ctrlKey;
    if (ctrl && !e.shiftKey && e.code === "KeyP" && !e.repeat && !useUi.getState().miniPlayer) {
      e.preventDefault();
      const ui = useUi.getState();
      const next = !ui.commandPaletteOpen;
      if (next && ui.hotkeysOpen) ui.setHotkeysOpen(false);
      ui.setCommandPaletteOpen(next);
      return;
    }
    if (useUi.getState().hotkeysOpen || useUi.getState().commandPaletteOpen) return;
    // full screen player: 1 / 2 / 3 switch its tabs (lyrics / queue / visualizer) — never while typing, with a
    // dialog, the lyrics search, TapSync or a modifier on top
    const ui = useUi.getState();
    const tab = fullTabShortcut(e.key, {
      fullOpen: ui.fullOpen,
      typing: !!document.activeElement?.closest?.('input, textarea, select, [contenteditable="true"]'),
      overlay:
        ui.hotkeysOpen ||
        ui.commandPaletteOpen ||
        !!document.querySelector('[role="dialog"], [role="alertdialog"], [role="menu"], [data-lyrics-search], [data-tap-sync]'),
      modified: e.ctrlKey || e.altKey || e.metaKey,
      repeat: e.repeat,
      defaultPrevented: e.defaultPrevented,
    });
    if (tab) {
      e.preventDefault();
      ui.setFullTab(tab);
      // keyboard-driven switch: hand the focus ring to the dock, like a click would
      if (document.activeElement instanceof HTMLElement && document.activeElement !== document.body) {
        document.activeElement.blur();
      }
      return;
    }
    if (ctrl && !e.shiftKey && (e.code === "KeyF" || e.code === "KeyL")) {
      e.preventDefault();
      if (e.code === "KeyF") focusSearch();
      else void openClipboardLink();
      return;
    }
    if (!ctrl && e.key === "?" && !useUi.getState().miniPlayer && !typing(document.activeElement)) {
      e.preventDefault();
      useUi.getState().setHotkeysOpen(true);
      return;
    }
    if (ctrl || e.shiftKey || typing(document.activeElement)) return;
    const hasTrack = usePlayer.getState().index >= 0;
    if (e.code === "Space") {
      // also on a focused button: Space would press it as well as toggle
      e.preventDefault();
      if (!e.repeat && hasTrack) player.toggle();
    } else if ((e.code === "ArrowLeft" || e.code === "ArrowRight") && hasTrack) {
      e.preventDefault();
      player.seekBy(e.code === "ArrowLeft" ? -5 : 5);
    }
  });
}
