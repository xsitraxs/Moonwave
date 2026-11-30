import { lyricsEscape } from "@shared/lyricsChoice";
import { animate, AnimatePresence, motion, useMotionValue, useReducedMotion } from "framer-motion";
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { artwork, isLocalTrack, type Lyrics, type Track } from "@shared/types";
import { analyser, currentTime } from "@/audio/engine";
import { DjVotes, DjWhyLine } from "@/components/dj/bits";
import { useT } from "@/i18n";
import { enter, exit, slowMove } from "@/lib/motion";
import { accentRgbNow } from "@/lib/look";
import { usePlayingLoop } from "@/lib/playingLoop";
import { duration } from "@/lib/format";
import { getActivity, subscribeActivity } from "@/lib/activity";
import { fastLines, lineIndexAt, sweep, wordProgress } from "@/lib/lyricsTiming";
import { player, useCurrentTrack, usePlayer, usePosition, useStreamTrack } from "@/state/player";
import { useNav } from "@/state/nav";
import { useRoom } from "@/state/room";
import { useSettings } from "@/state/settings";
import { useSocial } from "@/state/social";
import { useUi, type FullTab } from "@/state/ui";
import RoomPanel from "../room/RoomPanel";
import { ReviewBar } from "../settings/LyricsReview";
import { Avatar } from "../social/bits";
import { IconButton } from "../ui/Buttons";
import Icon from "../ui/Icon";
import { WindowButtons } from "../chrome/TitleBar";
import { QueuePanel, useSourceLabel } from "../studio/Queue";
import { outlinePoint, spectrum } from "./CoverRing";
import { LyricsSource, ManualSearch, useShownLyrics } from "./LyricsPanel";
import { BottomSpectrum, SpectrumPopover } from "./Spectrum";
import { AddToPlaylistButton, LikeButton, PlayButton } from "./PlayerBar";
import Waveform from "./Waveform";

const BANDS = 48;


/**
 * The big cover with thin spectrum lines standing out of its outline: the lows at the bottom, the highs at the top,
 * mirrored left and right; the loud ones take the accent, a faint light breathes behind.
 */
const Halo = memo(function Halo({ track, size }: { track: Track; size: number }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const reach = Math.round(size * 0.25);
  const gap = Math.round(size * 0.04);
  const pad = gap + reach + 6;
  const box = size + pad * 2;
  const levels = useRef(new Float32Array(BANDS));
  const buf = useRef<Uint8Array<ArrayBuffer> | null>(null);
  // Spectrum settings: rays here only when the sound is drawn around the cover
  const look = useSettings((s) => s.prefs.spectrum);
  const rays = look.place === "cover" || look.place === "both";

  usePlayingLoop(
    () => {
      const cv = canvas.current;
      if (!cv) return;
      const g = cv.getContext("2d")!;
      const s = 2;
      // no analyser (no chain to listen to): the drawing keeps its resting look
      const node = analyser();
      if (!node) return;
      buf.current ??= new Uint8Array(node.frequencyBinCount);
      spectrum(node, buf.current, levels.current);
      const lv = levels.current;
      g.clearRect(0, 0, cv.width, cv.height);
      const accent = accentRgbNow();
      const bass = (lv[1]! + lv[2]! + lv[3]!) / 3;
      const c = (pad + size / 2) * s;
      const bloom = g.createRadialGradient(c, c, size * 0.28 * s, c, c, size * 0.9 * s);
      bloom.addColorStop(0, `rgba(${accent}, ${0.16 + bass * 0.14})`);
      bloom.addColorStop(1, "rgba(0,0,0,0)");
      g.fillStyle = bloom;
      g.fillRect(0, 0, cv.width, cv.height);
      if (!rays) return;
      const n = Math.round(size * (look.style === "bars" ? 0.32 : 0.55));
      g.lineWidth = (look.style === "bars" ? 3.4 : 1.6) * s;
      g.lineCap = look.style === "bars" ? "round" : "butt";
      for (let i = 0; i < n; i++) {
        const m = Math.abs((((i / n) * 2 + 1) % 2) - 1);
        const v = lv[Math.min(BANDS - 1, Math.floor(m * BANDS * 0.85))]!;
        const [px, py, nx, ny] = outlinePoint(i / n, (pad - gap) * s, (pad - gap) * s, (size + gap * 2) * s, (size + gap * 2) * s, (8 + gap) * s);
        const len = Math.min(reach, 3 + v * v * reach * 0.9) * s;
        const color = look.color === "white" ? `rgba(255,255,255,${0.2 + v * 0.7})` : v > 0.55 ? `rgba(${accent}, ${0.55 + v * 0.35})` : `rgba(255,255,255,${0.14 + v * 0.4})`;
        if (look.style === "dots") {
          g.fillStyle = color;
          const d = 2.6 * s;
          for (let k = 0; k * d * 1.7 <= len; k++) {
            g.beginPath();
            g.arc(px + nx * (k * d * 1.7 + d / 2), py + ny * (k * d * 1.7 + d / 2), d / 2, 0, Math.PI * 2);
            g.fill();
          }
          continue;
        }
        g.strokeStyle = color;
        g.beginPath();
        g.moveTo(px, py);
        g.lineTo(px + nx * len, py + ny * len);
        g.stroke();
      }
    },
    () => {
      levels.current.fill(0);
      const cv = canvas.current;
      cv?.getContext("2d")!.clearRect(0, 0, cv.width, cv.height);
    },
    [size, rays, look.style, look.color],
  );

  return (
    <div className="relative shrink-0" style={{ width: size, height: size }}>
      <canvas ref={canvas} width={box * 2} height={box * 2} aria-hidden="true" className="pointer-events-none absolute" style={{ width: box, height: box, left: -pad, top: -pad }} />
      <div className="np-cover relative h-full w-full overflow-hidden rounded-lg bg-[var(--paper)] shadow-[0_30px_70px_rgba(0,0,0,0.55)]">
        {track.artworkUrl && <img src={artwork(track.artworkUrl, "t500x500") ?? undefined} alt="" className="h-full w-full object-cover" draggable={false} />}
      </div>
    </div>
  );
});

