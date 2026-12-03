import { artwork } from "@shared/types";
import { useMemo } from "react";
import type { QueueSource } from "@shared/types";
import { useUser, useUserTracks } from "@/api/queries";
import { DjStartArtistButton } from "@/components/dj/bits";
import ListFilter, { useListFilter } from "@/components/tracks/ListFilter";
import TrackList from "@/components/tracks/TrackList";
import { PaperButton } from "@/components/ui/Buttons";
import Tabs from "@/components/ui/Tabs";
import Icon from "@/components/ui/Icon";
import { Screen } from "@/components/ui/Screen";
import { EmptyState, ErrorState, TrackListSkeleton } from "@/components/ui/States";
import { useT } from "@/i18n";
import { compactNumber } from "@/lib/format";
import { saveProfile, unsaveProfile } from "@/lib/links";
import { call } from "@/lib/sky";
import { toggleFollow, useFollowed } from "@/state/follows";
import { useAuth } from "@/state/auth";
import { useDj } from "@/state/dj";
import { useNav } from "@/state/nav";
import { useSettings } from "@/state/settings";
import { useUi } from "@/state/ui";
import { useViewState } from "@/state/viewState";
import { LikesList } from "./Likes";
import { PlaylistsView } from "./Playlists";

type Tab = "tracks" | "likes" | "playlists";

/** The tracks a user uploaded, paged in while scrolling; the queue keeps loading them as it plays. */
function UserTracks({ userId, label }: { userId: number; label: string }) {
  const t = useT();
  const q = useUserTracks(userId);
  const tracks = useMemo(() => q.data?.pages.flatMap((p) => p.items) ?? [], [q.data]);
  const cursor = q.data?.pages[q.data.pages.length - 1]?.next ?? null;
  const source = useMemo<QueueSource>(() => ({ kind: "userTracks", userId, cursor }), [userId, cursor]);
  const f = useListFilter(`tracks:${userId}`, tracks, source, { hasMore: !!q.hasNextPage, loadingMore: q.isFetchingNextPage, loadMore: () => void q.fetchNextPage() });
  if (q.isPending) return <TrackListSkeleton />;
  if (q.isError && !tracks.length) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  if (!tracks.length) return <EmptyState caption={t.emptyTracks} />;
  return (
    <>
      <ListFilter f={f} />
      {f.tracks.length ? (
        <TrackList tracks={f.tracks} source={f.source} hasMore={!f.active && q.hasNextPage} loadingMore={q.isFetchingNextPage} onLoadMore={() => void q.fetchNextPage()} label={label} />
      ) : (
        <EmptyState caption={f.loadingAll ? t.loadingAll : t.nothingFound} />
      )}
      {q.isFetchNextPageError && <ErrorState compact error={q.error} onRetry={() => void q.fetchNextPage()} />}
    </>
  );
}

/** Any user's public tracks, likes and playlists — works without signing in. Can be kept in the sidebar. */
export default function Profile({ userId }: { userId: number }) {
  const t = useT();
  const saved = useSettings((s) => s.savedProfiles.some((p) => p.id === userId));
  const signedIn = useAuth((s) => s.status?.mode === "session");
  const followed = useFollowed(userId);
  const user = useUser(userId);
  const u = user.data;
  const toast = useUi((s) => s.showToast);
  // artists open on their own tracks; listeners (no uploads) on their likes
  const [tab, setTab] = useViewState<Tab>("tab", u && !u.trackCount ? "likes" : "tracks");

  return (
    <Screen label={u?.username ?? t.profiles} part={tab}>
      {user.isError && !u ? (
        <ErrorState error={user.error} onRetry={() => void user.refetch()} />
      ) : (
        // the actions wrap under the name on narrow windows (≤1000px) instead of squeezing it
        <header className="mb-5 flex items-center gap-5 max-[1000px]:flex-wrap">
          <div className="sketch sketch-round h-24 w-24 shrink-0 rounded-full bg-[var(--paper)]">
            {u?.avatarUrl && <img src={artwork(u.avatarUrl, "t300x300") ?? undefined} alt="" className="h-full w-full rounded-full object-cover" draggable={false} />}
          </div>
          <div className="min-w-0">
            <h1 className="display-heading min-h-[3rem] truncate text-5xl leading-tight text-text">{u?.username}</h1>
            {u && (
              <div className="flex flex-wrap gap-x-3 font-type text-sm text-muted">
                {u.city && <span>{u.city}</span>}
                {u.followers !== null && <span>{t.followers(compactNumber(u.followers))}</span>}
              </div>
            )}
          </div>
          <div className="ml-auto flex shrink-0 flex-wrap items-center justify-end gap-2">
            {u && signedIn && (
              <PaperButton onClick={() => void toggleFollow(u)} aria-pressed={followed}>
                <Icon name={followed ? "check" : "plus"} size={16} /> {followed ? t.unfollow : t.follow}
              </PaperButton>
            )}
            {u && (
              <PaperButton onClick={() => (saved ? unsaveProfile(userId) : saveProfile(u))} aria-pressed={saved}>
                <Icon name={saved ? "close" : "plus"} size={16} /> {saved ? t.removeProfile : t.addProfile}
              </PaperButton>
            )}
            {/* the session starts from the profile itself now, next to the other actions — not in a block of its own */}
            {u && (
              <DjStartArtistButton
                userId={userId}
                name={u.username}
                className="!h-9"
                onDone={(ok) => {
                  if (ok) {
                    useNav.getState().open("dj", { name: "dj" });
                    return;
                  }
                  // the start failed here (not stopped elsewhere): say so where the person is
                  const st = useDj.getState().status;
                  if (st === "error") toast(t.djError);
                  else if (st === "empty") toast(t.djArtistEmpty(u.username));
                }}
              />
            )}
            {u?.permalinkUrl && (
              <PaperButton aria-label={t.openOnSoundCloud} title={t.openOnSoundCloud} onClick={() => void call("shell:open", u.permalinkUrl)}>
                <Icon name="external" size={16} />
              </PaperButton>
            )}
          </div>
        </header>
      )}
      <Tabs
        options={[
          ["tracks", t.tracksTab],
          ["likes", t.likes],
          ["playlists", t.playlists],
        ]}
        value={tab}
        onChange={setTab}
        className="mb-4"
      />
      {!u && user.isPending ? (
        <TrackListSkeleton />
      ) : tab === "tracks" ? (
        <UserTracks key={`t${userId}`} userId={userId} label={`${u?.username ?? ""} — ${t.tracksTab}`} />
      ) : tab === "likes" ? (
        <LikesList key={`l${userId}`} userId={userId} label={`${u?.username ?? ""} — ${t.likes}`} />
      ) : (
        <PlaylistsView key={`p${userId}`} userId={userId} />
      )}
    </Screen>
  );
}