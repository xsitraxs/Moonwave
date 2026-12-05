import type { MusicProvider } from "@shared/provider";
import type { Page, Playlist, QueueSource, Track } from "@shared/types";

/**
 * "Liked tracks" with this computer's likes in front of SoundCloud's (the setting is read by local-likes.ts, which
 * hands in `on()`). Kept apart from the file on disk so the pages can be tested on their own (npm test): nothing here
 * imports electron or touches a store — the state comes from a small `backing` seam.
 *
 * The pages: SoundCloud's own list is filtered of the ones liked here (they come first) and the ones un-♥-ed here.
 * This computer's likes are paged 50 at a time, each page one batch of track metadata (`/tracks?ids=`), and SoundCloud
 * is asked for its own likes only once this computer's run out — a full page hands that off to the next scroll, a
 * short one brings SoundCloud's first page along, so nobody waits for it here.
 */
export interface LocalLikes {
  /** newest last */
  liked: { id: number; at: number }[];
  /** SoundCloud likes un-♥-ed in the app */
  hidden: number[];
  /** albums and playlists ♥-ed here (as they were then, for the lists), newest last */
  playlists?: { playlist: Playlist; at: number }[];
  /** albums and playlists the account liked on SoundCloud, un-♥-ed in the app */
  hiddenPlaylists?: string[];
}

/** How many of this computer's likes one page of "Liked tracks" holds (SoundCloud's own pages hold 50). */
export const LOCAL_PAGE = 50;
/** A page of this computer's likes: "local:<how many were already shown>" (short enough for a page's cursor check). */
export const LOCAL_CURSOR = "local:";
/** …and its end: the next page is SoundCloud's first one. */
export const SC_START_CURSOR = "local:sc";

/**
 * Which part of "Liked tracks" a cursor asks for, without any provider: `{ local, offset }` for a page of this
 * computer's likes, `sc` for SoundCloud's first page (where the list starts over), `scHref` for one of SoundCloud's
 * own pages, and `bad` for a cursor this build never wrote (an empty page, never a wrong one).
 */
export function cursorPlan(cursor: string | null | undefined): { kind: "local"; offset: number } | { kind: "sc" } | { kind: "scHref" } | { kind: "bad" } {
  if (!cursor) return { kind: "local", offset: 0 };
  if (cursor === SC_START_CURSOR) return { kind: "sc" };
  if (!cursor.startsWith(LOCAL_CURSOR)) return { kind: "scHref" };
  const offset = Number(cursor.slice(LOCAL_CURSOR.length));
  // Number("") is 0, so "local:" alone is the first page too
  if (!Number.isInteger(offset) || offset < 0) return { kind: "bad" };
  return { kind: "local", offset };
}

/** Only what this file needs of the store on disk (local-likes.ts' JsonFile). */
export type LikesBacking = () => { get: () => LocalLikes; patch: (patch: Partial<LocalLikes>) => void };

