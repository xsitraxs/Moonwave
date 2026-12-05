import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { enter, exit, shiftPx } from "@/lib/motion";
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type Ref } from "react";
import { confirmLyricsChoice, lyricsDurationMismatch, lyricsPreview } from "@shared/lyricsChoice";
import { cleanLyricsQuery, searchChips } from "@shared/lyricsQuery";
import { lyricsEmptyActions, lyricsPhase, type LyricsPhase } from "@shared/lyricsState";
import { largestMove } from "@shared/fitTiming";
import type { Lyrics, LyricsHit, SyncRequest, Track } from "@shared/types";
import { useT } from "@/i18n";
import { duration } from "@/lib/format";
import { currentTime } from "@/audio/engine";
import { getActivity, subscribeActivity } from "@/lib/activity";
import { fastLines, lineIndexAt } from "@/lib/lyricsTiming";
import { addTapMark, tapSyncAction, undoTapPosition } from "@/lib/tapSync";
import { syncLyrics, useLyricsSync } from "@/lib/lyricsSync";
import { call } from "@/lib/sky";
import { holdTrack, player, useCurrentTrack, usePlayer, usePosition, useStreamTrack } from "@/state/player";
import { ask } from "@/state/dialog";
import { useNav } from "@/state/nav";
import { useSettings } from "@/state/settings";
import { useSocial } from "@/state/social";
import { useUi } from "@/state/ui";
import { setViewValue } from "@/state/viewState";
import { IconButton } from "../ui/Buttons";
import MarkerEdge from "../deco/MarkerEdge";
import Icon from "../ui/Icon";

const key = (id: number) => ["lyrics", id] as const;

const SOURCES = {
  lrclib: { name: "LRCLIB", url: "https://lrclib.net" },
  betterlyrics: { name: "Better Lyrics", url: "https://betterlyrics.org" },
  unison: { name: "Unison · Better Lyrics", url: "https://betterlyrics.org" },
  own: { name: "", url: "" },
  community: { name: "", url: "" },
} as const;

/** Contextual callout when a track lacks synced timings: jump to local Auto-sync in Settings or manual TapSync. */
export function LyricsSyncHint({ hasPlain, onTapSync, className = "" }: { hasPlain: boolean; onTapSync: () => void; className?: string }) {
  const t = useT();
  const open = useNav((s) => s.open);
  const autoSyncOn = useSettings((s) => s.prefs.autoSyncLyrics);
  const openSyncSettings = () => {
    if (useUi.getState().fullOpen) useUi.getState().closeFull();
    useUi.getState().closeLyrics();
    setViewValue(JSON.stringify({ name: "settings" }), "settings:tab", "playback");
    open("settings", { name: "settings" });
  };
  return (
    <div className={`flex flex-wrap items-center justify-between gap-2 rounded-[var(--r2)] border border-[var(--s-line)] bg-white/[0.04] px-3 py-2 text-xs text-white/80 ${className}`}>
      <span className="min-w-0 flex-1 leading-snug">{hasPlain ? t.lyricsUnsyncedHint : t.lyricsMissingSyncHint}</span>
      <div className="flex shrink-0 flex-wrap items-center gap-1.5">
        <button type="button" onClick={onTapSync} className="s-btn !h-7 !px-2.5 text-[11.5px]">
          <Icon name="wave" size={12} />
          {t.lyricsOpenTapSync}
        </button>
        {!autoSyncOn && (
          <button type="button" onClick={openSyncSettings} className="s-btn !h-7 !px-2.5 text-[11.5px] text-[var(--accent)]">
            {t.lyricsOpenSyncSettings} →
          </button>
        )}
      </div>
    </div>
  );
}

/** Where the words came from, with a link to it (Better Lyrics asked for one), and how they are timed. */
export function LyricsSource({ lyrics, syncing = false }: { lyrics: Lyrics | null | undefined; syncing?: boolean }) {
  const t = useT();
  const src = SOURCES[lyrics?.source ?? "lrclib"];
  const byWord = !!lyrics?.synced?.some((l) => (l.words?.length ?? 0) > 1);
  return (
    <>
      {t.lyricsSyncLabel}{" "}
      {syncing ? (lyrics?.synced?.length ? t.lyricsChecking : t.lyricsSyncing) : lyrics?.synced?.length ? (byWord ? t.lyricsSyncWords : t.lyricsSyncLines) : t.lyricsNotSynced}
      {!syncing && lyrics?.aligned && `, ${t.lyricsAligned}`}
      {!syncing && lyrics?.fitted && `, ${Math.abs(lyrics.fitted.scale - 1) < 0.005 ? t.lyricsShifted(lyrics.fitted.shift) : t.lyricsStretched(lyrics.fitted.scale)}`}
      {" · "}{t.lyricsSourceLabel}{" "}
      {src.url ? (
        <button type="button" className="underline-offset-2 hover:text-text hover:underline" onClick={() => void call("shell:open", src.url)}>
          {src.name}
        </button>
      ) : lyrics?.source === "community" ? (
        t.lyricsBy(lyrics.by || t.someone)
      ) : (
        t.lyricsOwnSource
      )}
    </>
  );
}

/**
 * Nothing to read: a calm mark, one balanced line and the ways forward. The actions come from `lyricsEmptyActions`
 * (shared and unit-tested): a failed load keeps «Try again» beside the search, an instrumental — possibly a false
 * one — keeps the search one click away, and every dead end keeps «Paste your own text». It owns its actions so no
 * empty black footer is left under it, and the buttons sit right below the explanation.
 */
