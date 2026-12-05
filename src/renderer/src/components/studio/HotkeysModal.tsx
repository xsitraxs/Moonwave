import { AnimatePresence, motion } from "framer-motion";
import { useEffect, useRef } from "react";
import { useT } from "@/i18n";
import { enterFast, exit } from "@/lib/motion";
import { useNav } from "@/state/nav";
import { usePlayer } from "@/state/player";
import { useRoomSheet } from "@/state/room";
import { useSettings } from "@/state/settings";
import { useSocial } from "@/state/social";
import { useUi } from "@/state/ui";
import { setViewValue } from "@/state/viewState";
import Icon, { type IconName } from "../ui/Icon";

function Kbd({ children }: { children: string }) {
  return (
    <kbd className="inline-flex h-6 min-w-6 items-center justify-center rounded-[6px] border border-[var(--s-line2)] bg-white/[0.06] px-1.5 font-mono text-[12px] font-medium text-text">
      {children}
    </kbd>
  );
}

/** Help center & shortcut list behind the "?" button in the title bar (and the ? key itself). */
export default function HotkeysModal() {
  const t = useT();
  const open = useUi((s) => s.hotkeysOpen);
  const tab = useUi((s) => s.hotkeysTab);
  const setOpen = useUi((s) => s.setHotkeysOpen);
  const openNav = useNav((s) => s.open);
  const hasTrack = usePlayer((s) => s.index >= 0);
  const social = useSocial((s) => !!s.status?.available);
  const globalKeys = useSettings((s) => s.prefs.hotkeys);
  const dialogRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    const dialogEl = dialogRef.current;
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopImmediatePropagation();
        setOpen(false);
      } else if (e.key === "Tab") {
        const focusables = Array.from(
          dialogRef.current?.querySelectorAll<HTMLElement>(
            'button:not(:disabled), [href], input:not(:disabled), [tabindex]:not([tabindex="-1"])',
          ) ?? [],
        );
        if (!focusables.length) return;
        e.preventDefault();
        const cur = document.activeElement as HTMLElement | null;
        const idx = cur ? focusables.indexOf(cur) : -1;
        const next = e.shiftKey
          ? focusables[(idx <= 0 ? focusables.length : idx) - 1]
          : focusables[(idx + 1) % focusables.length];
        next?.focus();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      const cur = document.activeElement;
      if (previous?.isConnected && (!cur || cur === document.body || dialogEl?.contains(cur))) {
        previous.focus();
      }
    };
  }, [open, setOpen]);

  const runAction = (fn: () => void, leaveFull = true) => {
    setOpen(false);
    if (leaveFull && useUi.getState().fullOpen) useUi.getState().closeFull();
    fn();
  };

  const openSettingsTab = (settingsTab: string) =>
    runAction(() => {
      setViewValue(JSON.stringify({ name: "settings" }), "settings:tab", settingsTab);
      openNav("settings", { name: "settings" });
    });

  const features: { id: string; icon: IconName; title: string; desc: string; run: () => void }[] = [
    {
      id: "dj",
      icon: "dj",
      title: t.dj,
      desc: t.featDjDesc,
      run: () => runAction(() => openNav("dj", { name: "dj" })),
    },
    {
      id: "lyrics",
      icon: "lyrics",
      title: t.featLyricsTitle,
      desc: t.featLyricsDesc,
      run: () =>
        hasTrack
          ? runAction(() => {
              useUi.getState().setFullTab("lyrics");
              useUi.getState().openFull();
            }, false)
          : openSettingsTab("playback"),
    },
    {
      id: "rooms",
      icon: "users",
      title: t.listenTogether,
      desc: t.featRoomsDesc,
      run: () =>
        social
          ? runAction(() => useRoomSheet.setState({ open: true }), false)
          : openSettingsTab("friends"),
    },
    {
      id: "import",
      icon: "copy",
      title: t.importPlaylistsNav,
      desc: t.featImportDesc,
      run: () => runAction(() => openNav("import", { name: "import" })),
    },
    {
      id: "look",
      icon: "brush",
      title: t.featLookTitle,
      desc: t.featLookDesc,
      run: () => openSettingsTab("look"),
    },
    {
      id: "eq",
      icon: "wave",
      title: t.featEqTitle,
      desc: t.featEqDesc,
      run: () => openSettingsTab("playback"),
    },
    {
      id: "palette",
      icon: "sparkle",
      title: `${t.hkCommandPalette} (Ctrl+P)`,
      desc: t.featPaletteDesc,
      run: () => runAction(() => useUi.getState().setCommandPaletteOpen(true), false),
    },
  ];

  const rows: { keys: string[]; label: string }[] = [
    { keys: ["Space"], label: `${t.play} / ${t.pause}` },
    { keys: ["←", "→"], label: t.hkSeek },
    { keys: ["1", "2", "3"], label: t.hkFullTabs },
    { keys: ["Ctrl", "F"], label: t.hkSearch },
    { keys: ["Ctrl", "K"], label: t.hkSearch },
    { keys: ["Ctrl", "P"], label: t.hkCommandPalette },
    { keys: ["Ctrl", "L"], label: t.hkOpenLink },
    { keys: ["?"], label: t.hkHelp },
    { keys: ["Esc"], label: t.hkClose },
  ];

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1, transition: enterFast() }}
          exit={{ opacity: 0, transition: exit() }}
          className="fixed inset-0 z-[90] grid place-items-center bg-black/55 backdrop-blur-sm"
          onClick={() => setOpen(false)}
        >
          <motion.div
            ref={dialogRef}
            role="dialog"
            aria-modal="true"
            aria-label={t.helpCenterTitle}
            initial={{ opacity: 0, y: 6, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1, transition: enterFast() }}
            exit={{ opacity: 0, y: 6, scale: 0.98, transition: exit() }}
            className="s-pop s-glass !static max-h-[90vh] w-[500px] max-w-[92vw] overflow-y-auto p-4"
            onClick={(e) => e.stopPropagation()}
            data-keys-own
          >
            <div className="mb-2 flex items-baseline gap-2">
              <b className="text-[14px] font-semibold text-text">{t.helpCenterTitle}</b>
              <span className="ml-auto text-[12px] text-[var(--s-dim)]">{t.hotkeysHint}</span>
              <button
                ref={closeRef}
                type="button"
                onClick={() => setOpen(false)}
                aria-label={t.close}
                className="rounded px-2 py-1 text-text hover:bg-white/10 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
              >
                ×
              </button>
            </div>

            <div className="s-seg mb-3" role="tablist" aria-label={t.helpCenterTitle}>
              <button
                type="button"
                role="tab"
                aria-selected={tab === "features"}
                className={`flex-1 ${tab === "features" ? "on" : ""}`}
                onClick={() => setOpen(true, "features")}
              >
                {t.helpTabFeatures}
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={tab === "hotkeys"}
                className={`flex-1 ${tab === "hotkeys" ? "on" : ""}`}
                onClick={() => setOpen(true, "hotkeys")}
              >
                {t.helpTabHotkeys}
              </button>
            </div>

            {tab === "features" ? (
              <div>
                <p className="mb-2 text-[12.5px] text-muted">{t.helpFeaturesIntro}</p>
                <ul className="space-y-1">
                  {features.map((f) => (
                    <li
                      key={f.id}
                      data-feature-card={f.id}
                      className="flex items-center gap-3 rounded-[var(--r2)] border border-[var(--s-line)] bg-white/[0.03] px-3 py-1.5"
                    >
                      <span className="grid h-8 w-8 shrink-0 place-items-center rounded-[var(--r2)] bg-white/[0.06] text-[var(--accent)]">
                        <Icon name={f.icon} size={16} />
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-[13px] font-medium text-text">{f.title}</div>
                        <div className="text-[11.5px] leading-snug text-muted">{f.desc}</div>
                      </div>
                      <button
                        type="button"
                        onClick={f.run}
                        className="s-btn shrink-0 !h-7 !px-2.5 text-[11.5px]"
                      >
                        {t.helpOpenAction} →
                      </button>
                    </li>
                  ))}
                </ul>
                <div className="mt-2.5 flex items-center justify-end border-t border-[var(--s-line)] pt-2">
                  <button
                    type="button"
                    onClick={() => runAction(() => useSettings.getState().setPref("onboardingDone", false))}
                    className="s-btn !h-8 !px-3 text-[12px]"
                  >
                    {t.helpRestartOnboarding}
                  </button>
                </div>
              </div>
            ) : (
              <div>
                <ul className="divide-y divide-[var(--s-line)]">
                  {rows.map((r) => (
                    <li key={r.keys.join("+")} className="flex items-center gap-3 py-2">
                      <span className="flex w-24 shrink-0 items-center gap-1">
                        {r.keys.map((k) => (
                          <Kbd key={k}>{k}</Kbd>
                        ))}
                      </span>
                      <span className="min-w-0 text-[13px] text-muted">{r.label}</span>
                    </li>
                  ))}
                </ul>
                <h3 className="mt-4 text-[13px] font-semibold text-text">{t.queue}</h3>
                <p className="mt-2 text-xs leading-relaxed text-muted">{t.queueKeysHint}</p>
                <h3 className="mt-4 text-[13px] font-semibold text-text">{t.tapHotkeysGroup}</h3>
                <p className="mt-2 text-xs leading-relaxed text-text">{t.tapKeysHint}</p>
                <p className="mt-2 text-xs leading-relaxed text-muted">{t.tapKeyboardScope} {t.tapUndoSeekHint}</p>
                <p className="mt-2 text-xs leading-relaxed text-muted">{t.tapDraftLifetime}</p>
                <h3 className="mt-4 text-[13px] font-semibold text-text">{t.secHotkeys}</h3>
                <ul className="mt-1 divide-y divide-[var(--s-line)]">
                  {[[`${t.play} / ${t.pause}`, globalKeys.playPause], [t.previous, globalKeys.previous], [t.next, globalKeys.next], [t.hkShowWindow, globalKeys.showWindow]].map(([label, shortcut]) => (
                    <li key={label} className="flex items-center justify-between gap-2 py-2 text-[12px] text-muted">
                      <span>{label}</span>
                      <kbd className="break-all text-right font-mono text-text">{shortcut || "—"}</kbd>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