export function localLikesProvider(p: MusicProvider, on: () => boolean, backing: LikesBacking, notify: () => void = () => undefined): MusicProvider {
  const likes = () => backing().get();
  const scIds = async () => {
    try {
      return await p.getLikedIds();
    } catch {
      // signed out (or SoundCloud didn't answer): this computer's likes only
      return [];
    }
  };
  const localIds = (): number[] => [...likes().liked].reverse().map((l) => l.id);
  /** Everything "Liked tracks" leaves out: un-♥-ed SoundCloud likes, and the ones ♥-ed here (they come first). */
  const skipIds = () => new Set([...likes().hidden, ...likes().liked.map((l) => l.id)]);
  const visible = (ids: number[]) => {
    const skip = skipIds();
    return ids.filter((id) => !skip.has(id));
  };
  /** A page of SoundCloud's likes without the ones this computer's list already shows (or hides) — one Set per page. */
  const keep = (page: Page<Track>): Page<Track> => {
    const skip = skipIds();
    return { items: page.items.filter((t) => !skip.has(t.id)), next: page.next };
  };
  /** SoundCloud's first page of likes; signed out (or no answer) is an empty page, never an error. */
  const firstScPage = () => p.getLikes(null).then(keep, () => ({ items: [] as Track[], next: null }));
  const empty: Page<Track> = { items: [], next: null };
  const own: Partial<MusicProvider> = {
    async getLikes(cursor?: string | null): Promise<Page<Track>> {
      if (!on()) return p.getLikes(cursor);
      // Not the first page: one of this computer's, SoundCloud's first one, or one of SoundCloud's own.
      if (cursor) {
        const plan = cursorPlan(cursor);
        if (plan.kind === "sc") return firstScPage();
        if (plan.kind === "scHref") return keep(await p.getLikes(cursor));
        if (plan.kind === "bad") return empty;
        const offset = plan.offset;
        const ids = localIds();
        if (offset < ids.length) {
          // a page of this computer's likes (newest first): the batch of tracks is all it takes
          const mine = await p.getTracks(ids.slice(offset, offset + LOCAL_PAGE));
          // more of them: the next page is here, without asking SoundCloud for anything
          if (offset + LOCAL_PAGE < ids.length) return { items: mine, next: `${LOCAL_CURSOR}${offset + LOCAL_PAGE}` };
          // this page reached the end of them: a full one hands the next page to SoundCloud's first (it comes with that
          // scroll, not this one); a short one leaves room for that page right here, as it always was
          if (mine.length >= LOCAL_PAGE) return { items: mine, next: SC_START_CURSOR };
          const sc = await firstScPage();
          return { items: [...mine, ...sc.items], next: sc.next };
        }
        // the likes were removed while the list scrolled: SoundCloud's first page, as at the start
        return firstScPage();
      }
      // the first page: this computer's likes (newest first), then SoundCloud's first page once they run out
      const ids = localIds();
      const mine = ids.length ? await p.getTracks(ids.slice(0, LOCAL_PAGE)) : [];
      if (ids.length > LOCAL_PAGE) return { items: mine, next: `${LOCAL_CURSOR}${LOCAL_PAGE}` };
      if (mine.length >= LOCAL_PAGE) return { items: mine, next: SC_START_CURSOR };
      const sc = await firstScPage();
      return { items: [...mine, ...sc.items], next: sc.next };
    },
    async getLikedIds(refresh?: boolean): Promise<number[]> {
      if (!on()) return p.getLikedIds(refresh);
      if (refresh) await p.getLikedIds(true).catch(() => []);
      return [...localIds(), ...visible(await scIds())];
    },
    async getSourceIds(source: QueueSource): Promise<number[]> {
      if (!on() || source.kind !== "likes" || source.userId !== "me") return p.getSourceIds(source);
      const sc = await p.getSourceIds(source).catch(() => [] as number[]);
      return [...localIds(), ...visible(sc)];
    },
    async like(id: number) {
      if (!on()) return p.like(id);
      const s = likes();
      // one write, not two: the like goes in (unless it is there) and the id stops being hidden
      const liked = s.liked.some((l) => l.id === id) ? s.liked : [...s.liked, { id, at: Date.now() }];
      backing().patch({ liked, hidden: s.hidden.filter((x) => x !== id) });
      notify();
    },
    async unlike(id: number) {
      if (!on()) return p.unlike(id);
      const wasHere = likes().liked.some((l) => l.id === id);
      // a SoundCloud like: hidden here (SoundCloud keeps it — no request goes there)
      const hide = !wasHere || (await scIds()).includes(id);
      // read again after the request: a like added meanwhile must not be written away
      const fresh = likes();
      backing().patch({ liked: fresh.liked.filter((l) => l.id !== id), ...(hide ? { hidden: [...new Set([...fresh.hidden, id])] } : {}) });
      notify();
    },
  };
  return new Proxy(p, {
    get(target, key, receiver) {
      if (typeof key === "string" && key in own) return own[key as keyof MusicProvider];
      const v: unknown = Reflect.get(target, key, receiver);
      return typeof v === "function" ? (v as (...a: unknown[]) => unknown).bind(target) : v;
    },
  });
}