export function LyricsEmptyState({
  phase,
  onSearch,
  onOwn,
  onRetry,
  searchRef,
}: {
  phase: Exclude<LyricsPhase, "loading" | "ready">;
  onSearch: () => void;
  onOwn: () => void;
  onRetry?: () => void;
  searchRef?: Ref<HTMLButtonElement>;
}) {
  const t = useT();
  const title = phase === "error" ? t.lyricsErrorTitle : phase === "instrumental" ? t.lyricsInstrumentalTitle : t.lyricsEmptyTitle;
  const hint = phase === "error" ? t.lyricsOffline : phase === "instrumental" ? t.lyricsInstrumentalHint : t.lyricsEmptyHint;
  return (
    <div className="flex h-full min-h-40 flex-col items-center justify-center px-6 py-8 text-center">
      <div role="status" className="flex flex-col items-center">
        <span className="mb-4 grid h-12 w-12 place-items-center rounded-full border border-[var(--s-line)] bg-white/[0.04] text-[var(--s-dim)]">
          {/* the mark says what happened: no words yet, a silent record, or a dropped connection — not a magnifier */}
          <Icon name={phase === "empty" ? "lyrics" : phase === "instrumental" ? "disc" : "block"} size={22} />
        </span>
        <p className="text-lg font-semibold text-white/95">{title}</p>
        <p className="mt-2 max-w-[44ch] text-sm leading-relaxed text-white/70" style={{ textWrap: "balance" }}>
          {hint}
        </p>
      </div>
      <div className="mt-5 flex flex-wrap items-center justify-center gap-2">
        {lyricsEmptyActions(phase).map((a) =>
          a === "retry" ? (
            onRetry ? (
              /* a dropped connection is fixed by trying again — that is the primary way out; the others keep the
                 search one click away */
              <button key={a} type="button" className={phase === "error" ? "s-btn pri" : "s-btn"} onClick={onRetry}>
                {t.tryAgain}
              </button>
            ) : null
          ) : a === "search" ? (
            <button key={a} type="button" ref={searchRef} className={phase === "error" ? "s-btn" : "s-btn pri"} onClick={onSearch}>
              <Icon name="search" size={15} />
              {t.lyricsFind}
            </button>
          ) : (
            <button key={a} type="button" className="s-btn" onClick={onOwn}>
              {t.lyricsOwn}
            </button>
          ),
        )}
      </div>
      {phase === "empty" && <LyricsSyncHint hasPlain={false} onTapSync={onOwn} className="mt-5 max-w-[460px] text-left" />}
    </div>
  );
}

/** The panel's footer: the source of the words on show. */
function PanelCredit({ track }: { track: Track }) {
  const q = useShownLyrics(track);
  if (!q.data) return null;
  return (
    <p className="px-4 py-2 font-type text-[0.65rem] text-muted/70">
      <LyricsSource lyrics={q.data} syncing={q.syncing} />
    </p>
  );
}

const lyricsOf = (track: Track) => call("lyrics:get", { trackId: track.id, artist: track.artist, title: track.title, durationMs: track.durationMs });

/** The words of a track (cached for the session; the panel and the full screen player share them). */
export function useLyrics(track: Track | null) {
  return useQuery({
    enabled: !!track,
    queryKey: key(track?.id ?? 0),
    queryFn: () => lyricsOf(track!),
    staleTime: Infinity,
    retry: 1,
  });
}

/** What Auto-sync is asked for these words in this upload: plain words to place, or a source's lines to check. */
function syncRequest(l: Lyrics | null | undefined, soundId: number): SyncRequest | null {
  if (!l) return null;
  // words timed by hand (one's own, or someone's approved ones) are kept as they are
  if ((l.source === "own" || l.source === "community") && l.synced?.length) return null;
  const timed = l.synced?.filter((x) => x.text.trim()) ?? [];
  const words = timed.length ? timed.map((x) => x.text).join("\n") : l.plain;
  if (!words) return null;
  return { trackId: soundId, source: l.source ?? "lrclib", lyricsId: l.id, plain: words, ...(timed.length ? { times: timed.map((x) => x.t) } : {}) };
}
// key must change when the words change, but it must not carry the whole text (react-query JSON.stringifies it
// on every useQuery call — tens of KB of wasted work in the hot path). lyricsId + length + head is enough to
// distinguish a different upload's words.
const syncKey = (q: SyncRequest | null, model: string | undefined) =>
  ["lyricsSync", model, q?.trackId, q?.source, q?.lyricsId, q?.plain?.length, q?.plain?.slice(0, 16)] as const;

/**
 * The words as shown, with Auto-sync on (Settings → Lyrics; lib/lyricsSync), matched against the track that is streamed
 * — a replacement upload when there is one: plain words become synced lines, and a source's synced lines made for
 * another upload (a longer intro) are moved to fit this one when they all run early or late by the same amount.
 */
