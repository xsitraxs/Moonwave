import { useEffect, useMemo, useRef, useState } from "react";
import { type QueueSource } from "@shared/types";
import { usePlaylist, usePlaylistTracks } from "@/api/queries";
import { DjStartPlaylistButton } from "@/components/dj/bits";
import PlaylistEditor from "@/components/playlists/PlaylistEditor";
import ListFilter, { useListFilter } from "@/components/tracks/ListFilter";
import TrackList from "@/components/tracks/TrackList";
import { MarkerButton, PaperButton } from "@/components/ui/Buttons";
import Icon, { type IconName } from "@/components/ui/Icon";
import { Screen } from "@/components/ui/Screen";
import { EmptyState, ErrorState, TrackListSkeleton } from "@/components/ui/States";
import { BigCover } from "@/components/ui/BigCover";
import { useT } from "@/i18n";
import { ask } from "@/state/dialog";
import { useDj } from "@/state/dj";
import { duration } from "@/lib/format";
import { call } from "@/lib/sky";
import { togglePin } from "@/lib/links";
import { canEdit, copyPlaylist, deletePlaylist, isLocal, usePlaylistLike } from "@/lib/playlists";
import { useUi } from "@/state/ui";
import { useNav } from "@/state/nav";
import { useSettings } from "@/state/settings";
import { player } from "@/state/player";
import { room, useRoom } from "@/state/room";
import { useSocial } from "@/state/social";

type MoreItem = { icon: IconName; label: string; danger?: boolean; disabled?: boolean; run: () => void };

/**
 * The playlist header's "⋯": the secondary commands in one float card, so the action row stays a single line even
 * when the page has an edit, a copy, a send and a delete to offer. Escape closes it and hands the focus back to the
 * trigger; the arrows walk the items; a click outside closes it (the same contract as the player's popovers).
 */
