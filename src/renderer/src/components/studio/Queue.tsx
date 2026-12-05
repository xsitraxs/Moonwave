import { restoreQueueTail } from "@/state/queue";
import { Fragment, memo, useCallback, useRef, useState, type KeyboardEvent, type UIEvent } from "react";
import type { Playlist, QueueSource, Track } from "@shared/types";
import { artwork } from "@shared/types";
import { queryClient } from "@/api/queries";
import { DjStartArtistButton, DjStartGenreButton, DjStartLikesButton, DjStartMoodButton, DjStartPlaylistButton, DjStatusText, DjToggle, DjWhyLine } from "@/components/dj/bits";
import { useT, dateLocale } from "@/i18n";
import { duration } from "@/lib/format";
import { dj, useDj } from "@/state/dj";
import { useNav } from "@/state/nav";
import { player, usePlayer } from "@/state/player";
import { useRoom } from "@/state/room";
import { useSettings } from "@/state/settings";
import { useUi } from "@/state/ui";
import { createPlaylist } from "@/lib/playlists";
import RoomPanel from "../room/RoomPanel";
import Icon from "../ui/Icon";

const INITIAL_SHOWN = 60;
const STEP_SHOWN = 60;
const MAX_SHOWN = 200;

/** "Playing from …": the list the queue came from, in words. */
export function useSourceLabel(): string | null {
  const t = useT();
  const source = usePlayer((s) => s.source);
  return sourceLabel(source, t);
}

export function sourceLabel(source: QueueSource, t: ReturnType<typeof useT>): string | null {
  switch (source.kind) {
    case "likes":
      return source.userId === "me" ? t.sourceLikes : t.likes;
    case "playlist":
      return queryClient.getQueryData<Playlist>(["playlist", source.playlistId])?.title ?? useSettings.getState().pinnedPlaylists.find((p) => p.id === source.playlistId)?.title ?? t.playlist;
    case "feed":
      return t.sourceFeed;
    case "search":
      return t.sourceSearch(source.query);
    case "userTracks":
      return t.tracksTab;
    default:
      return null;
  }
}

function Cover({ url, size }: { url: string | null; size: number }) {
  return (
    <span className="block shrink-0 overflow-hidden rounded-[4px] bg-white/[0.06]" style={{ width: size, height: size }}>
      {url && <img src={artwork(url, size > 40 ? "t300x300" : "large") ?? undefined} alt="" loading="lazy" className="h-full w-full object-cover" draggable={false} />}
    </span>
  );
}

interface ItemProps {
  track: Track;
  index: number;
  alt: boolean;
  dragging: boolean;
  over: boolean;
  below: boolean;
  onDragStart: (index: number) => void;
  onDragOver: (index: number) => void;
  onDrop: (index: number) => void;
  onDragEnd: () => void;
}