const Elapsed = memo(function Elapsed() {
  const position = usePosition((s) => s.position);
  return <span className="font-type text-xs tabular-nums text-muted">{duration(position * 1000)}</span>;
});

/** Studio, full screen: the volume under the transport. */
const FullVolume = memo(function FullVolume({ width }: { width: number }) {
  const t = useT();
  const volume = usePlayer((s) => s.volume);
  const muted = usePlayer((s) => s.muted);
  const shown = muted ? 0 : volume;
  return (
    <div className="group/volume relative mt-3 flex items-center gap-2.5" style={{ width }}>
      <button type="button" onClick={player.toggleMute} aria-label={muted ? t.unmute : t.mute} title={muted ? t.unmute : t.mute} className="grid h-7 w-7 shrink-0 place-items-center rounded-md text-muted hover:text-text">
        <Icon name={muted || volume === 0 ? "mute" : "volume"} size={16} />
      </button>
      <input
        type="range"
        min={0}
        max={1}
        step={0.01}
        value={shown}
        aria-label={t.volume}
        aria-valuetext={`${Math.round(shown * 100)}%`}
        onChange={(e) => player.setVolume(Number(e.target.value))}
        onWheel={(e) => player.setVolume(volume + (e.deltaY < 0 ? 0.05 : -0.05))}
        className="s-vol !w-auto flex-1"
        style={{ "--fill": `${shown * 100}%` } as CSSProperties}
      />
      <output aria-hidden="true" className="pointer-events-none absolute -top-5 right-0 rounded bg-black/80 px-2 text-xs tabular-nums text-white opacity-0 group-focus-within/volume:opacity-100 group-active/volume:opacity-100">{Math.round(shown * 100)}%</output>
    </div>
  );
});

function StudioPlay() {
  const t = useT();
  const status = usePlayer((s) => s.status);
  const active = status === "playing" || status === "loading";
  return (
    <button type="button" onClick={player.toggle} aria-label={active ? t.pause : t.play} title={active ? t.pause : t.play} className="s-pp h-[52px] w-[52px]">
      <Icon name={active ? "pause" : "play"} size={22} />
    </button>
  );
}