function MoreMenu({ items, label }: { items: MoreItem[]; label: string }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => !box.current?.contains(e.target as Node) && setOpen(false);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpen(false);
        trigger.current?.focus();
      } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        const buttons = [...(menu.current?.querySelectorAll<HTMLButtonElement>("button:not(:disabled)") ?? [])];
        if (!buttons.length) return;
        const at = buttons.indexOf(document.activeElement as HTMLButtonElement);
        const next = e.key === "ArrowDown" ? (at + 1) % buttons.length : at <= 0 ? buttons.length - 1 : at - 1;
        buttons[next]?.focus();
      }
    };
    window.addEventListener("pointerdown", onDown, true);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("pointerdown", onDown, true);
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);
  return (
    <div ref={box} className="relative">
      <button
        ref={trigger}
        type="button"
        className="s-btn !w-8 !px-0"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={label}
        title={label}
        onClick={() => setOpen((o) => !o)}
      >
        <Icon name="more" size={16} />
      </button>
      {open && (
        <div ref={menu} role="menu" aria-label={label} className="s-pop s-glass !absolute right-0 top-full mt-1.5 w-60">
          {items.map((item) => (
            <button
              key={item.label}
              type="button"
              role="menuitem"
              disabled={item.disabled}
              className={`s-opt ${item.danger ? "danger" : ""}`}
              onClick={() => {
                setOpen(false);
                item.run();
              }}
            >
              <Icon name={item.icon} size={16} />
              <span className="min-w-0 flex-1 truncate">{item.label}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

export default function Playlist({ id }: { id: string }) {
  const t = useT();
  const go = useNav((s) => s.go);
  const meta = usePlaylist(id);
  const q = usePlaylistTracks(id);
  const tracks = useMemo(() => q.data?.pages.flatMap((p) => p.items) ?? [], [q.data]);
  const cursor = q.data?.pages[q.data.pages.length - 1]?.next ?? null;
  const source = useMemo<QueueSource>(() => ({ kind: "playlist", playlistId: id, cursor }), [id, cursor]);
  const f = useListFilter(`playlist:${id}`, tracks, source, { hasMore: !!q.hasNextPage, loadingMore: q.isFetchingNextPage, loadMore: () => void q.fetchNextPage() });
  const p = meta.data;
  const pinned = useSettings((s) => s.pinnedPlaylists.some((x) => x.id === id));
  const studio = useSettings((s) => s.prefs.look.design === "studio");
  const firstPlayable = Math.max(0, f.tracks.findIndex((x) => x.playability === "ok" || x.playability === "preview"));
  const toast = useUi((s) => s.showToast);
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const local = isLocal(id);
  const own = canEdit(p);
  const like = usePlaylistLike(local ? undefined : p);
  const toggleLike = async () => {
    try {
      const now = await like.toggle();
      toast(now ? (p?.isAlbum ? t.albumLiked : t.playlistLiked) : t.playlistUnliked);
    } catch {
      toast(t.playlistFailed);
    }
  };
  const joined = useSocial((s) => !!s.status?.profile);
  // in a listening room, not hosting it: the whole list can be suggested to the host
  const member = useRoom((s) => !!s.room && s.room.host !== s.me);
  const openSendPlaylist = useSocial((s) => s.openSendPlaylist);

  const copy = async () => {
    if (!p) return;
    setBusy(true);
    try {
      const { made, existed } = await copyPlaylist(p);
      const first = made[0];
      if (!first) throw new Error("nothing copied");
      toast(existed ? t.copiedBefore : made.length > 1 ? t.copiedParts(made.length) : t.copiedPlaylist(first.title));
      go({ name: "playlist", id: first.id });
    } catch {
      toast(t.playlistFailed);
    } finally {
      setBusy(false);
    }
  };
  const remove = async () => {
    if (!p || !(await ask(t.deletePlaylistConfirm(p.title), t.delete, true))) return;
    setBusy(true);
    try {
      await deletePlaylist(id);
      toast(t.playlistDeleted);
      go({ name: "playlists" });
    } catch {
      toast(t.playlistFailed);
      setBusy(false);
    }
  };

  // the DJ session starts from here on both designs; only where it sits differs (studio: in the action row)
  const djDone = (ok: boolean) => {
    if (ok) {
      useNav.getState().open("dj", { name: "dj" });
      return;
    }
    // the start failed here (not stopped elsewhere): say so where the person is
    const st = useDj.getState().status;
    if (st === "error") toast(t.djError);
    else if (st === "empty" && p) toast(t.djPlaylistEmpty(p.title));
  };

  // the studio header groups the commands that do not fit the one-line hierarchy: edit, copy, room, send, the site,
  // and the delete — last, in the danger style
  const moreItems: MoreItem[] = [
    ...(own && !editing ? [{ icon: "brush" as IconName, label: t.editPlaylist, disabled: busy, run: () => setEditing(true) }] : []),
    ...(p && !own ? [{ icon: "copy" as IconName, label: t.copyToMine, disabled: busy || !p.trackCount, run: () => void copy() }] : []),
    ...(member && !editing ? [{ icon: "users" as IconName, label: t.roomSuggestList, disabled: !f.tracks.length, run: () => void room.suggestList(f.tracks, f.source).catch(() => toast(t.roomFailed)) }] : []),
    ...(p && local && joined && !editing ? [{ icon: "send" as IconName, label: t.sendToFriends, disabled: !p.trackCount, run: () => openSendPlaylist(p) }] : []),
    ...(p?.permalinkUrl ? [{ icon: "external" as IconName, label: t.openOnSoundCloud, run: () => void call("shell:open", p.permalinkUrl) }] : []),
    ...(own && !editing ? [{ icon: "close" as IconName, label: t.deletePlaylist, danger: true, disabled: busy, run: () => void remove() }] : []),
  ];

  return (
    <Screen label={p?.title ?? t.playlist}>
      {meta.isError && !p ? (
        <ErrorState error={meta.error} onRetry={() => void meta.refetch()} />
      ) : (
        <header className="mb-6 flex items-end gap-6">
          <BigCover url={p?.artworkUrl ?? null} size="h-44 w-44" />
          <div className="min-w-0 pb-1">
            <div className="font-type text-xs uppercase tracking-[0.2em] text-muted">
              {p?.isAlbum ? t.album : t.playlist}
              {p?.isAlbum && p.releaseDate && <span> · {new Date(p.releaseDate).getFullYear()}</span>}
              {p?.genre && <span> · {p.genre}</span>}
            </div>
            <h1 className="display-heading my-1 line-clamp-2 min-h-[2.5rem] text-4xl leading-tight text-text">{p?.title}</h1>
            {p && (
              <div className="flex flex-wrap items-center gap-x-2 font-type text-sm text-muted">
                {local ? (
                  <span>{t.onThisComputer}</span>
                ) : (
                  <button type="button" className="hover:text-text hover:underline" onClick={() => go({ name: "profile", userId: p.user.id })}>
                    {p.user.username}
                  </button>
                )}
                <span>·</span>
                <span>{t.tracks(p.trackCount)}</span>
                {p.durationMs > 0 && (
                  <>
                    <span>·</span>
                    <span>{duration(p.durationMs)}</span>
                  </>
                )}
              </div>
            )}
            {studio ? (
              /* one compact hierarchy: the primary play, then the secondary commands, then the rest behind "⋯" */
              <div className="mt-4 flex flex-wrap items-center gap-2">
                <button type="button" className="s-btn pri" disabled={!f.tracks.length} onClick={() => player.playFrom(f.tracks, firstPlayable, f.source)}>
                  <Icon name="play" size={15} /> {t.playAll}
                </button>
                <button type="button" className="s-btn" disabled={!f.tracks.length} onClick={() => player.shuffleFrom(f.tracks, f.source)}>
                  <Icon name="shuffle" size={15} /> {t.shuffleAll}
                </button>
                {p && !local && (
                  <button type="button" className={`s-btn ${like.liked ? "on" : ""}`} aria-pressed={like.liked} title={like.liked ? t.unlike : t.like} onClick={() => void toggleLike()}>
                    <Icon name="heart" size={15} filled={like.liked} /> {like.liked ? t.liked : t.like}
                  </button>
                )}
                {p && (
                  <button type="button" className={`s-btn ${pinned ? "on" : ""}`} aria-pressed={pinned} onClick={() => togglePin(p)}>
                    {pinned ? t.unpin : t.pin}
                  </button>
                )}
                {p && <DjStartPlaylistButton id={id} title={p.title} trackCount={p.trackCount} onDone={djDone} />}
                {moreItems.length > 0 && <MoreMenu items={moreItems} label={t.moreActions} />}
              </div>
            ) : (
              <div className="mt-4 flex flex-wrap gap-3">
                <MarkerButton disabled={!f.tracks.length} onClick={() => player.playFrom(f.tracks, firstPlayable, f.source)}>
                  <Icon name="play" size={18} /> {t.playAll}
                </MarkerButton>
                <PaperButton disabled={!f.tracks.length} onClick={() => player.shuffleFrom(f.tracks, f.source)}>
                  <Icon name="shuffle" size={18} /> {t.shuffleAll}
                </PaperButton>
                {p && !local && (
                  <PaperButton aria-pressed={like.liked} title={like.liked ? t.unlike : t.like} onClick={() => void toggleLike()}>
                    <Icon name="heart" size={16} filled={like.liked} /> {like.liked ? t.liked : t.like}
                  </PaperButton>
                )}
                {p && (
                  <PaperButton aria-pressed={pinned} onClick={() => togglePin(p)}>
                    {pinned ? t.unpin : t.pin}
                  </PaperButton>
                )}
                {own && !editing && (
                  <PaperButton disabled={busy} onClick={() => setEditing(true)}>
                    <Icon name="brush" size={16} /> {t.editPlaylist}
                  </PaperButton>
                )}
                {p && !own && (
                  <PaperButton disabled={busy || !p.trackCount} onClick={() => void copy()}>
                    <Icon name="copy" size={16} /> {t.copyToMine}
                  </PaperButton>
                )}
                {member && !editing && (
                  <PaperButton disabled={!f.tracks.length} onClick={() => void room.suggestList(f.tracks, f.source).catch(() => toast(t.roomFailed))}>
                    <Icon name="users" size={16} /> {t.roomSuggestList}
                  </PaperButton>
                )}
                {p && local && joined && !editing && (
                  <PaperButton disabled={!p.trackCount} onClick={() => openSendPlaylist(p)}>
                    <Icon name="send" size={16} /> {t.sendToFriends}
                  </PaperButton>
                )}
                {own && !editing && (
                  <PaperButton disabled={busy} aria-label={t.deletePlaylist} title={t.deletePlaylist} onClick={() => void remove()}>
                    <Icon name="close" size={16} />
                  </PaperButton>
                )}
                {p?.permalinkUrl && (
                  <PaperButton aria-label={t.openOnSoundCloud} title={t.openOnSoundCloud} onClick={() => void call("shell:open", p.permalinkUrl)}>
                    <Icon name="external" size={18} />
                  </PaperButton>
                )}
              </div>
            )}
          </div>
        </header>
      )}
      {p && !studio && (
        <div className="mb-4">
          <DjStartPlaylistButton id={id} title={p.title} trackCount={p.trackCount} onDone={djDone} />
        </div>
      )}
      {editing && p ? (
        <PlaylistEditor playlist={p} onDone={() => setEditing(false)} />
      ) : q.isPending ? (
        <TrackListSkeleton />
      ) : q.isError && !tracks.length ? (
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      ) : !tracks.length ? (
        <EmptyState caption={t.playlistEmptyTitle} hint={own ? t.playlistEmptyHint : undefined} icon={own ? "playlistAdd" : "disc"} />
      ) : (
        <>
      <ListFilter f={f} playlist />
      {f.tracks.length ? (
        <TrackList tracks={f.tracks} source={f.source} hasMore={!f.active && q.hasNextPage} loadingMore={q.isFetchingNextPage} onLoadMore={() => void q.fetchNextPage()} label={p?.title ?? t.playlist} />
      ) : (
        <EmptyState caption={f.loadingAll ? t.loadingAll : t.nothingFound} />
      )}
        </>
      )}
    </Screen>
  );
}