export function useShownLyrics(track: Track | null) {
  const q = useLyrics(track);
  const sound = useStreamTrack(track);
  const on = useSettings((s) => s.prefs.autoSyncLyrics);
  const ready = useLyricsSync((s) => s.status?.model === "ready");
  const model = useLyricsSync((s) => s.status?.name);
  const l = q.data;
  const req = on && ready && sound ? syncRequest(l, sound.id) : null;
  const sync = useQuery({
    enabled: !!req,
    queryKey: syncKey(req, model),
    queryFn: ({ signal }) => syncLyrics(req!, signal),
    staleTime: Infinity,
    retry: false,
  });
  useSyncNext(on && ready && !!req && !sync.isFetching, model);
  const r = req ? sync.data : null;
  // moving lines by under a second is how exactly the sound is measured, not a different upload
  const data = useMemo<Lyrics | null | undefined>(() => {
    if (!l) return l;
    if (r && "lines" in r) return { ...l, synced: r.lines, aligned: true };
    if (l.synced && r && "shift" in r && largestMove(r, (sound?.durationMs ?? 0) / 1000) >= 1) {
      const at = (t: number) => r.scale * t + r.shift;
      return { ...l, fitted: r, synced: l.synced.map((x) => ({ ...x, t: at(x.t), ...(x.words ? { words: x.words.map((w) => ({ ...w, t: at(w.t), end: at(w.end) })) } : {}) })) };
    }
    return l;
    // `l` and `r` are react-query's answers: stable between changes, so this doesn't rebuild the lines each render
  }, [l, r, sound?.durationMs]);
  return { ...q, data, syncing: !!req && sync.isFetching };
}

/** how long the current track is played before the next one's sound is decoded: a skip rings in well before that */
const NEXT_SETTLE_MS = 12_000;

/**
 * While the words are on screen and this track is done, the next one in the queue is prepared: its words fetched, and
 * — once this track has played a while — its sound decoded and synced, so they are ready when it starts. Not for a
 * replacement upload (which one plays is decided when it starts).
 *
 * The heavy part waits: clicking through tracks, or skipping the first few lines, would otherwise download, decode
 * (200+ MB) and align a next track that is never played. Already-worked-out words are taken from the answers at once.
 */
function useSyncNext(go: boolean, model: string | undefined) {
  const qc = useQueryClient();
  const next = usePlayer((s) => s.queue[s.index + 1] ?? null);
  useEffect(() => {
    if (!go || !next || next.playability !== "ok") return;
    const stop = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let giveUp: ((settled: boolean) => void) | null = null;
    /** true once this track has played long enough (or is playing again after a pause) */
    const settled = () =>
      new Promise<boolean>((resolve) => {
        const ready = () => {
          if (stop.signal.aborted) return resolve(false);
          // paused: nothing settles until it plays again (a check every second while paused is cheap)
          if (usePlayer.getState().status === "playing") return resolve(true);
          timer = setTimeout(ready, 1000);
        };
        giveUp = resolve;
        // a track skipped to sometimes starts playing only after the timer would have run out
        timer = setTimeout(ready, NEXT_SETTLE_MS);
      });
    void (async () => {
      const l = await qc.fetchQuery({ queryKey: key(next.id), queryFn: () => lyricsOf(next), staleTime: Infinity });
      const req = syncRequest(l, next.id);
      if (!req || stop.signal.aborted) return;
      // worked out before (or known not to fit): the answer is in main already, no sound to decode
      const cached = await call("lyricsSync:before", req);
      if (stop.signal.aborted) return;
      if (cached !== undefined) {
        qc.setQueryData(syncKey(req, model), cached);
        return;
      }
      if (!(await settled()) || stop.signal.aborted) return;
      // react-query's signal or the track's: skipping or clicking elsewhere stops a decode already under way
      await qc.prefetchQuery({ queryKey: syncKey(req, model), queryFn: ({ signal }) => syncLyrics(req, AbortSignal.any([signal, stop.signal])), staleTime: Infinity });
    })().catch(() => undefined);
    return () => {
      if (timer) clearTimeout(timer);
      stop.abort();
      // a decode still waiting for the track to settle is not coming: let it go
      giveUp?.(false);
      giveUp = null;
    };
  }, [go, next, qc, model]);
}