/** Cover, title, waveform and transport, sized to the space they have. */
const Stage = memo(function Stage({ track, sound, studio = false }: { track: Track; sound: Track | null; studio?: boolean }) {
  const t = useT();
  const go = useNav((s) => s.go);
  const close = useUi((s) => s.closeFull);
  const repeat = usePlayer((s) => s.repeat);
  const shuffle = usePlayer((s) => s.shuffle);
  const durationS = usePlayer((s) => s.duration);
  const canSend = useSocial((s) => !!s.status?.profile);
  const openSend = useSocial((s) => s.openSend);
  // Spectrum → White / Accent colours the waveform and the ♥ here too
  const white = useSettings((s) => s.prefs.spectrum.color === "white");
  const box = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState(300);

  useLayoutEffect(() => {
    const el = box.current!;
    const fit = () => {
      const { width, height } = el.getBoundingClientRect();
      // the halo needs ~0.22 of the cover on each side; title, waveform and buttons ~252 px under it
      setSize(Math.round(Math.max(150, Math.min(studio ? 390 : 340, (height - (studio ? 252 : 214)) / 1.48, width / 1.52))));
    };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    return () => ro.disconnect();
  }, [studio]);

  const repeatLabel = repeat === "off" ? t.repeatOff : repeat === "all" ? t.repeatAll : t.repeatOne;
  const width = Math.max(300, Math.min(studio ? 480 : 440, size + 90));

  return (
    <div ref={box} className="flex h-full min-h-0 w-full min-w-0 flex-col items-center justify-center">
      <div className="relative" style={{ margin: `${Math.round(size * 0.22)}px 0` }}>
        {studio && (
          <div
            aria-hidden="true"
            className="pointer-events-none absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 rounded-full"
            style={{ width: size * 1.6, height: size * 1.6, background: "radial-gradient(circle, rgba(var(--accent-rgb), 0.16) 0%, transparent 68%)" }}
          />
        )}
        <Halo track={track} size={size} />
      </div>
      <div className="np-ui flex items-end gap-3" style={{ width }}>
        <div className="min-w-0 flex-1">
          <p className={`np-title truncate font-semibold leading-tight text-text ${studio ? "text-[22px] tracking-[-0.015em]" : "text-[1.45rem]"}`} title={track.title}>
            {track.title}
          </p>
          <button
            type="button"
            onClick={() => {
              close();
              go({ name: "profile", userId: track.user.id });
            }}
            className="mt-1 block max-w-full truncate text-sm text-muted hover:text-text hover:underline"
          >
            {track.artist}
          </button>
          <DjWhyLine trackId={track.id} className="mt-1 text-[13px] text-[var(--s-dim)]" />
        </div>
        {canSend && !studio && !isLocalTrack(track.id) && <IconButton icon="send" label={t.sendToFriends} onClick={() => openSend(track)} />}
        <LikeButton track={track} white={white} />
        <AddToPlaylistButton track={track} />
        <DjVotes trackId={track.id} />
      </div>
      <div className="np-ui mt-3" style={{ width }}>
        {sound ? <Waveform key={sound.id} track={sound} height={34} white={white} /> : <div className="h-[34px]" />}
        <div className="mt-1 flex justify-between">
          <Elapsed />
          <span className="font-type text-xs tabular-nums text-muted">{duration((durationS || 0) * 1000)}</span>
        </div>
      </div>
      <div className="np-ui mt-2 flex items-center justify-between" style={{ width }}>
        <IconButton icon="shuffle" label={t.shuffle} on={shuffle} aria-pressed={shuffle} onClick={player.toggleShuffle} />
        <IconButton icon="prev" label={t.previous} onClick={player.prev} />
        {studio ? <StudioPlay /> : <PlayButton />}
        <IconButton icon="next" label={t.next} onClick={player.next} />
        <IconButton icon={repeat === "one" ? "repeatOne" : "repeat"} label={repeatLabel} on={repeat !== "off"} onClick={player.cycleRepeat} />
      </div>
      {studio && (
        <div className="np-ui">
          <FullVolume width={width} />
        </div>
      )}
    </div>
  );
});

/** the line being sung lights a hair early, so the words are ready when the voice arrives */
const WORDS_LEAD = 0.2;
/** with a source's own word times, only a small lead bolted onto the one above */
const WORD_LEAD = 0.15;

/**
 * Synced words, big: the line being sung lights up word by word (timed by word length — the words come with line
 * times only), the lines around it soften with distance. It follows the song unless you scrolled in the last 4 s; a
 * click on a line jumps there.
 */
