import { lyricsEscape } from "@shared/lyricsChoice";
import { useQuery } from "@tanstack/react-query";
import { hasLyricsWords, lyricsPhase } from "@shared/lyricsState";
import { animate, AnimatePresence, motion, useMotionValue, useReducedMotion } from "framer-motion";
import { createContext, memo, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode, type Ref } from "react";
import { artwork, isLocalTrack, type Lyrics, type Playlist, type Track } from "@shared/types";
import { currentTime } from "@/audio/engine";
import { acquireAudioConsumer, getAudioFrame } from "@/lib/audioFrame";
import { DjVotes, DjWhyLine } from "@/components/dj/bits";
import { useT } from "@/i18n";
import { enter, exit, slowMove } from "@/lib/motion";
import { REST_AFTER_MS, restingDelay } from "@/lib/resting";
import { accentRgbNow } from "@/lib/look";
import { subscribeFrame30, usePlayingLoop } from "@/lib/playingLoop";
import { duration } from "@/lib/format";
import { getActivity, subscribeActivity } from "@/lib/activity";
import { fastLines, lineIndexAt, sweep, wordProgress } from "@/lib/lyricsTiming";
import { lyricsTime } from "@/lib/lyricsOffset";
import { player, useCurrentTrack, usePlayer, usePosition, useStreamTrack } from "@/state/player";
import { useNav, type Route } from "@/state/nav";
import { useRoom } from "@/state/room";
import { useDj } from "@/state/dj";
import { useSettings } from "@/state/settings";
import { useSocial } from "@/state/social";
import { useUi, type FullTab } from "@/state/ui";
import RoomPanel from "../room/RoomPanel";
import { ReviewBar } from "../settings/LyricsReview";
import { Avatar } from "../social/bits";
import { IconButton } from "../ui/Buttons";
import Icon, { type IconName } from "../ui/Icon";
import { WindowButtons } from "../chrome/TitleBar";
import { QueuePanel, useSourceLabel } from "../studio/Queue";
import PlaylistCover from "../playlists/PlaylistCover";
import { outlinePoint } from "./CoverRing";
import { LyricsEmptyState, LyricsSource, LyricsSyncHint, ManualSearch, useShownLyrics } from "./LyricsPanel";
import { BottomSpectrum, SpectrumPopover } from "./Spectrum";
import { AddToPlaylistButton, AlternateUploadPill, LikeButton, PlayButton } from "./PlayerBar";
import TrackTitle from "./TrackTitle";
import { queryClient } from "@/api/queries";
import { call } from "@/lib/sky";
import Waveform from "./Waveform";

const BANDS = 48;
const LyricsOffsetContext = createContext<{ offset: number; setOffset: (value: number) => void }>({ offset: 0, setOffset: () => undefined });

const lyricsOffsets = new Map<number, number>();
function LyricsOffsetSession({ trackId, children }: { trackId: number; children: ReactNode }) {
  const [offset, setOffsetState] = useState(() => lyricsOffsets.get(trackId) ?? 0);
  const setOffset = (value: number) => {
    lyricsOffsets.set(trackId, value);
    setOffsetState(value);
  };
  return <LyricsOffsetContext.Provider value={{ offset, setOffset }}>{children}</LyricsOffsetContext.Provider>;
}

function LyricsTimingControl() {
  const t = useT();
  const { offset, setOffset } = useContext(LyricsOffsetContext);
  return (
    <div className="lyrics-timing" role="group" aria-label={t.lyricsTiming}>
      <button type="button" className="s-btn" aria-label={t.lyricsTimingMinus} onClick={() => setOffset(Math.round((offset - 0.2) * 10) / 10)}>-0.2s</button>
      <button type="button" className="lyrics-timing-value" aria-label={t.lyricsTimingReset} onClick={() => setOffset(0)}>{offset > 0 ? "+" : ""}{offset.toFixed(1)}s</button>
      <button type="button" className="s-btn" aria-label={t.lyricsTimingPlus} onClick={() => setOffset(Math.round((offset + 0.2) * 10) / 10)}>+0.2s</button>
    </div>
  );
}

/**
 * The cover's corner radius. The halo's ray track is this plus the gap: the outward offset of a rounded square is
 * another rounded square with the radius grown by exactly that offset, so every ray starts the same `gap` away
 * from the cover's outline — the straight sides and the corners alike, with no fan-out at the angles.
 */
const COVER_R = 12;

/**
 * The big cover with thin spectrum lines standing out of its outline: the lows at the bottom, the highs at the top,
 * mirrored left and right; the loud ones take the accent, a faint light breathes behind. The cover itself is the
 * play/pause button: a soft badge appears on hover and keyboard focus, never a jump.
 */