const Item = memo(function Item({ track, index, alt, dragging, over, below, onDragStart, onDragOver, onDrop, onDragEnd }: ItemProps) {
  const t = useT();
  const djSuggested = useDj((s) => s.reasons[track.id] !== undefined);
  const onKey = (e: KeyboardEvent) => {
    if (e.target !== e.currentTarget) return;
    if (e.key === "Enter") player.jumpTo(index);
    // the same way out as the × button: a dismissed suggestion is never suggested again (a plain removal would
    // leave it in the session's reasons and could chain the next round from a track that is gone)
    else if (e.key === "Delete") {
      if (djSuggested) dj.dismiss(track.id);
      else player.removeAt(index);
    }
    else if (e.altKey && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
      e.preventDefault();
      player.move(index, index + (e.key === "ArrowUp" ? -1 : 1));
    }
  };
  return (
    <li
      draggable
      tabIndex={0}
      onDragStart={(e) => {
        e.dataTransfer.effectAllowed = "move";
        onDragStart(index);
      }}
      onDragOver={(e) => {
        e.preventDefault();
        onDragOver(index);
      }}
      onDrop={(e) => {
        e.preventDefault();
        onDrop(index);
      }}
      onDragEnd={onDragEnd}
      onDoubleClick={() => player.jumpTo(index)}
      onKeyDown={onKey}
      className={`s-qi group relative cursor-default ${djSuggested ? "s-qi-auto" : ""} ${dragging ? "opacity-40" : ""}`}
    >
      {over && <span aria-hidden="true" className={`absolute inset-x-2 ${below ? "-bottom-px" : "-top-px"} h-0.5 rounded bg-[var(--accent)]`} />}
      <span aria-hidden="true" className="-ml-1 mr-0.5 hidden shrink-0 cursor-grab text-[var(--s-dim)] opacity-60 group-hover:inline-flex group-focus-within:inline-flex">
        <Icon name="grip" size={12} />
      </span>
      <button type="button" tabIndex={-1} aria-label={`${t.play}: ${track.title}`} onClick={() => player.jumpTo(index)} className="relative shrink-0 overflow-hidden rounded-[4px]">
        <Cover url={track.artworkUrl} size={28} />
        <span aria-hidden="true" className="absolute inset-0 grid place-items-center bg-black/50 text-white opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100">
          <Icon name="play" size={11} />
        </span>
      </button>
      <span className="min-w-0 flex-1">
        <span className="t flex items-center">
          <span className="truncate">{track.title}</span>
          {alt && <span className="s-tag shrink-0" title={t.altTip}>ALT</span>}
        </span>
        <span className="s block">{track.artist}</span>
        {djSuggested && <DjWhyLine trackId={track.id} className="text-[11px] text-[var(--s-dim)]" />}
      </span>
      <span className="d group-hover:hidden group-focus-within:hidden">{duration(track.durationMs)}</span>
      <button type="button" aria-label={`${t.remove}: ${track.title}`} title={t.remove} onClick={() => (djSuggested ? dj.dismiss(track.id) : player.removeAt(index))} className="ml-auto hidden h-6 w-6 place-items-center rounded-md text-[var(--s-dim)] hover:text-text group-focus-within:grid group-hover:grid">
        <Icon name="close" size={12} />
      </button>
    </li>
  );
});