const SweepLines = memo(function SweepLines({ lines }: { lines: NonNullable<Lyrics["synced"]> }) {
  const t = useT();
  const studioWords = useSettings((s) => s.prefs.look.design === "studio");
  const still = useReducedMotion() ?? false;
  const box = useRef<HTMLDivElement>(null);
  const userScroll = useRef(0);
  const [at, setAt] = useState(() => lineIndexAt(lines, currentTime() + WORDS_LEAD));
  // the lit line and the "scrolled away" hint as refs too: the paint loop runs on every frame and must not schedule
  // a React update when nothing changed
  const atRef = useRef(at);
  const awayRef = useRef(false);
  const [scrolledAway, setScrolledAway] = useState(false);
  const words = useMemo(() => lines.map((l) => l.text.split(/\s+/).filter(Boolean)), [lines]);
  // the current line's word spans, kept between ticks: a querySelector every frame adds up at 60 a second; the rows
  // are rebuilt only with new lyrics (checked by lines) and a replaced node is caught by the connection check; a line
  // without words (an instrumental break) is remembered as such instead of re-asked every frame
  const spansOf = useRef<{ lines: NonNullable<Lyrics["synced"]>; at: number; spans: NodeListOf<HTMLElement> | null } | null>(null);
  // the --k last written per span: re-writing the same value on every frame forces style recalcs for nothing
  const lastK = useRef<number[] | null>(null);
  // the first scroll after new lyrics land is a jump, not a glide from wherever the last track was left
  const snapFor = useRef<NonNullable<Lyrics["synced"]> | null>(null);
  const fast = useMemo(() => fastLines(lines), [lines]);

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

  const paint = () => {
    const now = currentTime() + WORDS_LEAD;
    const cur = lineIndexAt(lines, now);
    markAt(cur);
    if (cur >= 0 && Date.now() - userScroll.current >= 4000) markAway(false);
    if (cur < 0) {
      lastK.current = null;
      return;
    }
    const cache = spansOf.current;
    let spans: NodeListOf<HTMLElement> | null;
    if (cache && cache.lines === lines && cache.at === cur && (cache.spans === null || cache.spans[0]!.isConnected)) {
      spans = cache.spans;
    } else {
      const row = box.current?.querySelector<HTMLElement>(`[data-line="${cur}"]`);
      const found = row?.querySelectorAll<HTMLElement>(".w");
      spans = found?.length ? found : null;
      spansOf.current = { lines, at: cur, spans };
      lastK.current = null;
    }
    if (!spans) return;
    const timed = lines[cur]!.words;
    // the source's own word times when it has them (a small lead only), else shared out by word length
    let k = timed?.length
      ? timed.map((w) => wordProgress(w.t, w.end, now - WORD_LEAD))
      : sweep(words[cur]!, lines[cur]!.t, lines[cur + 1]?.t ?? lines[cur]!.t + 5, now);
    // reduced motion: words light up whole, not in a continuous wipe
    if (still) k = k.map((v) => (v >= 0.5 ? 1 : 0));
    const last = lastK.current;
    for (let i = 0; i < spans.length; i++) {
      const v = k[i] ?? 0;
      if (last && Math.abs(last[i]! - v) < 0.004) continue;
      spans[i]!.style.setProperty("--k", `${(v * 100).toFixed(2)}%`);
    }
    lastK.current = k;
  };

  // while the song plays the light moves with it: every frame (reduced motion: 4 times a second) with the window in
  // front, 15 times a second behind another one, and not at all when paused or hidden — then a seek still repaints
  // via the subscription below
  useEffect(() => {
    let raf = 0;
    let slow = 0;
    const stop = () => {
      if (raf) cancelAnimationFrame(raf);
      raf = 0;
      if (slow) window.clearInterval(slow);
      slow = 0;
    };
    const sync = () => {
      stop();
      if (usePlayer.getState().status !== "playing") return;
      const activity = getActivity();
      if (activity === "active" && !still) {
        const tick = () => {
          paint();
          raf = requestAnimationFrame(tick);
        };
        raf = requestAnimationFrame(tick);
      } else if (activity === "active" || activity === "blurred") {
        slow = window.setInterval(paint, still ? 250 : 66);
      }
    };
    sync();
    const offActivity = subscribeActivity(sync);
    const offPlayer = usePlayer.subscribe((s, prev) => s.status !== prev.status && sync());
    return () => {
      stop();
      offActivity();
      offPlayer();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lines, still]);
  // paused, a seek still moves the light; new times show at once
  useEffect(() => {
    const first = requestAnimationFrame(paint);
    const off = usePosition.subscribe(() => usePlayer.getState().status !== "playing" && paint());
    return () => {
      cancelAnimationFrame(first);
      off();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lines, still]);

  const jumpToCurrent = () => {
    userScroll.current = 0;
    markAway(false);
    if (at < 0) return;
    const row = box.current?.querySelector<HTMLElement>(`[data-line="${at}"]`);
    if (row) box.current!.scrollTo({ top: row.offsetTop - box.current!.clientHeight * 0.4 + row.offsetHeight / 2, behavior: fast || still ? "instant" : "smooth" });
  };

  useEffect(() => {
    const el = box.current;
    if (!el || at < 0 || Date.now() - userScroll.current < 4000) return;
    const row = el.querySelector<HTMLElement>(`[data-line="${at}"]`);
    if (!row) return;
    const top = row.offsetTop - el.clientHeight * 0.4 + row.offsetHeight / 2;
    // joining mid-song (or aligned timings just landing): start on the line, don't glide from the top
    if (snapFor.current !== lines) {
      el.scrollTop = top;
      snapFor.current = lines;
      return;
    }
    el.scrollTo({ top, behavior: fast || still ? "instant" : "smooth" });
  }, [at, fast, still, lines]);

  return (
    <div className="relative h-full min-h-0 w-full">
      <div
        ref={box}
        onWheel={() => {
          userScroll.current = Date.now();
          markAway(true);
        }}
        onKeyDown={(e) => {
          // Space would "click" a focused row (seeking to it); here it only pauses the follow
          if (e.code === "Space") e.preventDefault();
          // arrow keys and friends scroll this list natively, without a wheel event: they pause the follow too
          if (["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End"].includes(e.key) || e.code === "Space") {
            userScroll.current = Date.now();
            markAway(true);
          }
        }}
        className={`np-lines relative h-full overflow-y-auto pr-10${fast ? " fast" : ""}`}
        data-keys-own
      >
        <div className="h-[40%]" />
        {lines.map((l, i) => {
          const d = Math.abs(i - at);
          return (
            <button
              key={`${l.t}-${i}`}
              type="button"
              data-line={i}
              aria-current={i === at ? "true" : undefined}
              onClick={() => {
                userScroll.current = 0;
                markAway(false);
                player.seek(l.t);
              }}
              className={`np-line ${i === at ? "on" : d === 1 ? "near" : d > 2 ? "far" : ""}`}
            >
              {l.words?.length ? (
                l.words.map((w, j) => (
                  <span key={j} className={w.bg ? "w bg" : "w"}>
                    {w.text}
                  </span>
                ))
              ) : words[i]!.length ? (
                words[i]!.map((w, j) => (
                  <span key={j}>
                    {j > 0 && " "}
                    <span className="w">{w}</span>
                  </span>
                ))
              ) : (
                <span className="np-gap">{studioWords ? t.instrumentalShort : "♪"}</span>
              )}
            </button>
          );
        })}
        <div className="h-[55%]" />
      </div>
      {scrolledAway && at >= 0 && (
        <div className="pointer-events-none absolute inset-x-0 bottom-4 flex justify-center">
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
});

/** The right side: synced words, plain words (until they are synced, when Auto-sync is on), or nothing. */
const Words = memo(function Words({ track }: { track: Track }) {
  const t = useT();
  const q = useShownLyrics(track);
  const l = q.data;
  if (q.isPending) return <LyricsSkeleton />;
  if (l?.synced?.length) return <SweepLines key={l.aligned ? "aligned" : "source"} lines={l.synced} />;
  if (l?.plain)
    return (
      <div className="np-lines h-full overflow-y-auto pr-10" data-keys-own>
        <p className="whitespace-pre-line py-[18vh] text-[1.35rem] font-medium leading-relaxed text-white/90">{l.plain}</p>
      </div>
    );
  return <div className="flex h-full min-h-40 items-center justify-center px-6 text-center text-lg text-white/90" role="status">{q.isError ? t.lyricsOffline : l?.instrumental ? t.lyricsInstrumental : t.lyricsNone}</div>;
});

function hasWords(l: Lyrics | null | undefined) {
  return !!(l?.synced?.length || l?.plain);
}

const TABS: { id: FullTab; icon: "lyrics" | "playNext" | "wave" }[] = [
  { id: "lyrics", icon: "lyrics" },
  { id: "queue", icon: "playNext" },
  { id: "visualizer", icon: "wave" },
];

/**
 * Studio: the full screen player over the whole window — its own top bar ("Playing from …", Send to friends, back,
 * window buttons), the cover with its spectrum on the left, and on the right the words, the queue or nothing but the
 * picture (Visualizer); a dock at the bottom right switches them and opens Background.
 */
/**
 * The stage keeps its width; without a right side it glides to the middle (and grows a little for Visualizer) instead
 * of jumping there, and the right side fades in and out.
 */
function StudioBody({ track, sound, right, scale, bottom, children }: { track: Track; sound: Track | null; right: boolean; scale: number; bottom: number; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const [inner, setInner] = useState(0);
  useLayoutEffect(() => {
    const el = box.current!;
    const fit = () => {
      const cs = getComputedStyle(el);
      setInner(el.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight));
    };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const width = Math.round(Math.min(680, Math.max(360, inner * 0.46)));
  const xMv = useMotionValue(0);
  const prevRight = useRef<boolean | null>(null);
  const xAnim = useRef<ReturnType<typeof animate> | null>(null);
  useLayoutEffect(() => {
    const targetX = right ? 0 : Math.max(0, (inner - width) / 2);
    if (prevRight.current === null) {
      prevRight.current = right;
      xMv.set(targetX);
      return;
    }
    if (prevRight.current !== right) {
      prevRight.current = right;
      xAnim.current?.stop();
      xAnim.current = animate(xMv, targetX, slowMove());
      return;
    }
    xAnim.current?.stop();
    xAnim.current = null;
    xMv.set(targetX);
  }, [inner, width, right, xMv]);
  useEffect(() => () => xAnim.current?.stop(), []);
  return (
    <div ref={box} className="absolute inset-x-0 bottom-0 top-12 mx-auto flex min-h-0 max-w-[1440px] gap-6 px-8" style={{ paddingBottom: bottom }}>
      <motion.div className="flex min-h-0 shrink-0" style={{ width, x: xMv }} initial={false} animate={{ scale }} transition={slowMove()}>
        <Stage track={track} sound={sound} studio />
      </motion.div>
      <AnimatePresence initial={false}>
        {right && (
          <motion.div
            key="right"
            className="flex min-h-0 min-w-0 flex-1 justify-center pt-2"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1, transition: enter() }}
            exit={{ opacity: 0, transition: exit() }}
          >
            {children}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

/** Waiting for the words: a few quiet lines where they will be. */
function LyricsSkeleton() {
  const t = useT();
  return (
    <div className="flex w-full flex-col justify-center gap-6 pb-[8vh]" aria-label={t.loadingMore} role="status">
      {[72, 58, 84, 46, 66].map((w, i) => (
        <span key={i} className="np-skel block h-[26px] rounded-md" style={{ width: `${w}%`, animationDelay: `${i * 0.12}s` }} />
      ))}
    </div>
  );
}

/**
 * Resting (Settings → Appearance → Let the player rest): true after a few seconds without the mouse or keys, false at
 * the first move. Only while `on`.
 */
function useResting(on: boolean) {
  const [resting, setResting] = useState(false);
  useEffect(() => {
    if (!on) return;
    const rest = () => setResting(true);
    let timer = window.setTimeout(rest, 3000);
    const wake = () => {
      setResting(false);
      window.clearTimeout(timer);
      timer = window.setTimeout(rest, 3000);
    };
    const events = ["pointermove", "pointerdown", "keydown", "wheel"] as const;
    for (const e of events) window.addEventListener(e, wake, { passive: true });
    return () => {
      window.clearTimeout(timer);
      for (const e of events) window.removeEventListener(e, wake);
      setResting(false);
    };
  }, [on]);
  return on && resting;
}

function StudioFull() {
  const t = useT();
  const close = useUi((s) => s.closeFull);
  const tab = useUi((s) => s.fullTab);
  const setTab = useUi((s) => s.setFullTab);
  const appearance = useUi((s) => s.appearance);
  const setAppearance = useUi((s) => s.setAppearance);
  const track = useCurrentTrack();
  const sound = useStreamTrack(track);
  const from = useSourceLabel();

  const canSend = useSocial((s) => !!s.status?.profile);
  const openSend = useSocial((s) => s.openSend);
  const words = useShownLyrics(track);
  const hasLyrics = words.isPending || hasWords(words.data);
  // looking for the words by hand (for this track only)
  const [searchFor, setSearchFor] = useState<number | null>(null);
  const searching = !!track && searchFor === track.id;
  const searchAction = useRef<HTMLButtonElement>(null);
  const endSearch = () => {
    setSearchFor(null);
    requestAnimationFrame(() => searchAction.current?.focus());
  };
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      const action = lyricsEscape(searching, e.defaultPrevented || e.repeat || !!document.querySelector('[role="dialog"], [role="alertdialog"], [role="menu"]'));
      if (!action) return;
      e.preventDefault();
      if (action === "search") {
        setSearchFor(null);
        requestAnimationFrame(() => searchAction.current?.focus());
      } else close();
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [close, searching]);
  const right = !!track && (tab === "queue" || tab === "lyrics");
  const label = (id: FullTab) => (id === "lyrics" ? t.lyrics : id === "queue" ? t.queue : t.visualizer);
  // the sound along the bottom (Spectrum settings) takes room from the stage
  const spec = useSettings((s) => s.prefs.spectrum);
  const bottomBand = spec.place === "bottom" || spec.place === "both";
  const [specOpen, setSpecOpen] = useState(false);
  // in a listening room: who's here (the queue tab shows the room)
  const listeners = useRoom((s) => s.room?.members ?? null);
  // nothing to read here (the visualizer, a track without words) and nobody touching: the buttons fade back
  const restingOn = useSettings((s) => s.prefs.restingPlayer);
  const resting = useResting(restingOn && !!track && !specOpen && (tab === "visualizer" || (tab === "lyrics" && !hasLyrics && !searching)));

  return (
    <motion.section
      aria-label={t.nowPlaying}
      initial={{ opacity: 0, scale: 0.985 }}
      animate={{ opacity: 1, scale: 1, transition: slowMove() }}
      exit={{ opacity: 0, scale: 0.985, transition: exit() }}
      className={`now-playing absolute inset-0 z-40 overflow-hidden${resting ? " resting" : ""}`}
    >
      <div className={`absolute inset-0 transition-colors duration-500 ${tab === "visualizer" ? "bg-transparent" : "bg-[rgba(4,4,7,0.16)]"}`} />
      <header className="s-ftb">
        {track && from && (
          <div className="s-from s-glass">
            <span className="h-5 w-5 shrink-0 overflow-hidden rounded-[3px] bg-white/10">{track.artworkUrl && <img src={artwork(track.artworkUrl, "large") ?? undefined} alt="" className="h-full w-full object-cover" draggable={false} />}</span>
            {t.playingFrom} <b className="truncate">{from}</b>
          </div>
        )}
        <div className="ml-auto flex h-full items-center gap-1.5">
          {listeners && (
            <button type="button" className="s-btn s-glass" onClick={() => setTab("queue")} title={t.listenTogether}>
              <span className="flex -space-x-1.5">
                {listeners.slice(0, 4).map((m) => (
                  <Avatar key={m.code} name={m.name} code={m.code} size={18} />
                ))}
              </span>
              {t.roomListeners(listeners.length)}
            </button>
          )}
          {canSend && track && !isLocalTrack(track.id) && (
            <button type="button" className="s-btn s-glass" onClick={() => openSend(track)}>
              <Icon name="send" size={14} />
              {t.sendToFriends}
            </button>
          )}
          <button type="button" className="no-drag grid h-full w-12 place-items-center text-muted hover:bg-[var(--row-hover)] hover:text-text" onClick={close} aria-label={t.fullPlayerClose} title={t.fullPlayerClose}>
            <Icon name="collapse" size={14} />
          </button>
          <div className="ml-1 h-full">
            <WindowButtons />
          </div>
        </div>
      </header>
      {track ? (
        <StudioBody track={track} sound={sound} right={right} scale={tab === "visualizer" ? 1.08 : 1} bottom={bottomBand ? spec.height + 72 : 56}>
          {tab === "queue" ? (
            <div className="s-fullq-panel s-glass w-full max-w-[540px]">{listeners ? <RoomPanel /> : <QueuePanel showCurrent={false} />}</div>
          ) : searching ? (
            <div className="lyrics-search-surface my-6 max-h-full w-full max-w-[560px] overflow-y-auto rounded-xl p-4" data-keys-own>
              <ManualSearch key={track.id} track={track} onDone={endSearch} />
            </div>
          ) : (
            <div className={`lyrics-stage relative flex min-h-0 w-full max-w-[640px] flex-col ${tab === "lyrics" ? "" : "hidden"}`}>
              <div className="min-h-0 flex-1"><Words key={track.id} track={track} /></div>
              {!words.isPending && <div className="lyrics-actions flex shrink-0 flex-wrap items-center gap-3 rounded-lg p-3 text-xs text-white/85">
                {hasWords(words.data) && <LyricsSource lyrics={words.data} syncing={words.syncing} />}
                {words.isError && <button type="button" className="s-btn" onClick={() => void words.refetch()}>{t.tryAgain}</button>}
                <button ref={searchAction} type="button" className="s-btn" onClick={() => setSearchFor(track.id)}>{hasWords(words.data) ? t.lyricsWrong : t.lyricsSearch}</button>
              </div>}
            </div>
          )}
        </StudioBody>
      ) : (
        <p className="relative grid h-full place-items-center text-sm text-muted">{t.nothingPlaying}</p>
      )}
      {track && tab === "lyrics" && <ReviewBar track={track} />}
      {track && bottomBand && <BottomSpectrum look={spec} />}
      <SpectrumPopover open={specOpen} onClose={() => setSpecOpen(false)} />
      <div className="s-dock s-glass" role="tablist">
        {TABS.map((x) => (
          <button key={x.id} type="button" role="tab" aria-selected={tab === x.id} className={tab === x.id ? "on" : ""} title={x.id === "visualizer" ? t.visualizerModeHint : undefined} onClick={() => setTab(x.id)}>
            <Icon name={x.icon} size={14} />
            {label(x.id)}
          </button>
        ))}
        <button
          type="button"
          className={specOpen ? "on" : ""}
          onClick={() => {
            setAppearance(null);
            setSpecOpen((o) => !o);
          }}
          aria-expanded={specOpen}
          data-spectrum-toggle
          title={t.spectrumModeHint}
        >
          <Icon name="sparkle" size={14} />
          {t.spectrumSettings}
        </button>
        <button
          type="button"
          className={appearance === "full" ? "on" : ""}
          onClick={() => {
            setSpecOpen(false);
            setAppearance(appearance === "full" ? null : "full");
          }}
          aria-expanded={appearance === "full"}
          data-appearance-toggle
        >
          <Icon name="image" size={14} />
          {t.background}
        </button>
      </div>
    </motion.section>
  );
}

function Full() {
  const studioFull = useSettings((s) => s.prefs.look.design === "studio");
  return studioFull ? <StudioFull /> : <OgFull />;
}

function OgFull() {
  const t = useT();
  const close = useUi((s) => s.closeFull);
  const track = useCurrentTrack();
  const sound = useStreamTrack(track);
  const studio = useSettings((s) => s.prefs.look.design === "studio");
  const words = useShownLyrics(track);
  const split = !!track;
  const [searchFor, setSearchFor] = useState<number | null>(null);
  const searching = !!track && searchFor === track.id;
  const searchAction = useRef<HTMLButtonElement>(null);
  const endSearch = () => {
    setSearchFor(null);
    requestAnimationFrame(() => searchAction.current?.focus());
  };

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      const action = lyricsEscape(searching, e.defaultPrevented || e.repeat || !!document.querySelector('[role="dialog"], [role="alertdialog"], [role="menu"]'));
      if (!action) return;
      e.preventDefault();
      if (action === "search") {
        setSearchFor(null);
        requestAnimationFrame(() => searchAction.current?.focus());
      } else close();
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [close, searching]);

  return (
    <motion.section
      aria-label={t.nowPlaying}
      initial={{ opacity: 0, scale: 0.985 }}
      animate={{ opacity: 1, scale: 1, transition: slowMove() }}
      exit={{ opacity: 0, scale: 0.985, transition: exit() }}
      className="now-playing absolute inset-x-0 bottom-0 top-10 z-40 overflow-hidden"
    >
      {studio ? (
        <div className="absolute inset-0 bg-[rgba(4,4,7,0.28)]" />
      ) : (
        <div className="absolute inset-0 overflow-hidden bg-[#070915]">
          {track?.artworkUrl && <img src={artwork(track.artworkUrl, "t300x300") ?? undefined} alt="" className="h-full w-full scale-125 object-cover opacity-45 blur-3xl" draggable={false} />}
          <div className="absolute inset-0 bg-[rgba(6,8,18,0.55)]" />
        </div>
      )}
      <div className="absolute right-4 top-3 z-10">
        <IconButton icon="collapse" label={t.fullPlayerClose} onClick={close} />
      </div>
      {track ? (
        <div className={`relative grid h-full min-h-0 gap-10 px-12 pb-8 pt-10 ${split ? "grid-cols-[minmax(0,5fr)_minmax(0,6fr)]" : "grid-cols-1"}`}>
          <Stage track={track} sound={sound} />
          {split && (
            searching ? <div className="lyrics-search-surface min-h-0 overflow-y-auto rounded-xl p-4"><ManualSearch key={track.id} track={track} onDone={endSearch} /></div> :
            <div className="lyrics-stage relative flex min-h-0 min-w-0 flex-col">
              <div className="min-h-0 flex-1"><Words key={track.id} track={track} /></div>
              {!words.isPending && <div className="lyrics-actions flex flex-wrap items-center gap-3 rounded-lg p-3 text-xs text-white/85">
                {hasWords(words.data) && <LyricsSource lyrics={words.data} syncing={words.syncing} />}
                {words.isError && <button type="button" className="s-btn" onClick={() => void words.refetch()}>{t.tryAgain}</button>}
                <button ref={searchAction} type="button" className="s-btn" onClick={() => setSearchFor(track.id)}>{hasWords(words.data) ? t.lyricsWrong : t.lyricsSearch}</button>
              </div>}
            </div>
          )}
        </div>
      ) : (
        <p className="relative grid h-full place-items-center font-type text-sm text-muted">{t.nothingPlaying}</p>
      )}
    </motion.section>
  );
}

/** The player over the whole window (under the title bar): opens from the player bar's cover or its ⤢ button. */
export default function NowPlaying() {
  const open = useUi((s) => s.fullOpen);
  return <AnimatePresence>{open && <Full />}</AnimatePresence>;
}
