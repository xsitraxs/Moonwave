import { useCallback, useEffect, useRef, useState, type CSSProperties, type WheelEvent } from "react";
import { artwork, isLocalTrack } from "@shared/types";
import { useT } from "@/i18n";
import { duration } from "@/lib/format";
import { setMiniPlayer } from "@/lib/miniPlayer";
import { toggleLike, useCanLike, useLiked } from "@/state/likes";
import { player, useCurrentTrack, usePlayer, usePosition } from "@/state/player";
import { WindowButtons } from "@/components/chrome/TitleBar";
import { useSettings } from "@/state/settings";
import Icon, { type IconName } from "@/components/ui/Icon";

export default function MiniPlayer() {
  const t = useT();
  const track = useCurrentTrack();
  const history = useSettings((s) => s.history);
  const progress = useSettings((s) => s.trackProgress);
  const displayTrack = track ?? history[0] ?? null;
  const status = usePlayer((s) => s.status);
  const total = usePlayer((s) => s.duration);
  const position = usePosition((s) => s.position);
  const volume = usePlayer((s) => s.volume);
  const muted = usePlayer((s) => s.muted);
  const canLike = useCanLike();
  const localLikes = useSettings((s) => s.prefs.localLikes);
  const liked = useLiked(displayTrack?.id);
  const playing = status === "playing" || status === "loading";
  const button = (icon: IconName, label: string, onClick: () => void, disabled = false) => (
    <button type="button" aria-label={label} title={label} disabled={disabled} onClick={onClick} className="s-ib !h-9 !w-9"><Icon name={icon} size={20} /></button>
  );

  const resume = () => (track ? player.toggle() : player.playFrom(history, 0, { kind: "static" }, displayTrack ? progress[`t:${displayTrack.id}`] : undefined));

  // the volume key: a click mutes, the wheel steps ±5% (the player bar's step) and shows the new percent for a moment
  const [pct, setPct] = useState<number | null>(null);
  const pctTimer = useRef(0);
  useEffect(() => () => window.clearTimeout(pctTimer.current), []);
  const stepVolume = (delta: number) => {
    const v = Math.max(0, Math.min(1, volume + delta));
    player.setVolume(v);
    setPct(Math.round(v * 100));
    window.clearTimeout(pctTimer.current);
    pctTimer.current = window.setTimeout(() => setPct(null), 900);
  };
  const onWheel = (e: WheelEvent<HTMLButtonElement>) => stepVolume(e.deltaY < 0 ? 0.05 : -0.05);

  const [dragState, setDragState] = useState<{ trackId: number; position: number } | null>(null);
  const pointerDown = useRef(false);
  const dragValueRef = useRef<number | null>(null);
  const dragPosition: number | null = dragState && track && dragState.trackId === track.id ? dragState.position : null;
  const isDragging = dragPosition !== null;

  useEffect(() => {
    pointerDown.current = false;
    dragValueRef.current = null;
  }, [track?.id]);

  const finishDrag = useCallback(() => {
    if (!pointerDown.current) return;
    pointerDown.current = false;
    const next = dragValueRef.current;
    dragValueRef.current = null;
    setDragState(null);
    if (next !== null) player.seek(next);
  }, []);

  useEffect(() => {
    if (!isDragging) return;
    window.addEventListener("pointerup", finishDrag);
    window.addEventListener("pointercancel", finishDrag);
    return () => {
      window.removeEventListener("pointerup", finishDrag);
      window.removeEventListener("pointercancel", finishDrag);
    };
  }, [isDragging, finishDrag]);

  const shownPosition = dragPosition ?? position;
  const max = Math.max(total, 1);
  const fill = total > 0 ? Math.min(100, (shownPosition / total) * 100) : 0;

  return (
    <div className="mini-player" data-theme-scope="">
      <header className="s-tb mini-header">
        <span className="min-w-0 truncate font-semibold">{t.miniPlayer}</span>
        <div className="ml-auto flex h-full shrink-0 items-center">
          {button("expand", t.exitMiniPlayer, () => void setMiniPlayer(false))}
          <WindowButtons />
        </div>
      </header>
      <div className="mini-body">
        {/* the cover is the big obvious play/pause: its tooltip says so */}
        <button
          type="button"
          className="mini-cover group/cover relative"
          disabled={!displayTrack}
          aria-label={playing ? t.pause : t.play}
          title={playing ? t.pause : t.play}
          onClick={resume}
        >
          {displayTrack?.artworkUrl ? <img src={artwork(displayTrack.artworkUrl, "large") ?? undefined} alt="" /> : <Icon name="disc" size={30} />}
          {displayTrack && (
            <span aria-hidden="true" className="absolute inset-0 grid place-items-center bg-black/45 text-white opacity-0 transition-opacity motion-color group-hover/cover:opacity-100 group-focus-visible/cover:opacity-100">
              <Icon name={playing ? "pause" : "play"} size={22} />
            </span>
          )}
        </button>
        <div className="min-w-0 flex-1">
          <div className="truncate text-[14px] font-semibold text-text" title={displayTrack?.title}>{displayTrack?.title ?? t.nothingPlaying}</div>
          {displayTrack && <div className="truncate text-[12px] text-muted" title={displayTrack.artist}>{displayTrack.artist}</div>}
          <div className="mt-1 flex items-center gap-2">
            {button("prev", t.previous, player.prev, !track)}
            <button type="button" className="s-pp h-9 w-9" aria-label={playing ? t.pause : t.play} title={playing ? t.pause : t.play} onClick={resume} disabled={!displayTrack}><Icon name={playing ? "pause" : "play"} size={20} /></button>
            {button("next", t.next, player.next, !track)}
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {/* the ♥ and the sound live here now: no need to unfold the whole window for them */}
          {canLike && displayTrack && (!isLocalTrack(displayTrack.id) || localLikes) && (
            <button
              type="button"
              className={`s-ib !h-9 !w-9 ${liked ? "on" : ""}`}
              aria-pressed={liked}
              aria-label={liked ? t.unlike : t.like}
              title={liked ? t.unlike : t.like}
              onClick={() => void toggleLike(displayTrack)}
            >
              <Icon name="heart" size={18} filled={liked} />
            </button>
          )}
          <span className="relative">
            <button
              type="button"
              className="s-ib !h-9 !w-9"
              aria-pressed={muted}
              aria-label={muted ? t.unmute : t.mute}
              title={muted ? t.unmute : t.mute}
              onClick={player.toggleMute}
              onWheel={onWheel}
            >
              <Icon name={muted || volume === 0 ? "mute" : "volume"} size={18} />
            </button>
            {/* the percent shows while the wheel turns; it floats over the row, so the layout never moves */}
            <output
              aria-hidden="true"
              className={`pointer-events-none absolute -top-3.5 left-1/2 -translate-x-1/2 rounded border border-[var(--s-line2)] bg-[rgba(16,16,20,0.96)] px-1.5 text-[11px] tabular-nums text-text transition-opacity motion-color ${pct === null ? "opacity-0" : "opacity-100"}`}
            >
              {pct ?? 0}%
            </output>
          </span>
        </div>
      </div>
      <div className="mini-progress">
        <span>{duration(shownPosition * 1000)}</span>
        <input
          type="range"
          className="mini-seek"
          min={0}
          max={max}
          step={0.1}
          value={Math.min(shownPosition, max)}
          disabled={!track || !total}
          aria-label={t.hkSeek}
          aria-valuetext={`${duration(shownPosition * 1000)} / ${duration(total * 1000)}`}
          onPointerDown={() => {
            if (!track) return;
            pointerDown.current = true;
            dragValueRef.current = null;
            setDragState({ trackId: track.id, position: Math.min(position, max) });
          }}
          onPointerUp={finishDrag}
          onPointerCancel={finishDrag}
          onChange={(event) => {
            if (!track) return;
            const next = Number(event.target.value);
            if (pointerDown.current) {
              dragValueRef.current = next;
              setDragState({ trackId: track.id, position: next });
            } else {
              player.seek(next);
            }
          }}
          style={{ "--fill": `${fill}%` } as CSSProperties}
        />
        <span>{duration(total * 1000)}</span>
      </div>
    </div>
  );
}