const Halo = memo(function Halo({ track, size, bottomReach }: { track: Track; size: number; bottomReach?: number }) {
  const t = useT();
  const status = usePlayer((s) => s.status);
  const active = status === "playing" || status === "loading";
  const canvas = useRef<HTMLCanvasElement>(null);
  const reach = Math.round(size * 0.25);
  const gap = Math.round(size * 0.04);
  const pad = gap + reach + 6;
  const box = size + pad * 2;
  const releaseAudio = useRef<(() => void) | null>(null);
  // Spectrum settings: rays here only when the sound is drawn around the cover
  const look = useSettings((s) => s.prefs.spectrum);
  const rays = look.place === "cover" || look.place === "both";
  // Fewer rays than before: a calm crown, not a barcode. The track follows the cover's own outline (radius
  // COVER_R + gap), so the gap under every ray is the same all the way round, corners included; the rounded
  // caps + tip fade keep the ends soft. The cover stays the subject.
  const n = Math.round(size * (look.style === "bars" ? 0.21 : 0.3));

  // Ray geometry precomputed once per size: base point, outward normal, the reach cap (with the bottomReach
  // interpolation below the cover already applied) and the band each ray shows — so the frame callback does no
  // trigonometry and no outline maths at all.
  const geo = useMemo(() => {
    const s = 2;
    const px = new Float32Array(n);
    const py = new Float32Array(n);
    const nx = new Float32Array(n);
    const ny = new Float32Array(n);
    const cap = new Float32Array(n);
    const bandIdx = new Uint8Array(n);
    const corner = (COVER_R + gap) * s;
    for (let i = 0; i < n; i++) {
      // the band index is phase-shifted a quarter turn: the bass band (m = 0, the long rays) meets the top centre
      // and the treble (m = 1) the bottom centre, so the envelope mirrors across the cover's vertical axis and
      // the left and right sides read as mirror images instead of a loud top-left / quiet bottom-right diagonal
      const m = Math.abs((((i / n - 0.125) * 2 + 1) % 2) - 1);
      bandIdx[i] = Math.min(BANDS - 1, Math.floor(m * BANDS * 0.85));
      const [x, y, ox, oy] = outlinePoint(i / n, (pad - gap) * s, (pad - gap) * s, (size + gap * 2) * s, (size + gap * 2) * s, corner);
      px[i] = x;
      py[i] = y;
      nx[i] = ox;
      ny[i] = oy;
      // below the cover the rays ease in to `bottomReach` (the title buffer minus the air kept for peak bass):
      // the limit interpolates with the normal's downward part, so there is no step between side and bottom rays
      const down = Math.max(0, oy);
      cap[i] = (bottomReach == null ? reach : reach + (bottomReach - reach) * down) * s;
    }
    return { px, py, nx, ny, cap, bandIdx };
  }, [size, gap, pad, n, bottomReach, reach]);

  // per-frame scratch (ray lengths, colour buckets), kept in a ref and reused — never allocated in the frame pass
  const scratch = useRef<{ len: Float32Array; bucket: Int16Array; active: Uint8Array; activeList: Uint8Array } | null>(null);

  // The colour strings, prebuilt: 32 quantized alpha steps for white and for the accent (rebuilt only when the
  // accent changes), so a frame allocates no colour strings at all.
  const tables = useRef<{ accent: string; white: string[]; accentCols: string[]; clearWhite: string; clearAccent: string } | null>(null);
  const colorTables = (accent: string) => {
    let tab = tables.current;
    if (!tab || tab.accent !== accent) {
      tab = {
        accent,
        white: Array.from({ length: 32 }, (_, i) => `rgba(255,255,255,${(i / 31).toFixed(3)})`),
        accentCols: Array.from({ length: 32 }, (_, i) => `rgba(${accent},${(i / 31).toFixed(3)})`),
        clearWhite: "rgba(255,255,255,0)",
        clearAccent: `rgba(${accent},0)`,
      };
      tables.current = tab;
    }
    return tab;
  };

  usePlayingLoop(
    (now) => {
      const cv = canvas.current;
      if (!cv) return;
      const g = cv.getContext("2d")!;
      const s = 2;
      // no analyser (no chain to listen to): the drawing keeps its resting look
      releaseAudio.current ??= acquireAudioConsumer();
      const frame = getAudioFrame(now);
      if (!frame) return;
      const lv = frame.bands;
      g.clearRect(0, 0, cv.width, cv.height);
      const accent = accentRgbNow();
      const tab = colorTables(accent);
      const bass = (lv[1]! + lv[2]! + lv[3]!) / 3;
      const c = (pad + size / 2) * s;
      const bloom = g.createRadialGradient(c, c, size * 0.28 * s, c, c, size * 0.9 * s);
      bloom.addColorStop(0, `rgba(${accent}, ${0.16 + bass * 0.14})`);
      bloom.addColorStop(1, "rgba(0,0,0,0)");
      g.fillStyle = bloom;
      g.fillRect(0, 0, cv.width, cv.height);
      if (!rays) return;
      g.lineWidth = (look.style === "bars" ? 3.4 : 1.6) * s;
      g.lineCap = "round";
      const { px, py, nx, ny, cap, bandIdx } = geo;
      if (!scratch.current || scratch.current.len.length !== n) {
        scratch.current = { len: new Float32Array(n), bucket: new Int16Array(n), active: new Uint8Array(64), activeList: new Uint8Array(64) };
      }
      const { len, bucket, active, activeList } = scratch.current;
      const dots = look.style === "dots";
      // first pass: each ray's length and its quantized colour bucket (0..31 white, 32..63 accent). A long
      // bars/lines ray keeps its own per-ray gradient (bucket -1): its tip fade depends on its own length, so a
      // shared flat stroke or a fixed-radius mask would fade it at the wrong place. Short rays (the resting
      // ticks of a quiet passage) are flat — a fade over a few pixels under a round cap reads identically.
      let activeCount = 0;
      active.fill(0);
      for (let i = 0; i < n; i++) {
        const v = lv[bandIdx[i]!]!;
        const cp = cap[i]!;
        const l = Math.min(cp, 3 * s + v * v * cp * 0.9);
        len[i] = l;
        if (!dots && l > 4 * s) {
          bucket[i] = -1;
          continue;
        }
        const alpha = look.color === "white" ? 0.2 + v * 0.7 : v > 0.55 ? 0.55 + v * 0.35 : 0.14 + v * 0.4;
        const bId = (look.color !== "white" && v > 0.55 ? 32 : 0) + Math.min(31, Math.round(alpha * 31));
        bucket[i] = bId;
        if (!active[bId]) {
          active[bId] = 1;
          activeList[activeCount++] = bId;
        }
      }
      const bucketColor = (bId: number) => (bId >= 32 ? tab.accentCols[bId - 32]! : tab.white[bId]!);
      if (dots) {
        // one path + one fill per active colour bucket, instead of a beginPath/fill per dot
        const d = 2.6 * s;
        for (let a = 0; a < activeCount; a++) {
          const bId = activeList[a]!;
          g.fillStyle = bucketColor(bId);
          g.beginPath();
          for (let i = 0; i < n; i++) {
            if (bucket[i] !== bId) continue;
            const l = len[i]!;
            for (let k = 0; k * d * 1.7 <= l; k++) {
              const cx = px[i]! + nx[i]! * (k * d * 1.7 + d / 2);
              const cy = py[i]! + ny[i]! * (k * d * 1.7 + d / 2);
              g.moveTo(cx + d / 2, cy);
              g.arc(cx, cy, d / 2, 0, Math.PI * 2);
            }
          }
          g.fill();
        }
        return;
      }
      // short rays: one batched stroke per colour bucket
      for (let a = 0; a < activeCount; a++) {
        const bId = activeList[a]!;
        g.strokeStyle = bucketColor(bId);
        g.beginPath();
        for (let i = 0; i < n; i++) {
          if (bucket[i] !== bId) continue;
          g.moveTo(px[i]!, py[i]!);
          g.lineTo(px[i]! + nx[i]! * len[i]!, py[i]! + ny[i]! * len[i]!);
        }
        g.stroke();
      }
      // long rays: the exact per-ray tip fade, with its colour stops taken from the prebuilt tables
      for (let i = 0; i < n; i++) {
        if (bucket[i] !== -1) continue;
        const v = lv[bandIdx[i]!]!;
        const isAccent = look.color !== "white" && v > 0.55;
        const alpha = look.color === "white" ? 0.2 + v * 0.7 : v > 0.55 ? 0.55 + v * 0.35 : 0.14 + v * 0.4;
        const cols = isAccent ? tab.accentCols : tab.white;
        const fade = g.createLinearGradient(px[i]!, py[i]!, px[i]! + nx[i]! * len[i]!, py[i]! + ny[i]! * len[i]!);
        fade.addColorStop(0, cols[Math.min(31, Math.round(alpha * 31))]!);
        fade.addColorStop(0.6, cols[Math.min(31, Math.round(alpha * 0.8 * 31))]!);
        fade.addColorStop(1, isAccent ? tab.clearAccent : tab.clearWhite);
        g.strokeStyle = fade;
        g.beginPath();
        g.moveTo(px[i]!, py[i]!);
        g.lineTo(px[i]! + nx[i]! * len[i]!, py[i]! + ny[i]! * len[i]!);
        g.stroke();
      }
    },
    () => {
      releaseAudio.current?.();
      releaseAudio.current = null;
      const cv = canvas.current;
      cv?.getContext("2d")!.clearRect(0, 0, cv.width, cv.height);
    },
    [size, rays, look.style, look.color, bottomReach],
  );
  // unmounting mid-play must hand the audio slot back too (usePlayingLoop's cleanup does not call its idle)
  useEffect(() => () => {
    releaseAudio.current?.();
    releaseAudio.current = null;
  }, []);

  return (
    <div className="relative shrink-0" style={{ width: size, height: size }}>
      <canvas ref={canvas} width={box * 2} height={box * 2} aria-hidden="true" className="pointer-events-none absolute" style={{ width: box, height: box, left: -pad, top: -pad }} />
      <button
        type="button"
        onClick={player.toggle}
        aria-label={active ? t.pause : t.play}
        className="np-cover relative h-full w-full cursor-pointer overflow-hidden bg-[var(--paper)] shadow-[0_30px_70px_rgba(0,0,0,0.55)] ring-1 ring-inset ring-white/10"
        style={{ borderRadius: COVER_R }}
      >
        {track.artworkUrl && <img src={artwork(track.artworkUrl, "t500x500") ?? undefined} alt="" className="h-full w-full object-cover" draggable={false} />}
        <span aria-hidden="true" className="np-cover-badge absolute inset-0 grid place-items-center">
          <span className="grid h-14 w-14 place-items-center rounded-full bg-black/45 text-white ring-1 ring-white/25 backdrop-blur-sm">
            <Icon name={active ? "pause" : "play"} size={22} />
          </span>
        </span>
      </button>
    </div>
  );
});