/** Synced words: the line being sung is lit and kept in view; a click on a line jumps there. */
function SyncedLines({ lines }: { lines: NonNullable<Lyrics["synced"]> }) {
  const still = useReducedMotion() ?? false;
  const box = useRef<HTMLOListElement>(null);
  const userScroll = useRef(0);
  // the first scroll after new lyrics land is a jump, not a glide from wherever the last track was left
  const snapFor = useRef<NonNullable<Lyrics["synced"]> | null>(null);
  const [at, setAt] = useState(() => lineIndexAt(lines, currentTime()));
  const atRef = useRef(at);
  const awayRef = useRef(false);
  // lines coming quicker than every 1.5 s (fast rap): smooth scrolling would queue up behind the voice
  const fast = useMemo(() => fastLines(lines), [lines]);

  const [scrolledAway, setScrolledAway] = useState(false);
  const t = useT();

  const markAt = (cur: number) => {
    if (atRef.current === cur) return;
    atRef.current = cur;
    setAt(cur);
  };
  const markAway = (away: boolean) => {
    if (awayRef.current === away) return;
    awayRef.current = away;
    setScrolledAway(away);
  };

  // the engine time, not the position state (which ticks 4 times a second): fresh enough to sit on the beat, but
  // the panel still re-renders only when the lit line actually changes. A seek paused still reaches the position
  // subscription at once; while paused or hidden, no 150 ms polling interval runs.
  useEffect(() => {
    const apply = () => {
      const cur = lineIndexAt(lines, currentTime());
      markAt(cur);
      if (cur >= 0 && Date.now() - userScroll.current >= 4000) markAway(false);
    };
    let timer = 0;
    const sync = () => {
      if (timer) {
        window.clearInterval(timer);
        timer = 0;
      }
      if (usePlayer.getState().status === "playing" && getActivity() !== "hidden") {
        apply();
        timer = window.setInterval(apply, 150);
      }
    };
    apply();
    sync();
    const offPos = usePosition.subscribe(apply);
    const offActivity = subscribeActivity(sync);
    const offPlayer = usePlayer.subscribe((s, prev) => s.status !== prev.status && sync());
    return () => {
      if (timer) window.clearInterval(timer);
      offPos();
      offActivity();
      offPlayer();
    };
  }, [lines]);

  const jumpToCurrent = () => {
    userScroll.current = 0;
    markAway(false);
    if (at < 0) return;
    const row = box.current?.children[at] as HTMLElement | undefined;
    row?.scrollIntoView({ block: "center", behavior: fast || still ? "instant" : "smooth" });
  };

  useEffect(() => {
    if (at < 0 || Date.now() - userScroll.current < 4000) return;
    const row = box.current?.children[at] as HTMLElement | undefined;
    if (!row) return;
    if (snapFor.current !== lines) {
      row.scrollIntoView({ block: "center", behavior: "instant" });
      snapFor.current = lines;
      return;
    }
    row.scrollIntoView({ block: "center", behavior: fast || still ? "instant" : "smooth" });
  }, [at, fast, still, lines]);

  return (
    <div className="relative">
      <ol
        ref={box}
        onWheel={() => {
          userScroll.current = Date.now();
          markAway(true);
        }}
        onKeyDown={(e) => {
          // arrow keys and friends scroll this list natively, without a wheel event: they pause the follow too
          if (["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End"].includes(e.key)) {
            userScroll.current = Date.now();
            markAway(true);
          }
        }}
        className="space-y-1 px-4 pb-24 pt-2"
      >
        {lines.map((l, i) => (
          <li key={`${l.t}-${i}`}>
            <button
              type="button"
              aria-current={i === at ? "true" : undefined}
              onClick={() => {
                userScroll.current = 0;
                markAway(false);
                player.seek(l.t);
              }}
              className={`lyrics-panel-line w-full cursor-pointer rounded-md px-3 py-1 text-left text-[1.05rem] leading-snug transition-colors motion-color hover:bg-[var(--row-hover)] ${i < at ? "text-muted/80" : "text-text/85"}`}
            >
              {l.text || "♪"}
            </button>
          </li>
        ))}
      </ol>
      {scrolledAway && at >= 0 && (
        <div className="pointer-events-none sticky bottom-4 flex justify-center">
          <button
            type="button"
            onClick={jumpToCurrent}
            className="pointer-events-auto rounded-full border border-[var(--s-line2)] bg-[var(--bg-2)]/95 px-3.5 py-1.5 text-xs font-medium text-text shadow-lg backdrop-blur-md transition-colors hover:bg-[var(--bg-2)]"
          >
            {t.lyricsBackToCurrent}
          </button>
        </div>
      )}
    </div>
  );
}

/** A time as LRC writes it: "[01:23.45]". */
const lrcTime = (t: number) => `[${String(Math.floor(t / 60)).padStart(2, "0")}:${(t % 60).toFixed(2).padStart(5, "0")}]`;

/** Words as the user would type them back: timed lines in LRC form ("[01:23.45] …"), else plain lines. */
function asText(l: Lyrics): string {
  return l.synced?.length && !l.aligned ? l.synced.map((x) => `${lrcTime(x.t)} ${x.text}`).join("\n") : (l.plain ?? "");
}

/** The lines of pasted words, without any times they carry. */
const linesOf = (text: string) =>
  text
    .split(/\r?\n/)
    .map((l) => l.replace(/\[[^\]]*\]/g, "").trim())
    .filter(Boolean);

/**
 * What is being typed or tapped for a track, kept while the app runs: switching tracks (or closing the editor by
 * mistake) and coming back finds it still there. Gone once saved.
 */
const drafts = new Map<number, { text?: string; times?: number[] }>();
const draft = (id: number) => drafts.get(id) ?? {};
const keepDraft = (id: number, patch: { text?: string; times?: number[] }) => drafts.set(id, { ...draft(id), ...patch });

/**
 * Timing one's own words by tapping: the song plays from the start and Space (or the button) marks where each line
 * begins; Backspace takes the last mark back and goes a few seconds back. The result is the words in LRC form.
 */