/** What is playing and what comes next; drag to reorder (or Alt+↑/↓), Delete removes, double-click plays. */
export function QueueList({ showCurrent = true, shownLimit = MAX_SHOWN }: { showCurrent?: boolean; shownLimit?: number } = {}) {
  const t = useT();
  const queue = usePlayer((s) => s.queue);
  const index = usePlayer((s) => s.index);
  const pending = usePlayer((s) => s.pending.length);
  const autoFrom = usePlayer((s) => s.autoFrom);
  const reasons = useDj((s) => s.reasons);
  const substitute = useSettings((s) => s.prefs.substitute);
  const from = useSourceLabel();
  const [drag, setDrag] = useState<number | null>(null);
  const [over, setOver] = useState<number | null>(null);
  const dragRef = useRef<number | null>(null);

  const handleDragStart = useCallback((qi: number) => {
    dragRef.current = qi;
    setDrag(qi);
  }, []);
  const handleDragOver = useCallback((qi: number) => {
    setOver((prev) => (prev === qi ? prev : qi));
  }, []);
  const handleDrop = useCallback((qi: number) => {
    if (dragRef.current !== null) player.move(dragRef.current, qi);
    dragRef.current = null;
    setDrag(null);
    setOver(null);
  }, []);
  const handleDragEnd = useCallback(() => {
    dragRef.current = null;
    setDrag(null);
    setOver(null);
  }, []);

  const current = queue[index];
  const limit = Math.min(MAX_SHOWN, Math.max(INITIAL_SHOWN, shownLimit));
  const upcoming = queue.slice(index + 1, index + 1 + limit);
  const more = queue.length - (index + 1) + pending;
  const firstDj = upcoming.findIndex((tr) => reasons[tr.id] !== undefined);
  const djHead = firstDj < 0 ? -1 : index + 1 + firstDj;

  return (
    <>
      {showCurrent && current && (
        <div className="s-np">
          <Cover url={current.artworkUrl} size={44} />
          <div className="min-w-0">
            {from && <div className="s-lbl mb-[3px] truncate">{from}</div>}
            <div className="truncate text-[13px] font-semibold text-text">{current.title}</div>
            <div className="truncate text-[11.5px] text-[var(--s-dim)]">{current.artist}</div>
          </div>
        </div>
      )}
      <div className={`s-lbl mx-1.5 mb-1 flex ${showCurrent ? "mt-4" : "mt-1"}`}>
        {t.upNext}
        {more > 0 && <span className="ml-auto normal-case tracking-normal text-[12px]">{t.moreCount(more)}</span>}
      </div>
      {upcoming.length ? (
        <ol>
          {upcoming.map((track, i) => {
            const qi = index + 1 + i;
            const isOver = over === qi && drag !== null && drag !== qi;
            return (
              <Fragment key={`${track.id}-${qi}`}>
                {qi === djHead && <div className="s-lbl mx-1.5 mb-1 mt-3">{t.djSuggestions}</div>}
                {qi === autoFrom && <div className="s-lbl mx-1.5 mb-1 mt-3">{t.autopilotHeading}</div>}
                {/* move() takes the final index: dragged down, the item lands under the hovered row, so its gap line sits there too */}
                <Item
                  track={track}
                  index={qi}
                  alt={substitute && track.playability !== "ok"}
                  dragging={drag === qi}
                  over={isOver}
                  below={isOver && drag < qi}
                  onDragStart={handleDragStart}
                  onDragOver={handleDragOver}
                  onDrop={handleDrop}
                  onDragEnd={handleDragEnd}
                />
              </Fragment>
            );
          })}
        </ol>
      ) : (
        <div className="px-1.5 py-2 text-[12.5px] leading-relaxed text-[var(--s-dim)]">
          <p>{t.queueEmpty}</p>
          <p className="mt-1">{t.queueEmptyHint}</p>
          {/* with nothing queued there is room to say how the queue works; with tracks in it the same keys are in "?" */}
          <p className="mt-1">{t.queueKeysHint}</p>
        </div>
      )}
    </>
  );
}

function History() {
  const t = useT();
  const history = useSettings((s) => s.history);
  if (!history.length) return <p className="px-1.5 py-2 text-[12px] text-[var(--s-dim)]">{t.emptyHistory}</p>;
  return (
    <ol>
      {history.slice(0, 100).map((track, i) => (
        <li key={`${track.id}-${i}`}>
          <button type="button" onClick={() => player.playFrom(history, i, { kind: "static" })} className="s-qi group">
            <span className="relative shrink-0 overflow-hidden rounded-[4px]">
              <Cover url={track.artworkUrl} size={28} />
              <span aria-hidden="true" className="absolute inset-0 grid place-items-center bg-black/50 text-white opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100">
                <Icon name="play" size={11} />
              </span>
            </span>
            <span className="min-w-0 flex-1">
              <span className="t block">{track.title}</span>
              <span className="s block">{track.artist}</span>
            </span>
            <span className="d">{duration(track.durationMs)}</span>
          </button>
        </li>
      ))}
    </ol>
  );
}