const Elapsed = memo(function Elapsed({ studio = false }: { studio?: boolean }) {
  const position = usePosition((s) => s.position);
  return <span className={`font-type tabular-nums ${studio ? "text-[11px] text-white/50" : "text-xs text-muted"}`}>{duration(position * 1000)}</span>;
});

/** Studio, full screen: a compact volume under the transport, with the value beside it while it is used. */
const FullVolume = memo(function FullVolume({ width }: { width: number }) {
  const t = useT();
  const volume = usePlayer((s) => s.volume);
  const muted = usePlayer((s) => s.muted);
  const shown = muted ? 0 : volume;
  const label = muted ? t.unmute : t.mute;
  return (
    <div className="group/volume relative mt-4 flex items-center justify-center gap-2" style={{ width }}>
      <button
        type="button"
        onClick={player.toggleMute}
        aria-label={label}
        data-tip={label}
        className="s-tip grid h-7 w-7 shrink-0 place-items-center rounded-md text-muted hover:text-text"
      >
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
        className="s-vol s-vol-full !w-auto min-w-0 flex-1"
        style={{ "--fill": `${shown * 100}%` } as CSSProperties}
      />
      <output
        aria-hidden="true"
        className="pointer-events-none absolute left-full ml-2 w-9 text-left text-[11px] tabular-nums text-muted opacity-0 transition-opacity group-hover/volume:opacity-100 group-focus-within/volume:opacity-100 group-active/volume:opacity-100"
      >
        {Math.round(shown * 100)}%
      </output>
    </div>
  );
});

/** A transport button with the same tooltip and active-dot language as the studio player bar. */
function StageButton({
  icon,
  label,
  tip,
  on = false,
  pressed,
  onClick,
  disabled = false,
  size = 20,
  className = "",
}: {
  icon: IconName;
  label: string;
  tip?: string;
  on?: boolean;
  pressed?: boolean;
  onClick: () => void;
  disabled?: boolean;
  size?: number;
  className?: string;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      data-tip={tip ?? label}
      aria-pressed={pressed}
      aria-disabled={disabled || undefined}
      onClick={() => {
        if (!disabled) onClick();
      }}
      className={`s-tip relative grid shrink-0 place-items-center rounded-full transition-colors motion-color ${disabled ? "cursor-default text-muted [&>svg]:opacity-35" : on ? "text-[var(--accent)]" : "text-muted hover:text-text"} ${className}`}
    >
      <Icon name={icon} size={size} />
      {on && <span aria-hidden="true" className="absolute bottom-0.5 left-1/2 h-[3px] w-[3px] -translate-x-1/2 rounded-full bg-[var(--accent)]" />}
    </button>
  );
}

function StudioPlay() {
  const t = useT();
  const status = usePlayer((s) => s.status);
  const active = status === "playing" || status === "loading";
  const label = active ? t.pause : t.play;
  return (
    <button type="button" onClick={player.toggle} aria-label={label} data-tip={label} className="s-pp s-tip h-[52px] w-[52px]">
      <Icon name={active ? "pause" : "play"} size={22} />
    </button>
  );
}