function TapSync({ trackId, lines, onCancel, onDone }: { trackId: number; lines: string[]; onCancel: () => void; onDone: (lrc: string) => void }) {
  const t = useT();
  // marks made before (the editor was left, the track switched) go on from where they were
  const [times, setTimes] = useState<number[]>(() => draft(trackId).times?.slice(0, lines.length) ?? []);
  const [started, setStarted] = useState(times.length > 0);
  useEffect(() => void keepDraft(trackId, { times }), [trackId, times]);
  const box = useRef<HTMLOListElement>(null);
  const surface = useRef<HTMLDivElement>(null);
  const still = useReducedMotion();
  useEffect(() => surface.current?.focus({ preventScroll: true }), []);
  const tappedAt = useRef(0); // set only on the pointer path; used to swallow a leaked click from the same tap
  const done = times.length >= lines.length;

  const start = useCallback(() => {
    setTimes([]);
    setStarted(true);
    player.seek(0);
    void player.play();
  }, []);
  // starting over drops every mark, so it asks first when there is something to lose
  const restart = useCallback(async () => {
    const confirmed = times.length === 0 || await ask(t.tapRestartConfirm, t.tapRestart);
    surface.current?.focus({ preventScroll: true });
    if (confirmed) start();
  }, [times.length, t, start]);
  const tap = useCallback(() => {
    if (!started) return start();
    // never before the line above: the lines keep their order
    setTimes((x) => addTapMark(x, currentTime(), lines.length));
  }, [started, lines, start]);
  const undo = useCallback(() => {
    // seek first, outside setState: an updater may run during another component's render, and seek() updates the player
    const position = undoTapPosition(times);
    if (position !== null) player.seek(position);
    setTimes(times.slice(0, -1));
  }, [times]);

  const cancel = useCallback(() => {
    // Flush before leaving too: the last mark must survive even an immediate Escape.
    keepDraft(trackId, { times });
    if (times.length) useUi.getState().showToast(t.tapDraftKept);
    onCancel();
  }, [trackId, times, t.tapDraftKept, onCancel]);

  // In the timing area Space marks a line, not pause. A focused button still works natively;
  // a dialog above the editor owns Enter/Escape before either the editor or fullscreen.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const action = tapSyncAction(e.code, {
        blocked: e.defaultPrevented || e.isComposing || !!document.querySelector('[role="dialog"], [role="alertdialog"], [role="menu"]'),
        modified: e.altKey || e.ctrlKey || e.metaKey,
        repeat: e.repeat,
        editable: !!(e.target as HTMLElement | null)?.closest?.('input, textarea, select, [contenteditable="true"]'),
        nativeControl: !!(e.target as HTMLElement | null)?.closest?.('button, a[href], input, textarea, select, [contenteditable="true"], [role="button"]'),
      });
      if (!action) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      if (action === "tap") tap();
      else if (action === "undo") undo();
      else if (action === "cancel") cancel();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [tap, undo, cancel]);

  useEffect(() => {
    const row = box.current?.children[Math.min(times.length, lines.length - 1)] as HTMLElement | undefined;
    row?.scrollIntoView({ block: "center", behavior: still ? "instant" : "smooth" });
  }, [times.length, lines.length, still]);

  return (
    <div ref={surface} tabIndex={-1} role="group" aria-label={t.tapSync} className="mt-4" data-keys-own data-tap-sync>
      <p className="text-sm text-text">{t.tapSyncHint}</p>
      <p className="mt-2 text-sm text-muted">{t.tapDraftLifetime}</p>
      <ol ref={box} className="mt-3 max-h-[42vh] space-y-0.5 overflow-y-auto rounded-md bg-white/[0.03] p-2">
        {lines.map((l, i) => (
          <li key={i} className={`flex gap-3 rounded px-2 py-1 text-sm ${i === times.length && started ? "bg-white/[0.08] font-semibold text-text" : i < times.length ? "text-muted" : "text-text/70"}`}>
            <span className="w-12 shrink-0 font-type text-xs tabular-nums leading-5 text-muted">{times[i] !== undefined ? lrcTime(times[i]).slice(1, -1) : ""}</span>
            <span className="min-w-0">{l}</span>
          </li>
        ))}
      </ol>
      <div className="mt-3 rounded-md border border-[var(--s-line2)] bg-white/[0.04] p-3 text-sm leading-relaxed text-text">
        <p>{t.tapKeysHint}</p>
        <button type="button" className="mt-2 underline underline-offset-2" onClick={() => useUi.getState().setHotkeysOpen(true, "hotkeys")}>{t.hotkeysTitle}</button>
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <span role="status" aria-live="polite" className="mr-auto font-type text-xs text-muted">{done ? t.tapDone(lines.length) : started ? t.tapProgress(times.length + 1, lines.length) : ""}</span>
        <button type="button" onClick={cancel} className="s-btn">
          {t.cancel}
        </button>
        {started && (
          <button type="button" disabled={!times.length} onClick={undo} title={`${t.tapUndo} (Backspace)`} className="s-btn">
            {t.tapUndo}
          </button>
        )}
        {started && (
          <button type="button" onClick={() => void restart()} className="s-btn">
            {t.tapRestart}
          </button>
        )}
        {done ? (
          <button type="button" onClick={() => onDone(lines.map((l, i) => `${lrcTime(times[i]!)} ${l}`).join("\n"))} className="s-btn pri">
            {t.lyricsOwnSave}
          </button>
        ) : (
          <button
            type="button"
            onPointerDown={(e) => {
              e.preventDefault();
              tappedAt.current = Date.now();
              tap();
            }}
            onClick={() => {
              // the pointer path preventDefault()s pointerdown, so this click only arrives from the keyboard, AT or tests; if one leaks through for the same tap, ignore it
              if (Date.now() - tappedAt.current < 500) return;
              tap();
            }}
            title={`${started ? t.tap : t.tapStart} (Space / Enter)`}
            className="s-btn pri min-w-24"
          >
            {started ? t.tap : t.tapStart}
          </button>
        )}
      </div>
    </div>
  );
}