/** The DJ session in the queue: state, stop/retry, a way to the page. Hidden while idle or after a clean stop. */
function DjStrip() {
  const t = useT();
  const open = useNav((s) => s.open);
  const active = useDj((s) => s.active);
  const status = useDj((s) => s.status);
  const origin = useDj((s) => s.origin);
  if (!active && status !== "error" && status !== "empty" && status !== "exhausted") return null;
  // an empty start keeps its way back: the origin carries the source, so the strip can offer it (a track
  // origin has no button — the toggle restarts from the current track when there is one)
  const wayBack =
    status === "empty" && origin?.kind === "likes" ? (
      <DjStartLikesButton className="!h-7 !px-2.5 !text-[12px]" />
    ) : status === "empty" && origin?.kind === "artist" ? (
      <DjStartArtistButton userId={origin.userId} name={origin.name} className="!h-7 !px-2.5 !text-[12px]" />
    ) : status === "empty" && origin?.kind === "playlist" ? (
      <DjStartPlaylistButton id={origin.id} title={origin.title} className="!h-7 !px-2.5 !text-[12px]" />
    ) : status === "empty" && origin?.kind === "genre" ? (
      <DjStartGenreButton query={origin.query} name={origin.name} className="!h-7 !px-2.5 !text-[12px]" />
    ) : status === "empty" && origin?.kind === "mood" ? (
      <DjStartMoodButton query={origin.query} name={origin.name} className="!h-7 !px-2.5 !text-[12px]" />
    ) : null;
  return (
    <div className="mx-1 mb-2 rounded-md bg-white/[0.05] px-2.5 py-2">
      <div className="flex items-center gap-1.5">
        <Icon name="dj" size={15} className="shrink-0 text-muted" />
        <b className="text-[12.5px] font-semibold text-text">{t.dj}</b>
        <button type="button" onClick={() => open("dj", { name: "dj" })} className="ml-auto text-[12px] text-[var(--s-dim)] hover:text-text">
          {t.djOpenPage}
        </button>
        {/* error / empty / exhausted have no session to stop: this is the way out of a finished status */}
        {!active && (
          <button type="button" aria-label={t.close} title={t.close} onClick={dj.clear} className="grid h-6 w-6 shrink-0 place-items-center rounded-md text-[var(--s-dim)] hover:text-text">
            <Icon name="close" size={12} />
          </button>
        )}
      </div>
      <DjStatusText className="mt-0.5 block text-[12px] text-[var(--s-dim)]" />
      <div className="mt-1.5 flex gap-2">
        <DjToggle className="!h-7 !px-2.5 !text-[12px]" />
        {status === "error" && (
          <button type="button" onClick={dj.retry} className="s-btn !h-7 !px-2.5 !text-[12px]">
            {t.retry}
          </button>
        )}
        {wayBack}
      </div>
    </div>
  );
}