/** The duration at the right of the timeline; a click switches to what is left, like the player bar's Remaining. */
const Remaining = memo(function Remaining({ totalS }: { totalS: number }) {
  const t = useT();
  const [showRemaining, setShowRemaining] = useState(false);
  const position = usePosition((s) => (showRemaining ? s.position : 0));
  const remaining = Math.max(0, totalS - position);
  const label = showRemaining ? `-${duration(remaining * 1000)}` : duration(totalS * 1000);
  const tip = showRemaining ? t.showTotal : t.showRemaining;
  return (
    <button
      type="button"
      onClick={() => setShowRemaining((v) => !v)}
      aria-label={tip}
      data-tip={tip}
      className="s-tip font-type text-[11px] tabular-nums text-white/50 transition-colors motion-color hover:text-text"
    >
      {label}
    </button>
  );
});

/**
 * The buffer between the cover and the title: the block below the picture stays one piece with it, and the rays
 * under the cover are capped 8 px short of it, so even a peak bass never touches the text.
 */
const GAP_TITLE = 36;

/** Cover, title, waveform and transport, sized to the space they have. */
const Stage = memo(function Stage({ track, sound, studio = false }: { track: Track; sound: Track | null; studio?: boolean }) {
  const t = useT();
  const go = useNav((s) => s.go);
  const close = useUi((s) => s.closeFull);
  const openMenu = useUi((s) => s.openMenu);
  const repeat = usePlayer((s) => s.repeat);
  const shuffle = usePlayer((s) => s.shuffle);
  const durationS = usePlayer((s) => s.duration);
  const inRoom = useRoom((s) => !!s.room);
  const roomMember = useRoom((s) => !!s.room && s.room.host !== s.me);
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
      // under the cover: title + artist (+ the ALT pill and the DJ line when they are there), the waveform with its
      // times, the transport and (studio) the volume; above it the cover keeps a fifth of its size as room for the
      // bloom and the rays, and the title always sits GAP_TITLE below the cover
      const below = studio ? 270 : 198;
      setSize(Math.round(Math.max(150, Math.min(studio ? 420 : 340, (height - below - GAP_TITLE) / 1.2, width / 1.52))));
    };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    return () => ro.disconnect();
  }, [studio]);

  const repeatLabel = repeat === "off" ? t.repeatOff : repeat === "all" ? t.repeatAll : t.repeatOne;
  const width = Math.max(300, Math.min(studio ? 480 : 440, size + 90));
  const totalS = durationS || track.durationMs / 1000;
  const volumeWidth = Math.round(Math.min(220, Math.max(180, width * 0.46)));

  return (
    <div ref={box} className="flex h-full min-h-0 w-full min-w-0 flex-col items-center justify-center">
      <div
        className="relative"
        style={{
          marginTop: Math.round(size * 0.2),
          marginBottom: GAP_TITLE,
        }}
      >
        {studio && (
          <div
            aria-hidden="true"
            className="pointer-events-none absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 rounded-full"
            style={{ width: size * 1.6, height: size * 1.6, background: "radial-gradient(circle, rgba(var(--accent-rgb), 0.16) 0%, transparent 68%)" }}
          />
        )}
        <Halo track={track} size={size} bottomReach={GAP_TITLE - 8} />
      </div>
      <div className="np-ui flex items-center gap-3" style={{ width }}>
        <div className="min-w-0 flex-1">
          <TrackTitle
            title={track.title}
            onClick={() => {
              close();
              go({ name: "track", id: track.id });
            }}
            className={studio ? "text-[22px] !font-bold leading-tight tracking-[-0.015em] !text-[var(--text-primary)]" : "text-[1.45rem] leading-tight"}
          />
          <button
            type="button"
            onClick={() => {
              close();
              go({ name: "profile", userId: track.user.id });
            }}
            className={`block max-w-full truncate text-left hover:text-text hover:underline ${studio ? "mt-0.5 text-[13.5px] text-white/60" : "mt-1 text-sm text-muted"}`}
          >
            {track.artist}
          </button>
          <AlternateUploadPill track={track} sound={sound} />
          <DjWhyLine trackId={track.id} className="mt-1 text-[13px] text-[var(--s-dim)]" />
        </div>
        {canSend && !studio && !isLocalTrack(track.id) && <IconButton icon="send" label={t.sendToFriends} onClick={() => openSend(track)} />}
        <LikeButton track={track} white={white} />
        <AddToPlaylistButton track={track} />
        <IconButton
          icon="more"
          label={t.moreActions}
          onClick={(e) => {
            const r = e.currentTarget.getBoundingClientRect();
            openMenu(r.right, r.bottom + 4, track);
          }}
        />
        <DjVotes trackId={track.id} />
      </div>
      <div className={`np-ui ${studio ? "mt-5" : "mt-3"}`} style={{ width }}>
        {sound ? <Waveform key={sound.id} track={sound} height={34} big={studio} white={white} /> : <div className="h-[34px]" />}
        <div className="mt-1 flex items-center justify-between">
          <Elapsed studio={studio} />
          {studio ? <Remaining totalS={totalS} /> : <span className="font-type text-xs tabular-nums text-muted">{duration((durationS || 0) * 1000)}</span>}
        </div>
      </div>
      {studio ? (
        // one clean gap between the transport buttons: no negative margins, so the click areas, the hover and the
        // focus rings of Prev / Play / Next never overlap each other
        <div className="np-ui mt-3.5 flex items-center justify-center gap-3" style={{ width }}>
          <StageButton icon="shuffle" label={t.shuffle} tip={inRoom ? t.tipShuffleRoom : t.tipShuffle} on={shuffle && !inRoom} pressed={shuffle && !inRoom} onClick={player.toggleShuffle} disabled={inRoom} size={18} className="h-8 w-8" />
          <StageButton icon="prev" label={t.previous} tip={roomMember ? t.tipRoomHostOnly : t.previous} onClick={player.prev} disabled={roomMember} size={22} className="h-10 w-10 !text-text" />
          <StudioPlay />
          <StageButton icon="next" label={t.next} tip={roomMember ? t.tipRoomHostOnly : t.next} onClick={player.next} disabled={roomMember} size={22} className="h-10 w-10 !text-text" />
          <StageButton
            icon={repeat === "one" ? "repeatOne" : "repeat"}
            label={repeatLabel}
            tip={inRoom ? t.tipRepeatRoom : repeatLabel}
            on={repeat !== "off" && !inRoom}
            pressed={repeat !== "off" && !inRoom}
            onClick={player.cycleRepeat}
            disabled={inRoom}
            size={18}
            className="h-8 w-8"
          />
        </div>
      ) : (
        <div className="np-ui mt-2 flex items-center justify-between" style={{ width }}>
          <IconButton icon="shuffle" label={t.shuffle} on={shuffle && !inRoom} aria-pressed={shuffle} onClick={player.toggleShuffle} disabled={inRoom} />
          <IconButton icon="prev" label={t.previous} onClick={player.prev} disabled={roomMember} />
          <PlayButton />
          <IconButton icon="next" label={t.next} onClick={player.next} disabled={roomMember} />
          <IconButton icon={repeat === "one" ? "repeatOne" : "repeat"} label={repeatLabel} on={repeat !== "off" && !inRoom} onClick={player.cycleRepeat} disabled={inRoom} />
        </div>
      )}
      {studio && (
        <div className="np-ui">
          <FullVolume width={volumeWidth} />
        </div>
      )}
    </div>
  );
});