/** My timed words, sent for the moderator: once approved, everyone sees them for this track, with my name. */
function SuggestLyrics({ track, name }: { track: Track; name: string }) {
  const t = useT();
  const client = useQueryClient();
  const toast = useUi((s) => s.showToast);
  const q = useQuery({ queryKey: ["lyrics-suggestion", track.id], queryFn: () => call("lyrics:suggestion", track.id), staleTime: 60_000 });
  const [busy, setBusy] = useState(false);
  const state = q.data ?? "";

  const send = async () => {
    if (!(await ask(t.suggestConfirm(name), t.suggestSend))) return;
    setBusy(true);
    try {
      client.setQueryData(["lyrics-suggestion", track.id], await call("lyrics:suggest", { trackId: track.id, artist: track.artist, title: track.title, durationMs: track.durationMs }));
      toast(t.suggestSent);
    } catch {
      toast(t.serverOffline);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mt-3 flex items-center justify-between gap-3 rounded-md bg-white/[0.03] px-3 py-2">
      <span className="min-w-0 text-xs text-muted">{state ? t.suggestState[state] : t.suggestHint}</span>
      {state !== "pending" && (
        <button type="button" disabled={busy} onClick={() => void send()} className="s-btn shrink-0">
          {state === "approved" || state === "replaced" ? t.suggestAgain : t.suggestLyrics}
        </button>
      )}
    </div>
  );
}

/** The user's own words for a track: pasted here, kept on this computer, shown instead of anything found. */
function OwnWords({ track, onDone, defaultOpen = false }: { track: Track; onDone: () => void; defaultOpen?: boolean }) {
  const t = useT();
  const client = useQueryClient();
  const current = useLyrics(track).data;
  const mine = current?.source === "own";
  const [open, setOpen] = useState(defaultOpen || mine || !!draft(track.id).text);
  const [text, setText] = useState(() => draft(track.id).text ?? ((mine || defaultOpen) && current ? asText(current) : ""));
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [tapping, setTapping] = useState(false);
  const tapButton = useRef<HTMLButtonElement>(null);
  const endTapping = () => {
    setTapping(false);
    requestAnimationFrame(() => tapButton.current?.focus());
  };
  const profile = useSocial((s) => s.status?.profile ?? null);
  // while the words are being written or timed, the track stays (it doesn't move on to the next one at its end)
  useEffect(() => (open || tapping ? holdTrack() : undefined), [open, tapping]);
  useEffect(() => void (open && keepDraft(track.id, { text })), [track.id, open, text]);

  const save = async (words: string | null) => {
    setBusy(true);
    setFailed(false);
    try {
      const l = await call("lyrics:setOwn", { trackId: track.id, artist: track.artist, title: track.title }, words);
      drafts.delete(track.id);
      if (l) client.setQueryData(key(track.id), l);
      else await client.invalidateQueries({ queryKey: key(track.id) });
      onDone();
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };

  if (tapping)
    return (
      <TapSync
        trackId={track.id}
        lines={linesOf(text)}
        onCancel={endTapping}
        onDone={(lrc) => {
          setText(lrc);
          setTapping(false);
          void save(lrc);
        }}
      />
    );
  if (!open)
    return (
      <button type="button" onClick={() => setOpen(true)} className="mt-4 font-type text-xs text-muted underline-offset-2 hover:text-text hover:underline">
        {t.lyricsOwn}
      </button>
    );
  return (
    <div className="mt-4" data-keys-own>
      <p className="font-type text-xs text-muted">{t.lyricsOwnHint}</p>
      {!!draft(track.id).times?.length && <p className="mt-2 text-sm text-text">{t.tapDraftKept}</p>}
      <label className="field sketch sketch-thin paper-fill mt-2 flex rounded-md">
        <textarea
          autoFocus={!mine}
          value={text}
          onChange={(e) => setText(e.target.value)}
          maxLength={30_000}
          rows={10}
          aria-label={t.lyricsOwn}
          className="min-w-0 flex-1 resize-y bg-transparent px-2.5 py-2 text-sm leading-relaxed text-text"
        />
      </label>
      {failed && <p className="mt-2 text-sm text-muted">{t.lyricsOffline}</p>}
      {mine && !!current?.synced?.length && profile && <SuggestLyrics track={track} name={profile.name || profile.code} />}
      <div className="mt-2 flex flex-wrap items-center justify-end gap-2">
        <button ref={tapButton} type="button" disabled={busy || linesOf(text).length < 2} onClick={() => setTapping(true)} className="s-btn mr-auto" title={t.tapSyncTitle}>
          {t.tapSync}
        </button>
        {mine && (
          <button type="button" disabled={busy} onClick={() => void save(null)} className="s-btn">
            {t.lyricsOwnBack}
          </button>
        )}
        <button type="button" disabled={busy || !text.trim()} onClick={() => void save(text)} className="s-btn pri disabled:opacity-50">
          {t.lyricsOwnSave}
        </button>
      </div>
    </div>
  );
}

/** Looking for the words by hand when none (or the wrong ones) were found, or pasting one's own. */
export function ManualSearch({ track, onDone, autoSearch = false, initialOwn = false }: { track: Track; onDone: () => void; autoSearch?: boolean; initialOwn?: boolean }) {
  const t = useT();
  const client = useQueryClient();
  const [text, setText] = useState(() => cleanLyricsQuery(track.artist, track.title));
  const [hits, setHits] = useState<LyricsHit[] | null>(null);
  const [selected, setSelected] = useState<LyricsHit | null>(null);
  const current = useLyrics(track).data;
  const [busy, setBusy] = useState(false);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const seq = useRef(0);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const cancel = () => { mounted.current = false; ++seq.current; onDone(); };

  // `override` is how the quick chips run a search without waiting for the state to land
  const search = async (e?: FormEvent, override?: string) => {
    e?.preventDefault();
    const query = (override ?? text).trim();
    if (!query || saving) return;
    const id = ++seq.current;
    setBusy(true);
    setFailed(false);
    setSelected(null);
    setHits(null);
    try {
      const found = await call("lyrics:search", query);
      if (mounted.current && seq.current === id) setHits(found);
    } catch {
      if (mounted.current && seq.current === id) setFailed(true);
    } finally {
      if (mounted.current && seq.current === id) setBusy(false);
    }
  };

  // Opened from the empty state's "Find lyrics": run the cleaned query at once. The sequence guard above keeps a
  // slower earlier answer from replacing a newer one.
  const autoStarted = useRef(false);
  useEffect(() => {
    if (!autoSearch || initialOwn || autoStarted.current) return;
    autoStarted.current = true;
    void search();
    // The initial query is derived once from the track; this effect belongs to this mounted search.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoSearch, initialOwn]);

  const pick = async () => {
    if (!selected || saving) return;
    const h = selected;
    let rollbackAttempted = false;
    setSaving(true);
    setFailed(false);
    try {
      const result = await confirmLyricsChoice(
        () => call("lyrics:pick", track.id, h.id),
        () => mounted.current,
        () => { rollbackAttempted = true; return call("lyrics:undoPick", track.id, h.id); },
      );
      if (!result.accepted) return;
      client.setQueryData(key(track.id), result.lyrics);
      useUi.getState().showToast(t.lyricsReplaced, {
        label: t.restore,
        onClick: () => {
          void call("lyrics:undoPick", track.id, h.id).then((previous) => {
            client.setQueryData(key(track.id), previous);
            useUi.getState().showToast(t.lyricsRestored);
          }).catch(() => useUi.getState().showToast(t.lyricsUndoFailed));
        },
      });
      onDone();
    } catch {
      if (mounted.current) setFailed(true);
      else if (rollbackAttempted) useUi.getState().showToast(t.lyricsUndoFailed);
    } finally {
      if (mounted.current) setSaving(false);
    }
  };

  // quick chip candidates under the input: the cleaned variants that differ from what is already typed
  const chips = useMemo(() => searchChips(text, track.artist, track.title), [text, track.artist, track.title]);

  return (
    <div className="px-4 pb-6" data-lyrics-search onKeyDown={(e) => {
      if (e.key === "Escape" && !e.defaultPrevented) {
        e.preventDefault();
        e.stopPropagation();
        if (!e.repeat) cancel();
      }
    }}>
      <p className="mb-3 text-sm text-text">{t.lyricsTrackDuration}: <b className="tabular-nums">{duration(track.durationMs)}</b></p>
      <form onSubmit={search} className="lyrics-search-row flex flex-wrap gap-2" data-keys-own>
        <label className="field sketch sketch-thin paper-fill flex min-w-0 flex-1 rounded-md">
          <input autoFocus={!initialOwn} value={text} onChange={(e) => setText(e.target.value)} aria-label={t.lyricsSearch} placeholder={t.lyricsSearchHint} className="min-w-0 flex-1 bg-transparent px-2.5 py-1.5 text-sm text-text placeholder:text-muted/70" />
        </label>
        <button type="submit" disabled={saving} aria-busy={busy} className="s-btn" aria-label={t.lyricsSearch}>
          <Icon name="search" size={18} />
        </button>
        <button type="button" onClick={cancel} className="s-btn">{t.cancel}</button>
      </form>
      {chips.length > 0 && (
        <div className="mt-2.5 flex flex-wrap items-center gap-1.5" data-keys-own data-lyrics-chips>
          <span className="font-type text-[11px] text-muted">{t.lyricsTryQueries}</span>
          {chips.map((q) => (
            <button
              key={q}
              type="button"
              title={q}
              onClick={() => {
                setText(q);
                void search(undefined, q);
              }}
              className="max-w-[28ch] truncate rounded-full border border-[var(--s-line2)] px-2.5 py-1 text-[11.5px] text-muted transition-colors motion-color hover:border-glow/60 hover:text-text"
            >
              {q}
            </button>
          ))}
        </div>
      )}
      {busy && <p role="status" className="mt-3 rounded-md border border-[var(--accent)] p-3 text-sm text-text">{t.lyricsSearching}</p>}
      {failed && <div role="status" className="mt-3 text-sm text-text"><p>{t.lyricsOffline}</p><button type="button" className="s-btn mt-2" onClick={() => void (selected ? pick() : search())}>{t.tryAgain}</button></div>}
      {hits?.length === 0 && <p role="status" className="mt-3 text-sm text-text">{t.nothingFound} · {t.lyricsRefine}</p>}
      <ul className="mt-2">
        {hits?.map((h) => (
          <li key={h.id}>
            <button type="button" disabled={saving} aria-pressed={selected?.id === h.id} onClick={() => { setSelected(h); setFailed(false); }} className={`flex w-full items-center gap-2 rounded-md border px-2 py-2 text-left hover:bg-[var(--row-hover)] disabled:opacity-60 ${selected?.id === h.id ? "border-[var(--accent)] bg-[var(--row-hover)]" : "border-transparent"}`}>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm text-text">{h.title}</span>
                <span className="block truncate text-xs text-muted">{h.artist}{h.album && ` · ${h.album}`}</span>
                {lyricsDurationMismatch(track.durationMs, h.durationMs) && <span className="block text-xs text-text">⚠ {t.lyricsDurationWarning}</span>}
              </span>
              {h.synced && <span className="rounded-sm border border-glow/50 px-1 font-type text-[0.6rem] text-glow">{t.lyricsSyncedBadge}</span>}
              <span className="font-type text-xs tabular-nums text-muted">{duration(h.durationMs)}</span>
            </button>
            {selected?.id === h.id && <section aria-label={t.lyricsPreview} className="my-2 rounded-md border border-[var(--s-line2)] bg-[var(--bg-2)] p-3 text-text">
              <h3 className="mb-2 text-sm font-semibold">{t.lyricsPreview}</h3>
              <p className="whitespace-pre-line text-sm leading-relaxed">{h.preview || t.lyricsPreviewUnavailable}</p>
              {current && <details className="mt-3 text-sm"><summary className="cursor-pointer underline underline-offset-2">{t.lyricsCurrentPreview}</summary><p className="mt-2 whitespace-pre-line">{lyricsPreview(current.plain, current.synced?.map((line) => line.text).join("\n") ?? null) || t.lyricsPreviewUnavailable}</p></details>}
              <p className="my-3 text-xs text-muted">{t.lyricsKeepUntilConfirm}</p>
              <div className="flex flex-wrap gap-2">
                <button type="button" disabled={saving} aria-busy={saving} className="s-btn pri" onClick={() => void pick()}>{saving ? t.loadingMore : t.lyricsUse}</button>
                <button type="button" onClick={cancel} className="s-btn">{t.cancel}</button>
              </div>
            </section>}
          </li>
        ))}
      </ul>
      {!saving && <OwnWords track={track} onDone={onDone} defaultOpen={initialOwn} />}
    </div>
  );
}

function Body({ track }: { track: Track }) {
  const t = useT();
  const [searchMode, setSearchMode] = useState<null | "search" | "own">(null);
  const searching = searchMode !== null;
  const searchAction = useRef<HTMLButtonElement>(null);
  const endSearch = () => {
    setSearchMode(null);
    requestAnimationFrame(() => searchAction.current?.focus());
  };
  const q = useShownLyrics(track);
  const l = q.data;
  const phase = lyricsPhase(l, q.isPending, q.isError);

  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="flex items-center justify-between gap-2 px-4 pb-2">
        <p className="min-w-0 truncate font-type text-xs text-muted">{l ? t.lyricsFrom(l.artist, l.title) : track.title}</p>
        {!q.isPending && !searching && (
          <button ref={searchAction} type="button" onClick={() => setSearchMode("search")} className="s-btn shrink-0">
            {l ? t.lyricsWrong : t.lyricsSearch}
          </button>
        )}
      </div>
      {searching ? (
        <ManualSearch track={track} onDone={endSearch} autoSearch={searchMode === "search"} initialOwn={searchMode === "own"} />
      ) : phase === "loading" ? (
        <p className="px-4 font-type text-sm text-muted">{t.loadingMore}</p>
      ) : phase === "ready" ? (
        l!.synced?.length ? (
          <SyncedLines lines={l!.synced} />
        ) : (
          <div className="px-4 pb-24">
            <LyricsSyncHint hasPlain onTapSync={() => setSearchMode("own")} className="mb-3" />
            <p className="whitespace-pre-line px-2 text-[1.02rem] leading-relaxed text-text/90">{l!.plain}</p>
          </div>
        )
      ) : (
        <LyricsEmptyState
          phase={phase}
          onSearch={() => setSearchMode("search")}
          onOwn={() => setSearchMode("own")}
          onRetry={phase === "error" ? () => void q.refetch() : undefined}
        />
      )}
    </div>
  );
}

/** The words of the current track, in a panel on the right (where the queue opens). */
export default function LyricsPanel() {
  const t = useT();
  const open = useUi((s) => s.lyricsOpen);
  const close = useUi((s) => s.closeLyrics);
  const track = useCurrentTrack();

  const shift = shiftPx();

  return (
    <AnimatePresence>
      {open && (
        <motion.aside
          aria-label={t.lyrics}
          initial={{ x: shift, opacity: 0 }}
          animate={{ x: 0, opacity: 1, transition: enter() }}
          exit={{ x: shift, opacity: 0, transition: exit() }}
          onKeyDown={(e) => { if (e.key === "Escape" && !e.defaultPrevented) { e.stopPropagation(); close(); } }}
          className="panel absolute bottom-0 right-0 top-0 z-40 flex w-[380px] flex-col shadow-[-8px_0_24px_rgba(0,0,0,0.45)]"
        >
          <MarkerEdge side="left" seed="d" />
          <div className="flex items-center justify-between px-4 pb-1 pt-4">
            <h2 className="display-heading -rotate-1 text-3xl text-text">{t.lyrics.toLowerCase()}</h2>
            <IconButton icon="close" label={t.close} onClick={close} size={16} />
          </div>
          {track ? <Body key={track.id} track={track} /> : <p className="px-4 font-type text-sm text-muted">{t.nothingPlaying}</p>}
          {track && <PanelCredit track={track} />}
        </motion.aside>
      )}
    </AnimatePresence>
  );
}