/** Shared queue tabs, actions, scrollable track list, and Autopilot switch (sidebar & fullscreen). */
export function QueuePanel({ showCurrent = true }: { showCurrent?: boolean }) {
  const t = useT();
  const [tab, setTab] = useState<"next" | "history">("next");
  const currentId = usePlayer((s) => s.queue[s.index]?.id ?? null);
  const [windowState, setWindowState] = useState<{ trackId: number | null; shown: number }>({ trackId: currentId, shown: INITIAL_SHOWN });
  const shown = windowState.trackId === currentId ? windowState.shown : INITIAL_SHOWN;
  const upcomingTotal = usePlayer((s) => Math.max(0, s.queue.length - (s.index + 1)));
  const autopilot = useSettings((s) => s.prefs.autopilot);
  const setPref = useSettings((s) => s.setPref);
  const djActive = useDj((s) => s.active);
  const hasUpcoming = usePlayer((s) => s.queue.length > s.index + 1 || s.pending.length > 0);
  const toast = useUi((s) => s.showToast);

  const onListScroll = useCallback(
    (e: UIEvent<HTMLDivElement>) => {
      if (tab !== "next" || shown >= MAX_SHOWN || shown >= upcomingTotal) return;
      const el = e.currentTarget;
      if (el.scrollTop + el.clientHeight >= el.scrollHeight - 240) {
        setWindowState((prev) => ({
          trackId: currentId,
          shown: Math.min(MAX_SHOWN, (prev.trackId === currentId ? prev.shown : INITIAL_SHOWN) + STEP_SHOWN),
        }));
      }
    },
    [tab, shown, upcomingTotal, currentId],
  );
  const clearWithUndo = () => {
    const { queue, index, pending, source, autoFrom } = usePlayer.getState();
    const upcoming = queue.slice(index + 1);
    const currentId = queue[index]?.id;
    player.clearUpcoming();
    if (!upcoming.length && !pending.length) return;
    toast(t.clearQueue, {
      label: t.restore,
      onClick: () => {
        usePlayer.setState((s) => {
          const restored = restoreQueueTail(s.queue, s.index, currentId, upcoming);
          if (!restored) return s;
          return {
            queue: restored,
            pending: [...pending, ...s.pending],
            source,
            autoFrom,
          };
        });
      },
    });
  };
  // what plays now and what comes after it, as a playlist of your own
  const saveQueue = async () => {
    const { queue, index } = usePlayer.getState();
    const date = new Date().toLocaleDateString(dateLocale(), { day: "numeric", month: "short" });
    try {
      const p = await createPlaylist(t.queuePlaylistTitle(date), queue.slice(index).map((x) => x.id).slice(0, 500));
      toast(t.savedQueue(p.title));
    } catch {
      toast(t.playlistFailed);
    }
  };

  return (
    <>
      <div className="mx-1 mb-2.5 flex items-center gap-2">
        <b className="min-w-0 truncate text-[13px] font-semibold text-text">{t.queue}</b>
        <div className="s-seg ml-auto shrink-0" role="tablist">
          <button type="button" role="tab" aria-selected={tab === "next"} className={tab === "next" ? "on" : ""} onClick={() => setTab("next")}>
            {t.next}
          </button>
          <button type="button" role="tab" aria-selected={tab === "history"} className={tab === "history" ? "on" : ""} onClick={() => setTab("history")}>
            {t.history}
          </button>
        </div>
      </div>
      {tab === "next" && hasUpcoming && (
        <div className="mx-1 -mt-1 mb-2 flex items-center gap-2">
          <button type="button" onClick={() => void saveQueue()} title={t.saveQueueHint} className="s-btn !px-2.5">
            <Icon name="playlistAdd" size={14} />
            {t.saveQueue}
          </button>
          {/* quiet until it is pointed at; the Undo toast follows the click */}
          <button type="button" onClick={clearWithUndo} className="s-btn quiet-danger ml-auto !px-2.5">
            <Icon name="close" size={14} />
            {t.clearQueue}
          </button>
        </div>
      )}
      {tab === "next" && <DjStrip />}
      <div onScroll={onListScroll} className="min-h-0 flex-1 overflow-y-auto pr-1">{tab === "next" ? <QueueList showCurrent={showCurrent} shownLimit={shown} /> : <History />}</div>
      <button type="button" role="switch" aria-checked={autopilot} onClick={() => setPref("autopilot", !autopilot)} className="s-row mt-2 w-full text-left">
        <Icon name="radio" size={17} className="text-muted" />
        <span>
          <span className="t block">{t.autopilot}</span>
          <span className="s block">{djActive && autopilot ? t.djAutopilotHeld : t.autopilotHint}</span>
        </span>
        <span className={`s-sw ${autopilot ? "on" : ""}`} />
      </button>
    </>
  );
}

/** Studio: the queue on the right of the window, next to the page. Unmounted once closed so hidden queue changes cost zero renders. */
export default function StudioQueue() {
  const t = useT();
  const queuePhase = useUi((s) => s.queuePhase);
  const inRoom = useRoom((s) => !!s.room);
  const sideQueue = useUi((s) => s.sideQueue);
  const fullOpen = useUi((s) => s.fullOpen);
  const closeSideQueue = useUi((s) => s.closeSideQueue);
  if (queuePhase === "closed") return null;
  const inert = !sideQueue || fullOpen;
  const onAsideKey = (e: KeyboardEvent) => {
    if (e.key === "Escape") {
      e.stopPropagation();
      closeSideQueue();
    }
  };

  // in a listening room its panel takes the queue's place (the room's queue is in it)
  if (inRoom)
    return (
      <aside id="studio-queue" aria-label={t.listenTogether} inert={inert} onKeyDown={onAsideKey} className="s-queue s-glass">
        <RoomPanel />
      </aside>
    );

  return (
    <aside id="studio-queue" aria-label={t.queue} inert={inert} onKeyDown={onAsideKey} className="s-queue s-glass">
      <QueuePanel />
    </aside>
  );
}