/**
 * Synced words, big: the line being sung lights up word by word (timed by word length — the words come with line
 * times only), the lines around it soften with distance. Manual scrolling is respected while the active line is far
 * from its follow position; a button returns to the current line, and clicking a line seeks directly to it.
 */
const SweepLines = memo(function SweepLines({ lines }: { lines: NonNullable<Lyrics["synced"]> }) {
  const t = useT();
  const { offset } = useContext(LyricsOffsetContext);
  const still = useReducedMotion() ?? false;
  const box = useRef<HTMLDivElement>(null);
  const userScroll = useRef(0);
  const awayUpdateRaf = useRef(0);
  const [at, setAt] = useState(() => lineIndexAt(lines, lyricsTime(currentTime(), offset)));
  // the lit line and the "scrolled away" hint as refs too: the paint loop runs on every frame and must not schedule
  // a React update when nothing changed
  const atRef = useRef(at);
  const awayRef = useRef(false);
  const [scrolledAway, setScrolledAway] = useState(false);
  const words = useMemo(() => lines.map((l) => l.text.split(/\s+/).filter(Boolean)), [lines]);
  // the current line's word spans, kept between ticks: a querySelector every frame adds up at 60 a second; the rows
  // are rebuilt only with new lyrics (checked by lines) and a replaced node is caught by the connection check; a line
  // without words (an instrumental break) is remembered as such instead of re-asked every frame
  const spansOf = useRef<{ lines: NonNullable<Lyrics["synced"]>; at: number; spans: NodeListOf<HTMLElement> | null; dots: NodeListOf<HTMLElement> | null } | null>(null);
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

  const updateAwayFromCurrent = () => {
    const el = box.current;
    if (!el || atRef.current < 0 || userScroll.current === 0) return;
    const row = el.querySelector<HTMLElement>(`[data-line="${atRef.current}"]`);
    if (!row) return;
    const rowRect = row.getBoundingClientRect();
    const boxRect = el.getBoundingClientRect();
    const visible = rowRect.bottom > boxRect.top && rowRect.top < boxRect.bottom;
    const targetY = boxRect.top + boxRect.height * 0.32;
    markAway(!visible || Math.abs(rowRect.top + rowRect.height / 2 - targetY) > 80);
  };
  const scheduleAwayUpdate = () => {
    if (awayUpdateRaf.current) return;
    awayUpdateRaf.current = requestAnimationFrame(() => {
      awayUpdateRaf.current = 0;
      updateAwayFromCurrent();
    });
  };
  useEffect(() => () => cancelAnimationFrame(awayUpdateRaf.current), []);

  const paint = () => {
    const now = lyricsTime(currentTime(), offset);
    const cur = lineIndexAt(lines, now);
    markAt(cur);
    if (cur < 0) {
      lastK.current = null;
      return;
    }
    const cache = spansOf.current;
    let spans: NodeListOf<HTMLElement> | null;
    let dots: NodeListOf<HTMLElement> | null;
    const cachedNode = cache?.spans?.[0] ?? cache?.dots?.[0];
    if (cache && cache.lines === lines && cache.at === cur && (!cachedNode || cachedNode.isConnected)) {
      spans = cache.spans;
      dots = cache.dots;
    } else {
      const row = box.current?.querySelector<HTMLElement>(`[data-line="${cur}"]`);
      const found = row?.querySelectorAll<HTMLElement>(".w");
      spans = found?.length ? found : null;
      dots = row?.querySelectorAll<HTMLElement>(".np-gap i") ?? null;
      spansOf.current = { lines, at: cur, spans, dots };
      lastK.current = null;
    }
    if (!spans) {
      if (!still && dots?.length) {
        const start = lines[cur]!.t;
        const end = lines[cur + 1]?.t ?? start + 5;
        const progress = Math.max(0, Math.min(1, (now - start) / Math.max(0.1, end - start)));
        dots.forEach((dot, i) => { dot.style.opacity = progress >= (i + 1) / dots.length ? "0.95" : "0.25"; });
      }
      return;
    }
    const timed = lines[cur]!.words;
    // the source's own word times when it has them (a small lead only), else shared out by word length
    let k = timed?.length
      ? timed.map((w) => wordProgress(w.t, w.end, now))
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

  // While active, the shared ticker updates the word sweep at 30 FPS. Reduced motion and blurred windows use a
  // slower interval; paused playback repaints only on a seek, and unmounting lyrics stops every timer.
  useEffect(() => {
    let offFrame: (() => void) | null = null;
    let slow = 0;
    const stop = () => {
      offFrame?.();
      offFrame = null;
      if (slow) window.clearInterval(slow);
      slow = 0;
    };
    const sync = () => {
      stop();
      if (usePlayer.getState().status !== "playing") return;
      const activity = getActivity();
      if (activity === "active" && !still) offFrame = subscribeFrame30(paint);
      else if (activity === "active" || activity === "blurred") slow = window.setInterval(paint, still ? 250 : 66);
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
  }, [lines, still, offset]);
  // paused, a seek still moves the light; new times show at once
  useEffect(() => {
    const first = requestAnimationFrame(paint);
    const off = usePosition.subscribe(() => usePlayer.getState().status !== "playing" && paint());
    return () => {
      cancelAnimationFrame(first);
      off();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lines, still, offset]);

  const jumpToCurrent = () => {
    userScroll.current = 0;
    markAway(false);
    if (at < 0) return;
    const row = box.current?.querySelector<HTMLElement>(`[data-line="${at}"]`);
    if (row) box.current!.scrollTo({ top: row.offsetTop - box.current!.clientHeight * 0.32 + row.offsetHeight / 2, behavior: fast || still ? "instant" : "smooth" });
  };

  useEffect(() => {
    const el = box.current;
    if (!el || at < 0 || awayRef.current) return;
    const row = el.querySelector<HTMLElement>(`[data-line="${at}"]`);
    if (!row) return;
    const top = row.offsetTop - el.clientHeight * 0.32 + row.offsetHeight / 2;
    // joining mid-song (or aligned timings just landing): start on the line, don't glide from the top
    if (snapFor.current !== lines) {
      el.scrollTop = top;
      snapFor.current = lines;
      return;
    }
    el.scrollTo({ top, behavior: fast || still ? "instant" : "smooth" });
  }, [at, fast, still, lines]);

  // paint the newly mounted active line's word spans right after `at` commits, so `--k` is never 0% for one frame
  useLayoutEffect(() => {
    paint();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [at, lines, still, offset]);

  return (
    <div className="relative h-full min-h-0 w-full">
      <div
        ref={box}
        onScroll={scheduleAwayUpdate}
        onPointerDown={() => { userScroll.current = Date.now(); }}
        onWheel={() => {
          userScroll.current = Date.now();
          scheduleAwayUpdate();
        }}
        onTouchStart={() => { userScroll.current = Date.now(); }}
        onTouchEnd={scheduleAwayUpdate}
        onKeyDown={(e) => {
          // Space would "click" a focused row (seeking to it); here it only pauses the follow
          if (e.code === "Space") e.preventDefault();
          // arrow keys and friends scroll this list natively, without a wheel event: they pause the follow too
          if (["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End"].includes(e.key) || e.code === "Space") {
            userScroll.current = Date.now();
            scheduleAwayUpdate();
          }
        }}
        className={`np-lines relative h-full overflow-y-auto pr-2${fast ? " fast" : ""}`}
        data-keys-own
      >
        <div className="h-[32%]" />
        {lines.map((l, i) => {
          const active = i === at;
          const past = at >= 0 && i < at;
          const distance = i - at;
          return (
            <button
              key={`${l.t}-${i}`}
              type="button"
              data-line={i}
              aria-current={active ? "true" : undefined}
              onClick={() => {
                userScroll.current = 0;
                markAway(false);
                player.seek(Math.max(0, l.t - offset));
              }}
              className={`np-line ${active ? "on" : past ? "past" : `future${distance === 1 ? " near" : distance > 2 ? " far" : ""}`}`}
            >
              {l.words?.length ? (
                active ? (
                  l.words.map((w, j) => (
                    <span key={j} className={w.bg ? "w bg" : "w"}>
                      {w.text}
                    </span>
                  ))
                ) : l.words.some((w) => w.bg) ? (
                  l.words.map((w, j) =>
                    w.bg ? (
                      <span key={j} className="w bg">
                        {w.text}
                      </span>
                    ) : (
                      w.text
                    ),
                  )
                ) : (
                  l.text
                )
              ) : words[i]!.length ? (
                active ? (
                  words[i]!.map((w, j) => (
                    <span key={j}>
                      {j > 0 && " "}
                      <span className="w">{w}</span>
                    </span>
                  ))
                ) : (
                  words[i]!.join(" ")
                )
              ) : (
                <span className="np-gap" aria-label={t.instrumentalShort}><i /><i /><i /></span>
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

/** The right side: synced words, plain words (until they are synced, when Auto-sync is on), or its empty state. */
const Words = memo(function Words({
  track,
  onSearch,
  onOwn,
  searchRef,
}: {
  track: Track;
  onSearch: () => void;
  onOwn: () => void;
  searchRef?: Ref<HTMLButtonElement>;
}) {
  const q = useShownLyrics(track);
  const l = q.data;
  const phase = lyricsPhase(l, q.isPending, q.isError);
  if (phase === "loading") return <LyricsSkeleton />;
  if (phase === "ready") {
    if (l?.synced?.length) return <SweepLines key={l.aligned ? "aligned" : "source"} lines={l.synced} />;
    return (
      <div className="np-lines h-full overflow-y-auto pr-2" data-keys-own>
        <div className="pt-[10vh]">
          <LyricsSyncHint hasPlain onTapSync={onOwn} className="mb-6" />
          <p className="whitespace-pre-line pb-[18vh] text-[1.35rem] font-medium leading-relaxed text-white/90">{l?.plain}</p>
        </div>
      </div>
    );
  }
  return (
    <LyricsEmptyState
      phase={phase}
      onSearch={onSearch}
      onOwn={onOwn}
      onRetry={phase === "error" ? () => void q.refetch() : undefined}
      searchRef={searchRef}
    />
  );
});

const TABS: { id: FullTab; icon: "lyrics" | "queue" | "wave" }[] = [
  { id: "lyrics", icon: "lyrics" },
  { id: "queue", icon: "queue" },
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
            className="flex min-h-0 min-w-0 flex-1 justify-end pt-2"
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

type PlayingFrom = {
  label: string;
  icon: IconName;
  route: Route;
  playlist: Pick<Playlist, "id" | "title" | "artworkUrl" | "trackCount"> | null;
};

/** The "Playing from …" chip: where a click goes and the mark that belongs to that source. */
function usePlayingFrom(): PlayingFrom | null {
  const t = useT();
  const source = usePlayer((s) => s.source);
  const sourceLabel = useSourceLabel();
  const djActive = useDj((s) => s.active);
  // A playlist is the one source with its own face. Keep the chip live even when playback started from a list that
  // did not put the playlist itself in the query cache (a track row, a search result, a shared link).
  const playlistId = source.kind === "playlist" ? source.playlistId : null;
  const playlistQ = useQuery({
    queryKey: ["playlist", playlistId ?? ""],
    queryFn: () => call("data:playlist", playlistId!),
    enabled: !!playlistId,
    staleTime: Infinity,
  });
  if (source.kind === "static") {
    return djActive ? { label: t.dj, icon: "dj", route: { name: "dj" }, playlist: null } : null;
  }
  if (!sourceLabel) return null;
  switch (source.kind) {
    case "likes":
      return {
        label: sourceLabel,
        icon: "heart",
        route: source.userId === "me" ? { name: "likes" } : { name: "profile", userId: source.userId },
        playlist: null,
      };
    case "playlist": {
      const playlist =
        playlistQ.data ??
        queryClient.getQueryData<Playlist>(["playlist", source.playlistId]) ??
        useSettings.getState().pinnedPlaylists.find((p) => p.id === source.playlistId) ??
        null;
      return { label: playlist?.title ?? sourceLabel, icon: "playlists", route: { name: "playlist", id: source.playlistId }, playlist };
    }
    case "feed":
      return { label: sourceLabel, icon: "feed", route: { name: "feed" }, playlist: null };
    case "search":
      return { label: sourceLabel, icon: "search", route: { name: "search" }, playlist: null };
    case "userTracks":
      return { label: sourceLabel, icon: "user", route: { name: "profile", userId: source.userId }, playlist: null };
  }
}

/**
 * Resting (Settings → Appearance → Let the player rest): true after `delay` without the mouse or keys, false at the
 * first move. Only while `on`; the lyrics/queue never pass a delay, so reading and searching never fades the controls.
 */
function useResting(on: boolean, delay: number) {
  const [resting, setResting] = useState(false);
  useEffect(() => {
    if (!on) return;
    const rest = () => setResting(true);
    let timer = window.setTimeout(rest, delay);
    const wake = () => {
      setResting(false);
      window.clearTimeout(timer);
      timer = window.setTimeout(rest, delay);
    };
    const events = ["pointermove", "pointerdown", "keydown", "wheel"] as const;
    for (const e of events) window.addEventListener(e, wake, { passive: true });
    return () => {
      window.clearTimeout(timer);
      for (const e of events) window.removeEventListener(e, wake);
      setResting(false);
    };
  }, [on, delay]);
  return on && resting;
}

function StudioFull() {
  const t = useT();
  const close = useUi((s) => s.closeFull);
  const go = useNav((s) => s.go);
  const tab = useUi((s) => s.fullTab);
  const setTab = useUi((s) => s.setFullTab);
  const appearance = useUi((s) => s.appearance);
  const setAppearance = useUi((s) => s.setAppearance);
  const track = useCurrentTrack();
  const sound = useStreamTrack(track);
  const from = usePlayingFrom();
  // the track that starts after this one: a quiet "Up next: …" pill points at the queue while the words or the
  // visualizer are on screen
  const nextTrack = usePlayer((s) => s.queue[s.index + 1] ?? null);

  const canSend = useSocial((s) => !!s.status?.profile);
  const openSend = useSocial((s) => s.openSend);
  const words = useShownLyrics(track);
  const hasWordsNow = hasLyricsWords(words.data);
  // looking for the words by hand (for this track only); the mode decides whether the search runs at once or the
  // own-words editor opens first
  const [searchRequest, setSearchRequest] = useState<{ trackId: number; mode: "search" | "own" } | null>(null);
  const searching = !!track && searchRequest?.trackId === track.id;
  const searchMode = searching && searchRequest ? searchRequest.mode : null;
  const searchAction = useRef<HTMLButtonElement>(null);
  const openSearch = (mode: "search" | "own") => {
    if (track) setSearchRequest({ trackId: track.id, mode });
  };
  const endSearch = () => {
    setSearchRequest(null);
    requestAnimationFrame(() => searchAction.current?.focus());
  };
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      const action = lyricsEscape(searching, e.defaultPrevented || e.repeat || !!document.querySelector('[role="dialog"], [role="alertdialog"], [role="menu"]'));
      if (!action) return;
      e.preventDefault();
      if (action === "search") {
        setSearchRequest(null);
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
  // only the visualizer rests; reading lyrics or working the queue keeps every control in place
  const restingOn = useSettings((s) => s.prefs.restingPlayer);
  const restDelay = restingDelay(tab);
  const resting = useResting(restingOn && !!track && !specOpen && restDelay !== null, restDelay ?? REST_AFTER_MS);

  return (
    <motion.section
      aria-label={t.nowPlaying}
      initial={{ opacity: 0, scale: 0.985 }}
      animate={{ opacity: 1, scale: 1, transition: slowMove() }}
      exit={{ opacity: 0, scale: 0.985, transition: exit() }}
      className={`now-playing absolute inset-0 z-40 overflow-hidden${resting ? " resting" : ""}`}
    >
      <div className="np-scrim absolute inset-0 transition-colors duration-500" data-visualizer={tab === "visualizer" ? "" : undefined} />
      <header className="s-ftb">
        {track && from && (
          <button
            type="button"
            className="s-from s-glass"
            onClick={() => {
              close();
              go(from.route);
            }}
            title={`${t.playingFrom} ${from.label}`}
          >
            <span className="s-from-mark grid h-5 w-5 shrink-0 place-items-center overflow-hidden rounded-[3px] bg-white/10">
              {from.playlist ? <PlaylistCover playlist={from.playlist} size="large" /> : <Icon name={from.icon} size={14} />}
            </span>
            <span className="flex min-w-0 items-center gap-1 truncate">
              {t.playingFrom} <b className="truncate">{from.label}</b>
            </span>
            <span aria-hidden="true" className="s-from-chevron">›</span>
          </button>
        )}
        {/* "Up next: …" — top centre, clear of the source chip, the room and the window buttons; a click opens the
            queue tab. Only while the words or the visualizer are on screen and there is something to play next. */}
        {track && (tab === "lyrics" || tab === "visualizer") && nextTrack && (
          <div className="pointer-events-none absolute inset-x-0 top-0 flex h-12 items-center justify-center">
            <button
              type="button"
              className="s-next"
              onClick={() => setTab("queue")}
              title={t.nextUpTitle(nextTrack.title)}
              aria-label={t.nextUpTitle(nextTrack.title)}
            >
              <Icon name="queue" size={13} className="shrink-0" />
              <span className="shrink-0">{t.upNext}:</span>
              <b className="min-w-0 truncate font-semibold text-text">{nextTrack.title}</b>
            </button>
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
          <div className="ml-1 flex h-full items-center gap-2">
            <button
              type="button"
              className="s-btn s-glass s-tip no-drag !h-8 !px-2.5"
              onClick={close}
              aria-label={t.fullPlayerClose}
              data-tip={t.fullPlayerClose}
            >
              <Icon name="chevronDown" size={16} />
              <span className="rounded border border-[var(--s-line2)] px-1 font-type text-[10px] leading-4 text-muted">Esc</span>
            </button>
            <span aria-hidden="true" className="s-ftb-sep" />
            <WindowButtons />
          </div>
        </div>
      </header>
      {track ? (
        <StudioBody track={track} sound={sound} right={right} scale={tab === "visualizer" ? 1.08 : 1} bottom={bottomBand ? spec.height + 80 : 68}>
          {tab === "queue" ? (
            <div className="s-fullq-panel s-glass w-full max-w-[540px]">{listeners ? <RoomPanel /> : <QueuePanel showCurrent={false} />}</div>
          ) : searching ? (
            <div className="lyrics-search-surface my-6 max-h-full w-full max-w-[560px] overflow-y-auto rounded-xl p-4" data-keys-own>
              <ManualSearch
                key={`${track.id}:${searchMode}`}
                track={track}
                onDone={endSearch}
                autoSearch={searchMode === "search"}
                initialOwn={searchMode === "own"}
              />
            </div>
          ) : (
            <div className={`lyrics-stage relative flex min-h-0 w-full max-w-[640px] flex-col ${tab === "lyrics" ? "" : "hidden"}`}>
              <div className="min-h-0 flex-1">
                {tab === "lyrics" && <Words key={track.id} track={track} onSearch={() => openSearch("search")} onOwn={() => openSearch("own")} searchRef={searchAction} />}
              </div>
              {!words.isPending && hasWordsNow && (
                <div className="lyrics-actions flex shrink-0 flex-wrap items-center gap-3 rounded-lg p-3 text-xs text-white/85">
                  <LyricsSource lyrics={words.data} syncing={words.syncing} />
                  {Boolean(words.data?.synced?.length) && <LyricsTimingControl />}
                  <button ref={searchAction} type="button" className="s-btn ml-auto" onClick={() => openSearch("search")}>
                    {t.lyricsWrong}
                  </button>
                </div>
              )}
            </div>
          )}
        </StudioBody>
      ) : (
        <p className="relative grid h-full place-items-center text-sm text-muted">{t.nothingPlaying}</p>
      )}
      {track && tab === "lyrics" && <ReviewBar track={track} />}
      {track && bottomBand && <BottomSpectrum look={spec} />}
      <SpectrumPopover open={specOpen} onClose={() => setSpecOpen(false)} />
      <div className="s-dock-wrap">
        <div className="s-dock s-glass" role="tablist" aria-label={t.nowPlaying}>
          {TABS.map((x) => (
            <button key={x.id} type="button" role="tab" aria-selected={tab === x.id} className={tab === x.id ? "on" : ""} title={x.id === "visualizer" ? t.visualizerModeHint : undefined} onClick={() => setTab(x.id)}>
              <Icon name={x.icon} size={14} />
              {label(x.id)}
            </button>
          ))}
        </div>
        <div className="s-dock s-dock-tools s-glass">
          <button
            type="button"
            className={specOpen ? "on" : ""}
            onClick={() => {
              setAppearance(null);
              setSpecOpen((o) => !o);
            }}
            aria-expanded={specOpen}
            aria-label={t.spectrumSettings}
            data-spectrum-toggle
            title={t.spectrumModeHint}
          >
            <Icon name="sparkle" size={14} />
            {t.spectrumShort}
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
            title={t.background}
          >
            <Icon name="image" size={14} />
            {t.background}
          </button>
        </div>
      </div>
    </motion.section>
  );
}

function Full() {
  const studioFull = useSettings((s) => s.prefs.look.design === "studio");
  const trackId = useCurrentTrack()?.id ?? 0;
  return <LyricsOffsetSession key={trackId} trackId={trackId}>{studioFull ? <StudioFull /> : <OgFull />}</LyricsOffsetSession>;
}

function OgFull() {
  const t = useT();
  const close = useUi((s) => s.closeFull);
  const track = useCurrentTrack();
  const sound = useStreamTrack(track);
  const studio = useSettings((s) => s.prefs.look.design === "studio");
  const words = useShownLyrics(track);
  const hasWordsNow = hasLyricsWords(words.data);
  const split = !!track;
  const [searchRequest, setSearchRequest] = useState<{ trackId: number; mode: "search" | "own" } | null>(null);
  const searching = !!track && searchRequest?.trackId === track.id;
  const searchMode = searching && searchRequest ? searchRequest.mode : null;
  const searchAction = useRef<HTMLButtonElement>(null);
  const openSearch = (mode: "search" | "own") => {
    if (track) setSearchRequest({ trackId: track.id, mode });
  };
  const endSearch = () => {
    setSearchRequest(null);
    requestAnimationFrame(() => searchAction.current?.focus());
  };

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      const action = lyricsEscape(searching, e.defaultPrevented || e.repeat || !!document.querySelector('[role="dialog"], [role="alertdialog"], [role="menu"]'));
      if (!action) return;
      e.preventDefault();
      if (action === "search") {
        setSearchRequest(null);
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
        // one neutral glass veil over the scene, the same ink as the panels — never a colder blue-black
        <div className="absolute inset-0" style={{ background: "rgba(var(--glass-rgb), 0.28)" }} />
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
            searching ? (
              <div className="lyrics-search-surface min-h-0 overflow-y-auto rounded-xl p-4">
                <ManualSearch key={`${track.id}:${searchMode}`} track={track} onDone={endSearch} autoSearch={searchMode === "search"} initialOwn={searchMode === "own"} />
              </div>
            ) : (
              <div className="lyrics-stage relative flex min-h-0 min-w-0 flex-col">
                <div className="min-h-0 flex-1"><Words key={track.id} track={track} onSearch={() => openSearch("search")} onOwn={() => openSearch("own")} searchRef={searchAction} /></div>
                {!words.isPending && hasWordsNow && (
                  <div className="lyrics-actions flex flex-wrap items-center gap-3 rounded-lg p-3 text-xs text-white/85">
                    <LyricsSource lyrics={words.data} syncing={words.syncing} />
                    {Boolean(words.data?.synced?.length) && <LyricsTimingControl />}
                    <button ref={searchAction} type="button" className="s-btn" onClick={() => openSearch("search")}>{t.lyricsWrong}</button>
                  </div>
                )}
              </div>
            )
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
