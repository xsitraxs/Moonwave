import { memo, useId, type KeyboardEvent } from "react";
import { artwork, isLocalTrack, type Track } from "@shared/types";
import { useT } from "@/i18n";
import { duration } from "@/lib/format";
import { availabilityState } from "@/lib/availability";
import { call } from "@/lib/sky";
import { toggleLike, useCanLike, useLiked } from "@/state/likes";
import { useNav } from "@/state/nav";
import { player, useSubs } from "@/state/player";
import { useSettings } from "@/state/settings";
import { useUi } from "@/state/ui";
import Icon from "../ui/Icon";
import AvailabilityBadge from "./AvailabilityBadge";

export const ROW_HEIGHT = 56;

/** Yellow marker stroke at the left edge of the playing row (the night design). */
function MarkerStroke() {
  return (
    <svg aria-hidden="true" viewBox="0 0 8 56" preserveAspectRatio="none" className="absolute left-0 top-1 h-[calc(100%-0.5rem)] w-2 text-glow">
      <path d="M4.2 2 C 3.1 14, 5 27, 3.6 40 C 3.2 46, 4.6 51, 4 54" fill="none" stroke="currentColor" strokeWidth={4} strokeLinecap="round" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

/** The round action buttons at the end of a row: one size, one style. */
const ACTION = "track-row-action grid h-8 w-8 place-items-center rounded-full transition-[color,background-color,opacity] motion-color";
/** what only shows while the row is pointed at or has the focus inside it */
const REVEAL = "opacity-0 group-focus-within:opacity-100 group-hover:opacity-100";

interface Props {
  track: Track;
  index: number;
  current: boolean;
  playing: boolean;
  onPlay: (index: number) => void;
  /** roving tabindex: only the row the arrows move between may be tabbed into */
  focused: boolean;
}

/**
 * One track. Plain and readable — no filters here, there are thousands of these. Double-click or Enter plays;
 * ↑/↓ move between rows.
 *
 * The playing row is marked differently per design: the night one keeps its marker stroke and scratched ✦, the
 * studio one has the sidebar's straight accent mark, a soft fill, the title in the accent and a live equalizer in
 * the number column. In studio the number column never turns into a second Play button: an ordinary row shows its
 * number and the cover is the one explicit trigger; on the playing row the equalizer itself becomes the pause/play
 * glyph, and the cover only dims.
 */
function TrackRow({ track, index, current, playing, onPlay, focused }: Props) {
  const t = useT();
  const hintId = useId();
  const go = useNav((s) => s.go);
  const openMenu = useUi((s) => s.openMenu);
  const canLike = useCanLike();
  const studio = useSettings((s) => s.prefs.look.design === "studio");
  const localLikes = useSettings((s) => s.prefs.localLikes);
  const showLike = canLike && (!isLocalTrack(track.id) || localLikes);
  const liked = useLiked(track.id);
  // a protected track plays through another upload when substitution is on (and one exists)
  const subOn = useSettings((s) => track.playability !== "ok" && s.prefs.substitute && !s.prefs.noSubstitute.includes(track.id));
  const sub = useSubs((s) => (track.playability === "ok" ? undefined : s.byTrack[track.id]));
  const alt = subOn && sub?.state === "found" ? sub.candidates[sub.pick] : undefined;
  const unplayable = (track.playability === "blocked" || track.playability === "drm") && (!subOn || sub?.state === "none");
  const badge = track.playability === "ok" ? null : alt ? t.alt : unplayable ? t.soundcloudOnly : t[track.playability];
  const preview = track.playability === "preview";
  const meaning = preview ? t.previewMeaning : track.playability === "drm" ? t.drmMeaning : "";
  const state = availabilityState({ alternate: !!alt, substitute: subOn, unplayable, preview, none: sub?.state === "none", failed: !!sub?.failed });
  const detail = {
    alternate: alt ? t.altHint(alt.user.username) : "",
    off: t.replacementOff,
    unavailable: t.unplayable,
    previewOnly: t.previewOnly,
    replacePreview: t.willSubstitutePreview,
    replaceProtected: t.willSubstitute,
  }[state];
  const hint = [meaning, detail].filter(Boolean).join(" ");

  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.target !== e.currentTarget) return;
    if (e.key === "Enter") onPlay(index);
    else if (e.key === "ContextMenu" || (e.shiftKey && e.key === "F10")) {
      e.preventDefault();
      const r = e.currentTarget.getBoundingClientRect();
      openMenu(r.left + 48, r.top + r.height / 2, track);
    }
  };

  // studio labels the row's actions itself (`.s-tip-row` puts the label to the left of the button, inside the
  // row); the night design keeps its native titles
  const TIP = studio ? " s-tip s-tip-row" : "";
  const tip = (text: string) => (studio ? { "data-tip": text } : { title: text });
  const playLabel = current && playing ? t.pause : `${t.play}: ${track.title}`;
  // a row that can't play is dimmed cell by cell, so the actions and their labels stay readable
  const dim = unplayable ? "opacity-45" : "";
  // studio marks the playing row with its own classes (styles/studio.css); the night design keeps the marker stroke
  const marked = current && studio;

  return (
    <div
      role="row"
      tabIndex={focused ? 0 : -1}
      data-index={String(index)}
      aria-rowindex={index + 1}
      aria-current={current || undefined}
      aria-disabled={unplayable || undefined}
      title={badge ? hint : undefined}
      aria-describedby={badge ? hintId : undefined}
      onDoubleClick={() => onPlay(index)}
      onContextMenu={(e) => {
        e.preventDefault();
        openMenu(e.clientX, e.clientY, track);
      }}
      onKeyDown={onKey}
      className={`track-row group relative grid h-full grid-cols-[2.25rem_2.75rem_minmax(0,1fr)_auto_3.5rem] items-center gap-3 rounded-md pl-3 pr-2 outline-offset-[-2px] transition-colors motion-color hover:bg-white/[0.06] focus-within:bg-white/[0.05] ${marked ? "s-current" : ""}`}
    >
      {current && !studio && <MarkerStroke />}
      <div role="gridcell" className={dim}>
        <button type="button" tabIndex={-1} aria-label={playLabel} onClick={() => onPlay(index)} className="grid h-8 w-8 place-items-center font-type text-xs text-muted">
          {current ? (
            studio ? (
              <>
                <span className={`s-eq group-hover:hidden ${playing ? "" : "paused"}`} aria-hidden="true">
                  <i style={{ height: "60%" }} />
                  <i />
                  <i style={{ height: "40%" }} />
                </span>
                <Icon name={playing ? "pause" : "play"} size={16} className="hidden text-glow group-hover:block" />
              </>
            ) : (
              <>
                <span className={`text-base text-glow group-hover:hidden ${playing ? "" : "opacity-70"}`} aria-hidden="true">
                  ✦
                </span>
                <Icon name={playing ? "pause" : "play"} size={16} className="hidden text-glow group-hover:block" />
              </>
            )
          ) : studio ? (
            <span>{index + 1}</span>
          ) : (
            <>
              <span className="group-hover:hidden">{index + 1}</span>
              <Icon name="play" size={16} className="hidden text-text group-hover:block" />
            </>
          )}
        </button>
      </div>
      <div className={`h-10 w-10 ${dim}`} role="gridcell">
        <button
          type="button"
          tabIndex={-1}
          aria-label={playLabel}
          onClick={() => onPlay(index)}
          className="relative h-full w-full overflow-hidden rounded-sm bg-[var(--paper)] ring-1 ring-inset ring-white/[0.06] transition-[box-shadow] group-hover:ring-white/20"
        >
          {track.artworkUrl && <img src={artwork(track.artworkUrl, "large") ?? undefined} alt="" loading="lazy" decoding="async" className="h-full w-full object-cover" draggable={false} />}
          <span aria-hidden="true" className="absolute inset-0 grid place-items-center bg-black/45 text-white opacity-0 transition-opacity group-hover:opacity-100">
            {/* on the playing row the number column already shows the pause/play glyph: no second icon here */}
            {!marked && <Icon name={current && playing ? "pause" : "play"} size={14} />}
          </span>
        </button>
      </div>
      <div className={`min-w-0 ${dim}`} role="gridcell">
        <button
          type="button"
          tabIndex={-1}
          onClick={() => go({ name: "track", id: track.id })}
          className={`block max-w-full truncate text-left text-[15px] font-semibold hover:underline ${marked ? "text-[var(--accent)]" : "text-text"}`}
        >
          {track.title}
        </button>
        <div className="flex min-w-0 items-center gap-2 text-[13px] text-muted empty:hidden">
          {track.artist && (
            <button type="button" tabIndex={-1} className="truncate hover:text-text hover:underline" onClick={() => go({ name: "profile", userId: track.user.id })}>
              {track.artist}
            </button>
          )}
          {badge && <AvailabilityBadge id={hintId} label={badge} hint={hint} alternate={!!alt} />}
        </div>
      </div>
      <div className="track-row-actions flex items-center gap-0.5" role="gridcell">
        {unplayable && (
          <button type="button" aria-label={t.openOnSoundCloud} {...tip(t.openOnSoundCloud)} className={`${ACTION}${TIP} ${REVEAL} text-muted hover:bg-white/[0.08] hover:text-text`} onClick={() => void call("shell:open", track.permalinkUrl)}>
            <Icon name="external" size={16} />
          </button>
        )}
        {showLike && (
          <button
            type="button"
            aria-label={liked ? t.unlike : t.like}
            {...tip(liked ? t.unlike : t.like)}
            aria-pressed={liked}
            // a liked track keeps its accent heart in the row, so the list says what is liked without a hover
            className={`${ACTION}${TIP} ${liked ? "text-glow opacity-100" : `${REVEAL} text-muted hover:text-text`} hover:bg-white/[0.08]`}
            onClick={() => void toggleLike(track)}
          >
            <Icon name="heart" size={16} filled={liked} />
          </button>
        )}
        <button type="button" aria-label={t.playNext} {...tip(t.playNext)} className={`${ACTION}${TIP} ${REVEAL} text-muted hover:bg-white/[0.08] hover:text-text`} onClick={() => player.playNext(track)}>
          <Icon name="playNext" size={16} />
        </button>
        <button type="button" aria-label={t.addToQueueEnd} {...tip(t.addToQueueEnd)} className={`${ACTION}${TIP} ${REVEAL} text-muted hover:bg-white/[0.08] hover:text-text`} onClick={() => player.addToQueue(track)}>
          <Icon name="queue" size={16} />
        </button>
        <button
          type="button"
          aria-label={t.moreActions}
          {...tip(t.moreActions)}
          className={`${ACTION}${TIP} ${REVEAL} text-muted hover:bg-white/[0.08] hover:text-text`}
          onClick={(e) => {
            const r = e.currentTarget.getBoundingClientRect();
            openMenu(r.right, r.bottom + 4, track);
          }}
        >
          <Icon name="more" size={16} />
        </button>
      </div>
      <div className={`text-right font-type text-xs text-muted tabular-nums ${dim}`} role="gridcell">
        {duration(track.durationMs)}
      </div>
    </div>
  );
}

export default memo(TrackRow);
