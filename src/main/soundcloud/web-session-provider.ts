import { MAX_SOURCE_IDS, type MusicProvider, type SearchKind } from "@shared/provider";
import type { Page, Playlist, PlaylistRelation, QueueSource, Resolved, StreamInfo, Track, TrackDetails, User } from "@shared/types";
import { apiChanged, ScError } from "./errors";
import type { ScHttp } from "./http";
import { collection, mapPlaylist, mapTrack, mapTrackDetails, mapUser, type RawCollection, type RawPlaylist, type RawTrack, type RawTranscoding, type RawUser } from "./mappers";
import { chromeUserAgent, scSession } from "./session";
import { prefs } from "../store";
import { rankTranscodings } from "./stream";
import { authorizationStale, failureIsShared } from "./stream-policy";
import { cachedAlternatives, rememberAlternatives } from "./alternatives";
import { byArtist, consensusMatches, extraWords, onGrid, rankBySound, rankCandidates, searchQueries, shortlist, waveSimilarity, type Candidate, type Heard, type MatchInput } from "./match";

const PAGE = 50;
const TRACK_META_LIMIT = 4000;
const LIST_TTL = 60_000;
const ITEM_TTL = 5 * 60_000;
const KNOWN_LIMIT = 20_000;
/** a playlist's ids and its full tracks can be hundreds of kilobytes: forget the least recently used ones */
const PLAYLIST_LIMIT = 20;
/** sndcdn waveform files never change: a few of them are kept, so a second search for another upload reads no JSON */
const WAVEFORM_LIMIT = 100;
/** the CDN is not behind ScHttp's 4 slots: a search compares at most this many waveforms at a time */
const WAVE_FETCHES = 6;
/** importing: another service's length differs from SoundCloud's by up to this many seconds (another master, silence) */
const IMPORT_TOLERANCE = 4;
/** …and an upload this far off may still be the song, to choose by hand */
const IMPORT_LOOSE = 20;

const hostOf = (url: string) => {
  try {
    return new URL(url).hostname;
  } catch {
    return "";
  }
};

type LibraryItem = { type?: string; playlist?: RawPlaylist; system_playlist?: RawPlaylist };
type LikeItem = { track?: RawTrack; playlist?: RawPlaylist };

/** Cursor for lists made of two api-v2 lists in a row (a user's own playlists, then the playlists they liked). */
interface TwoPhaseCursor {
  phase: "own" | "liked";
  href: string | null;
}

/**
 * MusicProvider over api-v2 — the internal API soundcloud.com itself uses — as the signed-in web session (token from
 * the login window), or without a session for public profiles. Unofficial: every request and every response shape
 * lives in this folder.
 */
export class WebSessionProvider implements MusicProvider {
  /** what's needed to ask for a stream later, by track id (raw tracks are big; only this is kept) */
  private streamMeta = new Map<number, { transcodings: RawTranscoding[]; auth: string }>();
  /** a playlist's track ids, and the tracks api-v2 already sent in full */
  private playlists = new Map<string, { playlist: Playlist; at: number; ids: number[]; full: Map<number, Track> }>();
  private meId: number | null = null;
  /** every track seen recently, so a shuffled queue fills itself without asking SoundCloud again */
  private known = new Map<number, Track>();
  /** waveform peaks by their (immutable) sndcdn URL: another search for another upload reads no JSON again */
  private waveforms = new Map<string, number[]>();

  constructor(
    private readonly http: ScHttp,
    private readonly signedIn: () => boolean,
  ) {}

  /** Session changed: forget everything that belonged to it. */
  reset() {
    this.meId = null;
    this.liked = null;
    this.followed = null;
    this.playlists.clear();
    this.http.clearCache();
  }

  // ---- tracks ---------------------------------------------------------------------------------------------------

  private track(raw: RawTrack | undefined): Track | null {
    const track = mapTrack(raw);
    if (track) {
      this.known.delete(track.id);
      this.known.set(track.id, track);
      if (this.known.size > KNOWN_LIMIT) this.known.delete(this.known.keys().next().value!);
    }
    if (track && raw?.media?.transcodings && raw.track_authorization) {
      // a true LRU like `known`: re-reading a track refreshes its place, the least recently used one goes
      this.streamMeta.delete(track.id);
      this.streamMeta.set(track.id, { transcodings: raw.media.transcodings, auth: raw.track_authorization });
      if (this.streamMeta.size > TRACK_META_LIMIT) this.streamMeta.delete(this.streamMeta.keys().next().value!);
    }
    return track;
  }

  private tracks(raws: (RawTrack | undefined)[]): Track[] {
    return raws.map((r) => this.track(r)).filter((t): t is Track => t !== null);
  }

  /**
   * Full tracks by id, in the given order (deleted or private ones are left out). api-v2 takes 50 ids at a time; the
   * batches of one call go out in parallel (ScHttp keeps it to 4 requests at a time), and an id listed twice is asked
   * for once.
   */
  private async tracksById(ids: number[]): Promise<Track[]> {
    const found = new Map<number, Track>();
    for (const id of ids) {
      const t = this.known.get(id);
      if (!t) continue;
      found.set(id, t);
      // it is in use again: the end of the LRU order, so a long queue's older tracks are not forgotten first
      this.known.delete(id);
      this.known.set(id, t);
    }
    const missing = [...new Set(ids.filter((id) => !found.has(id)))];
    const chunks: number[][] = [];
    for (let i = 0; i < missing.length; i += PAGE) chunks.push(missing.slice(i, i + PAGE));
    await Promise.all(
      chunks.map(async (chunk) => {
        const res = await this.http.json<RawTrack[]>("/tracks", { ids: chunk.join(",") }, { ttl: ITEM_TTL });
        if (!Array.isArray(res)) apiChanged("/tracks?ids is not a list");
        for (const t of this.tracks(res)) found.set(t.id, t);
      }),
    );
    return ids.map((id) => found.get(id)).filter((t): t is Track => !!t);
  }

  async getTracks(ids: number[]): Promise<Track[]> {
    return this.tracksById(ids.filter((id) => Number.isSafeInteger(id) && id > 0).slice(0, 200));
  }

  /** Every track id of a paged list, 200 per request (the tracks themselves are kept in `known`). */
  private async collectIds(path: string, pick: (item: LikeItem & RawTrack) => RawTrack | undefined): Promise<number[]> {
    const ids: number[] = [];
    let href: string | null = path;
    let first = true;
    while (href && ids.length < MAX_SOURCE_IDS) {
      const res: RawCollection<LikeItem & RawTrack> = await this.http.json<RawCollection<LikeItem & RawTrack>>(href, first ? { limit: 200, linked_partitioning: 1 } : {}, { ttl: LIST_TTL });
      first = false;
      for (const item of collection(res, "ids")) {
        const t = this.track(pick(item));
        if (t) ids.push(t.id);
      }
      href = res.next_href ?? null;
    }
    return ids;
  }

  /** Every account id of a paged api-v2 collection of users, 200 per request (the same cap as the track lists). */
  private async collectUserIds(path: string): Promise<number[]> {
    const ids: number[] = [];
    let href: string | null = path;
    let first = true;
    while (href && ids.length < MAX_SOURCE_IDS) {
      const res: RawCollection<RawUser> = await this.http.json<RawCollection<RawUser>>(href, first ? { limit: 200, linked_partitioning: 1 } : {}, { ttl: LIST_TTL });
      first = false;
      for (const u of collection(res, "followings")) if (typeof u?.id === "number") ids.push(u.id);
      href = res.next_href ?? null;
    }
    return ids;
  }

  async getSourceIds(source: QueueSource): Promise<number[]> {
    switch (source.kind) {
      case "playlist":
        return (await this.loadPlaylist(source.playlistId)).ids.slice(0, MAX_SOURCE_IDS);
      case "likes":
        return this.collectIds(`/users/${source.userId === "me" ? await this.myId() : source.userId}/track_likes`, (i) => i.track);
      case "userTracks":
        return this.collectIds(`/users/${source.userId}/tracks`, (i) => i);
      case "search": {
        const page = (await this.search(source.query, "tracks", null)) as Page<Track>;
        return page.items.map((t) => t.id);
      }
      default:
        return [];
    }
  }

  async getTrackDetails(trackId: number): Promise<TrackDetails> {
    const raw = await this.http.json<RawTrack>(`/tracks/${trackId}`, {}, { ttl: ITEM_TTL });
    const track = this.track(raw);
    if (!track) throw new ScError("not_found", "track not found");
    return mapTrackDetails(raw, track);
  }

  /**
   * Other uploads of the same recording that play in full (not DRM, not a preview), best first: searched by
   * "artist title" and by title, kept only if the length matches and no version words (slowed, remix…) were added.
   */
  async getAlternatives(trackId: number, deep = false): Promise<Track[]> {
    const tolerance = prefs().substituteTolerance;
    const remembered = deep ? null : cachedAlternatives(trackId, tolerance);
    if (remembered) return (await this.tracksById(remembered)).filter((t) => t.playability === "ok");
    const raw = await this.http.json<RawTrack>(`/tracks/${trackId}`, {}, { ttl: ITEM_TTL });
    if (!raw.title || !raw.user) return [];
    const original: MatchInput = {
      title: raw.title,
      artist: raw.publisher_metadata?.artist?.trim() || raw.user.username || "",
      uploader: raw.user.username ?? "",
      durationMs: raw.full_duration ?? raw.duration ?? 0,
    };
    // the original's loudness curve: with it the sound decides which upload is the same recording
    const originalWave = raw.waveform_url ? await this.getWaveform(raw.waveform_url).catch(() => null) : null;
    // …on its 100 ms grid once for the whole search, not once per candidate
    const originalGrid = originalWave ? onGrid(originalWave, original.durationMs) : null;
    const seen = new Map<number, Candidate>();
    const waves = new Map<number, string>();
    // uploads already compared by sound (a waveform is fetched once per upload)
    const compared = new Map<number, Heard | null>();
    const rank = async (): Promise<Candidate[]> => {
      const grid = originalGrid;
      if (!grid) return rankCandidates(original, [...seen.values()], tolerance);
      // the closest-worded uploads, compared by sound
      const fresh = shortlist(original, [...seen.values()], tolerance, deep ? 24 : 16).filter((c) => !compared.has(c.id));
      // a pool of WAVE_FETCHES workers: the CDN is fetched directly, so a burst of 24 would be one for each
      let next = 0;
      const worker = async () => {
        while (next < fresh.length) {
          const c = fresh[next++]!;
          const url = waves.get(c.id);
          const wave = url ? await this.getWaveform(url).catch(() => null) : null;
          compared.set(c.id, wave ? { c, wave, fit: waveSimilarity(grid, original.durationMs, wave, c.durationMs) } : null);
        }
      };
      await Promise.all(Array.from({ length: Math.min(WAVE_FETCHES, fresh.length) }, worker));
      const heard = [...compared.values()].filter((x): x is Heard => !!x);
      const bySound = rankBySound(original, heard, tolerance);
      // nothing like the original's curve: the same file uploaded by several people
      return bySound.length ? bySound : consensusMatches(original, heard, tolerance);
    };
    let ranked: Candidate[] = [];
    // fans' re-uploads often rank below the original, its remixes and covers: up to two pages of each query, until
    // three uploads are confirmed (a deep search, when the user wants another upload: five pages, no early stop)
    search: for (const q of searchQueries(original)) {
      let href: string | null = "/search/tracks";
      for (let page = 0; page < (deep ? 5 : 2) && href; page++) {
        const res: RawCollection<RawTrack> = await this.http.json<RawCollection<RawTrack>>(href, page ? {} : { q, limit: 50, linked_partitioning: 1 }, { ttl: LIST_TTL });
        for (const r of collection(res, "alternatives")) {
          const t = this.track(r);
          if (!t || t.id === trackId || t.playability !== "ok" || seen.has(t.id)) continue;
          seen.set(t.id, { id: t.id, title: t.title, artist: r.publisher_metadata?.artist ?? "", uploader: t.user.username, durationMs: t.durationMs, plays: r.playback_count ?? 0 });
          if (t.waveformUrl) waves.set(t.id, t.waveformUrl);
        }
        href = res.next_href ?? null;
        if (deep) continue;
        ranked = await rank();
        if (ranked.length >= 3) break search;
      }
    }
    if (deep || ranked.length < 3) ranked = await rank();
    const ids = ranked.slice(0, deep ? 10 : 5).map((c) => c.id);
    rememberAlternatives(trackId, tolerance, ids);
    return this.tracksById(ids);
  }

  /**
   * A track from another service's playlist (or a line of text) on SoundCloud. There is no waveform to compare with,
   * so the strict words-only rules decide what is found — the length within a few seconds when it is known; uploads
   * that only might be it (another length, a looser title) are offered to choose from. Up to three searches.
   */
  async findImported(original: MatchInput, knownLength: boolean): Promise<{ found: Track | null; options: Track[] }> {
    // no length to go by: any length passes, the words decide
    const strict = knownLength ? IMPORT_TOLERANCE : 24 * 3600;
    const loose = knownLength ? IMPORT_LOOSE : strict;
    const seen = new Map<number, Candidate>();
    const byId = new Map<number, Track>();
    let ranked: Candidate[] = [];
    for (const q of searchQueries(original).slice(0, 3)) {
      const res = await this.http.json<RawCollection<RawTrack>>("/search/tracks", { q, limit: 50 }, { ttl: LIST_TTL });
      for (const r of collection(res, "import")) {
        const t = this.track(r);
        if (!t || seen.has(t.id)) continue;
        const credited = r.publisher_metadata?.artist?.trim() ?? "";
        // labels upload under their own name: the credited artist counts as the uploader too
        seen.set(t.id, { id: t.id, title: t.title, artist: credited, uploader: credited ? `${t.user.username} ${credited}` : t.user.username, durationMs: t.durationMs, plays: r.playback_count ?? 0 });
        byId.set(t.id, t);
      }
      ranked = rankCandidates(original, [...seen.values()], strict).filter((c) => this.ownOrExact(original, c, byId.get(c.id)!));
      if (ranked.length) break;
    }
    // uploads that play in full first (a protected one still plays through another upload, when there is one)
    const playable = (c: Candidate) => (byId.get(c.id)!.playability === "ok" ? 1 : 0);
    const tracks = (cs: Candidate[]) => cs.map((c) => byId.get(c.id)!);
    if (ranked.length) {
      const [best, ...rest] = [...ranked].sort((a, b) => playable(b) - playable(a));
      return { found: byId.get(best!.id)!, options: tracks(rest.slice(0, 3)) };
    }
    return { found: null, options: tracks(shortlist(original, [...seen.values()], loose, 6).sort((a, b) => playable(b) - playable(a)).slice(0, 3)) };
  }

  /**
   * Without the sound to tell: the artist's own upload, or someone else's whose title has no word beyond the song's
   * name and its credits — "(Deepend Rework)", "for Orchestra", "x Surf Mesa", the uploader's own name are other
   * versions. Remixers credit the original artist, so here only the real uploader's name counts as "by the artist".
   * Track numbers ("02 Hotel California") don't count.
   */
  private ownOrExact(original: MatchInput, c: Candidate, t: Track): boolean {
    const real = { ...c, uploader: t.user.username };
    if (byArtist(original, real)) return true;
    return extraWords(original, { ...c, uploader: c.artist }).filter((w) => !/^\d{1,2}$/.test(w)).length === 0;
  }

  async getRelated(trackId: number): Promise<Track[]> {
    const res = await this.http.json<RawCollection<RawTrack>>(`/tracks/${trackId}/related`, { limit: 20 }, { ttl: LIST_TTL });
    return this.tracks(collection(res, "related"));
  }

  // ---- me ---------------------------------------------------------------------------------------------------------

  async getMe(): Promise<User | null> {
    if (!this.signedIn()) return null;
    const me = mapUser(await this.http.json<RawUser>("/me", {}, { auth: "required", ttl: LIST_TTL }));
    this.meId = me.id;
    return me;
  }

  private async myId(): Promise<number> {
    if (this.meId === null) {
      const me = await this.getMe();
      if (!me) throw new ScError("unauthorized", "not signed in");
    }
    return this.meId!;
  }

  async getFeed(cursor?: string | null): Promise<Page<Track>> {
    const res = await this.http.json<RawCollection<{ type?: string; track?: RawTrack }>>(cursor ?? "/stream", cursor ? {} : { limit: PAGE, linked_partitioning: 1 }, { auth: "required", ttl: LIST_TTL });
    // tracks and track reposts; a track reposted by several people shows once per page
    const seen = new Set<number>();
    const raws = collection(res, "stream")
      .filter((i) => (i.type === "track" || i.type === "track-repost") && i.track && !seen.has(i.track.id) && seen.add(i.track.id))
      .map((i) => i.track);
    return { items: this.tracks(raws), next: res.next_href ?? null };
  }

  async getLikes(cursor?: string | null): Promise<Page<Track>> {
    return this.getUserLikes(await this.myId(), cursor);
  }

  async getPlaylists(cursor?: string | null): Promise<Page<Playlist>> {
    const id = await this.myId();
    if (cursor?.startsWith("{")) return this.getUserPlaylists(id, cursor);
    try {
      const res = await this.http.json<RawCollection<LibraryItem>>(cursor ?? "/me/library/all", cursor ? {} : { limit: PAGE, linked_partitioning: 1 }, { auth: "required", ttl: LIST_TTL });
      const items = collection(res, "library").flatMap((item) => {
        const raw = item.playlist ?? item.system_playlist;
        if (!raw) return [];
        const relation: PlaylistRelation = item.type?.includes("like") ? "liked" : "own";
        return [mapPlaylist(raw, relation)];
      });
      return { items, next: res.next_href ?? null };
    } catch (err) {
      // the library endpoint is the least stable one: fall back to "own playlists, then liked ones" on the first page
      if (!cursor && err instanceof ScError && (err.code === "api_changed" || err.code === "not_found")) return this.getUserPlaylists(id, null);
      throw err;
    }
  }

  // ---- playlists --------------------------------------------------------------------------------------------------

  private async loadPlaylist(id: string): Promise<{ playlist: Playlist; at: number; ids: number[]; full: Map<number, Track> }> {
    const system = id.startsWith("soundcloud:system-playlists:");
    if (!system && !/^\d+$/.test(id)) throw new ScError("not_found", `bad playlist id ${id}`);
    const raw = await this.http.json<RawPlaylist>(system ? `/system-playlists/${encodeURIComponent(id)}` : `/playlists/${id}`, system ? {} : { representation: "full" }, { ttl: LIST_TTL });
    const playlist = mapPlaylist(raw, null);
    const rawTracks = raw.tracks ?? [];
    const ids = rawTracks.map((t) => t.id).filter((n): n is number => typeof n === "number");
    const full = new Map(this.tracks(rawTracks).map((t) => [t.id, t]));
    const entry = { playlist, at: Date.now(), ids, full };
    this.putPlaylist(id, entry);
    return entry;
  }

  /** `playlists` has no TTL of its own, so it is capped like `known`: insert at the end, evict the oldest. */
  private putPlaylist(id: string, entry: { playlist: Playlist; at: number; ids: number[]; full: Map<number, Track> }) {
    if (this.playlists.size >= PLAYLIST_LIMIT) this.playlists.delete(this.playlists.keys().next().value!);
    this.playlists.set(id, entry);
  }

  /** A cached playlist is used again: move it to the end of the LRU order. */
  private touchPlaylist(id: string) {
    const entry = this.playlists.get(id);
    if (entry) {
      this.playlists.delete(id);
      this.playlists.set(id, entry);
    }
  }

  async getPlaylist(id: string): Promise<Playlist> {
    return (await this.loadPlaylist(id)).playlist;
  }

  /** A page of a playlist's tracks: api-v2 sends only the first few in full, the rest are fetched by id per page. */
  async getPlaylistTracks(id: string, cursor?: string | null): Promise<Page<Track>> {
    const offset = cursor ? Number(cursor) : 0;
    if (!Number.isInteger(offset) || offset < 0) throw new ScError("unknown", "bad cursor");
    const cached = this.playlists.get(id);
    let entry: { playlist: Playlist; at: number; ids: number[]; full: Map<number, Track> } | null = null;
    if (cached && !(offset === 0 && Date.now() - cached.at > LIST_TTL)) {
      entry = cached;
      this.touchPlaylist(id);
    }
    if (!entry) entry = await this.loadPlaylist(id);
    const ids = entry.ids.slice(offset, offset + PAGE);
    const missing = ids.filter((t) => !entry.full.has(t));
    for (const t of await this.tracksById(missing)) entry.full.set(t.id, t);
    const items = ids.map((t) => entry.full.get(t)).filter((t): t is Track => !!t);
    return { items, next: offset + PAGE < entry.ids.length ? String(offset + PAGE) : null };
  }

  // ---- users ------------------------------------------------------------------------------------------------------

  async getUser(id: number): Promise<User> {
    return mapUser(await this.http.json<RawUser>(`/users/${id}`, {}, { ttl: ITEM_TTL }));
  }

  async getUserLikes(userId: number, cursor?: string | null): Promise<Page<Track>> {
    const res = await this.http.json<RawCollection<LikeItem>>(cursor ?? `/users/${userId}/track_likes`, cursor ? {} : { limit: PAGE, linked_partitioning: 1 }, { ttl: LIST_TTL });
    return { items: this.tracks(collection(res, "track likes").map((i) => i.track)), next: res.next_href ?? null };
  }

  async getUserTracks(userId: number, cursor?: string | null): Promise<Page<Track>> {
    const res = await this.http.json<RawCollection<RawTrack>>(cursor ?? `/users/${userId}/tracks`, cursor ? {} : { limit: PAGE, linked_partitioning: 1 }, { ttl: LIST_TTL });
    return { items: this.tracks(collection(res, "user tracks")), next: res.next_href ?? null };
  }

  async getFollowings(userId: number | "me", cursor?: string | null): Promise<Page<User>> {
    const id = userId === "me" ? await this.myId() : userId;
    const res = await this.http.json<RawCollection<RawUser>>(cursor ?? `/users/${id}/followings`, cursor ? {} : { limit: PAGE, linked_partitioning: 1 }, { ttl: LIST_TTL });
    return { items: collection(res, "followings").map(mapUser), next: res.next_href ?? null };
  }

  /** A user's own playlists and albums, then the ones they liked. Pages without any playlist are skipped. */
  async getUserPlaylists(userId: number, cursor?: string | null): Promise<Page<Playlist>> {
    let state: TwoPhaseCursor = { phase: "own", href: null };
    if (cursor) {
      try {
        const parsed = JSON.parse(cursor) as Partial<TwoPhaseCursor>;
        if ((parsed.phase !== "own" && parsed.phase !== "liked") || !(parsed.href === null || typeof parsed.href === "string")) throw new Error("invalid cursor shape");
        state = { phase: parsed.phase, href: parsed.href };
      } catch {
        throw new ScError("not_found", "invalid playlist cursor");
      }
    }
    for (let hops = 0; hops < 6; hops++) {
      if (state.phase === "own") {
        const res = await this.http.json<RawCollection<RawPlaylist>>(state.href ?? `/users/${userId}/playlists`, state.href ? {} : { limit: PAGE, linked_partitioning: 1 }, { ttl: LIST_TTL });
        const items = collection(res, "user playlists").map((p) => mapPlaylist(p, "own"));
        state = res.next_href ? { phase: "own", href: res.next_href } : { phase: "liked", href: null };
        if (items.length) return { items, next: JSON.stringify(state) };
      } else {
        const res = await this.http.json<RawCollection<LikeItem>>(state.href ?? `/users/${userId}/likes`, state.href ? {} : { limit: PAGE, linked_partitioning: 1 }, { ttl: LIST_TTL });
        const items = collection(res, "user likes").flatMap((i) => (i.playlist ? [mapPlaylist(i.playlist, "liked")] : []));
        const next = res.next_href ? JSON.stringify({ phase: "liked", href: res.next_href } satisfies TwoPhaseCursor) : null;
        if (items.length || !next) return { items, next };
        state = JSON.parse(next) as TwoPhaseCursor;
      }
    }
    return { items: [], next: JSON.stringify(state) };
  }

  async resolve(url: string): Promise<Resolved> {
    let parsed: URL;
    try {
      parsed = new URL(url.trim());
    } catch {
      throw new ScError("not_found", "not a link");
    }
    if (!/(^|\.)soundcloud\.com$/.test(parsed.hostname)) throw new ScError("not_found", "not a SoundCloud link");
    parsed.search = "";
    parsed.hash = "";
    const raw = await this.http.json<{ kind?: string } & RawUser & RawTrack & RawPlaylist>("/resolve", { url: parsed.href.replace(/\/$/, "") }, { ttl: ITEM_TTL });
    if (raw.kind === "user") return { kind: "user", user: mapUser(raw) };
    if (raw.kind === "track") {
      const track = this.track(raw);
      if (track) return { kind: "track", track };
    }
    if (raw.kind === "playlist" || raw.kind === "system-playlist") return { kind: "playlist", playlist: mapPlaylist(raw, null) };
    throw new ScError("not_found", `unsupported link (${raw.kind ?? "unknown"})`);
  }

  // ---- search -----------------------------------------------------------------------------------------------------

  async search(query: string, kind: SearchKind, cursor?: string | null): Promise<Page<Track> | Page<Playlist> | Page<User>> {
    const path = { tracks: "/search/tracks", playlists: "/search/playlists", users: "/search/users" }[kind];
    const res = await this.http.json<RawCollection<RawTrack & RawPlaylist & RawUser>>(cursor ?? path, cursor ? {} : { q: query, limit: 30, linked_partitioning: 1 }, { ttl: LIST_TTL });
    const list = collection(res, "search");
    const next = res.next_href ?? null;
    if (kind === "tracks") return { items: this.tracks(list), next };
    if (kind === "playlists") return { items: list.map((p) => mapPlaylist(p, null)), next };
    return { items: list.map((u) => mapUser(u)), next };
  }

  async searchSuggestions(query: string): Promise<string[]> {
    const res = await this.http.json<RawCollection<{ output?: string; query?: string }>>("/search/queries", { q: query, limit: 8 }, { ttl: LIST_TTL });
    return collection(res, "suggestions").map((s) => s.output ?? s.query ?? "").filter(Boolean);
  }

  // ---- playback ---------------------------------------------------------------------------------------------------

  private async freshMeta(trackId: number) {
    this.streamMeta.delete(trackId);
    const [raw] = await this.http.json<RawTrack[]>("/tracks", { ids: String(trackId) });
    const track = this.track(raw);
    const meta = this.streamMeta.get(trackId);
    if (!track || !meta) throw new ScError("unavailable", "track has no streams");
    return meta;
  }

  /** A signed, short-lived stream URL. Asked for right before playing; on a refusal the track is re-read once. */
  async getStreamUrl(trackId: number): Promise<StreamInfo> {
    let refreshed = !this.streamMeta.has(trackId);
    let meta = this.streamMeta.get(trackId) ?? (await this.freshMeta(trackId));
    for (;;) {
      const options = rankTranscodings(meta.transcodings, prefs().streamQuality);
      if (!options.length) throw new ScError("unavailable", "no stream this player can decode (DRM)");
      let lastError: unknown;
      let retryWithFreshMeta = false;
      for (const t of options) {
        try {
          const res = await this.http.json<{ url?: string }>(t.url, { track_authorization: meta.auth });
          if (typeof res?.url !== "string") apiChanged("stream without url");
          // a 30 s preview is served from its own host even when the track's list entry promised the full stream
          const preview = /preview/i.test(hostOf(res.url));
          return { url: res.url, protocol: t.format?.protocol === "hls" ? "hls" : "progressive", mime: t.format?.mime_type ?? "", snipped: !!t.snipped || preview };
        } catch (err) {
          // The connection, the rate limit or the bot protection: the next transcoding meets the same wall
          if (err instanceof ScError && failureIsShared(err.code)) throw err;
          lastError = err;
          // Expired track authorization is shared by all transcodings: refresh metadata once, then restart ranking.
          if (!refreshed && err instanceof ScError && authorizationStale(err.code)) {
            refreshed = true;
            retryWithFreshMeta = true;
            break;
          }
          // A transcoding endpoint can fail independently; try the next compatible format before giving up.
        }
      }
      if (retryWithFreshMeta) {
        meta = await this.freshMeta(trackId);
        continue;
      }
      throw lastError ?? new ScError("unavailable", "no working stream transcoding");
    }
  }

  /** Waveform peaks scaled to 0..1. Newer tracks have JSON; old ones point at a PNG with a JSON twin. */
  async getWaveform(url: string): Promise<number[]> {
    const hit = this.waveforms.get(url);
    if (hit) {
      // in use again: the end of the LRU order
      this.waveforms.delete(url);
      this.waveforms.set(url, hit);
      return hit;
    }
    const parsed = new URL(url);
    if (parsed.protocol !== "https:" || !parsed.hostname.endsWith(".sndcdn.com")) throw new ScError("not_found", "not a waveform URL");
    const candidates = parsed.pathname.endsWith(".png") ? [url.replace(/\.png(\?.*)?$/, ".json"), url] : [url];
    for (const candidate of candidates) {
      if (!candidate.endsWith(".json")) continue;
      try {
        const res = await scSession().fetch(candidate, { headers: { "User-Agent": chromeUserAgent() }, signal: AbortSignal.timeout(10_000) });
        if (!res.ok) continue;
        const data = (await res.json()) as { height?: number; samples?: number[] };
        if (!Array.isArray(data.samples) || !data.samples.length) continue;
        // a loop, not Math.max(...samples): ~1800 arguments is a call stack spent on nothing
        let peak = 0;
        for (const s of data.samples) if (s > peak) peak = s;
        const max = data.height || peak || 1;
        const scaled = data.samples.map((s) => Math.max(0, Math.min(1, s / max)));
        if (this.waveforms.size >= WAVEFORM_LIMIT) this.waveforms.delete(this.waveforms.keys().next().value!);
        this.waveforms.set(url, scaled);
        return scaled;
      } catch {
        /* try the next candidate */
      }
    }
    throw new ScError("unavailable", "no waveform");
  }

  // ---- library changes --------------------------------------------------------------------------------------------

  /** what the user liked, read once per session and kept up to date by like / unlike */
  private liked: Set<number> | null = null;

  async getLikedIds(refresh = false): Promise<number[]> {
    if (refresh) {
      this.liked = null;
      this.http.clearCache();
    }
    this.liked ??= new Set(await this.getSourceIds({ kind: "likes", userId: "me", cursor: null }));
    return [...this.liked];
  }

  async like(trackId: number): Promise<void> {
    await this.http.json(`/users/${await this.myId()}/track_likes/${trackId}`, {}, { method: "PUT", auth: "required" });
    this.liked?.add(trackId);
    // the likes list was cached for a minute: show the new like right away (track metadata stays cached)
    this.http.clearListCache();
  }

  async unlike(trackId: number): Promise<void> {
    await this.http.json(`/users/${await this.myId()}/track_likes/${trackId}`, {}, { method: "DELETE", auth: "required" });
    this.liked?.delete(trackId);
    this.http.clearListCache();
  }

  /** what the user follows, read once per session and kept up to date by follow / unfollow */
  private followed: Set<number> | null = null;

  async getFollowedIds(refresh?: boolean): Promise<number[]> {
    // a change written on the site (the check window) bypasses every cache of this class, or the page would be
    // told the old list back
    if (refresh) {
      this.followed = null;
      this.http.clearCache();
    }
    this.followed ??= new Set(await this.collectUserIds(`/users/${await this.myId()}/followings`));
    return [...this.followed];
  }

  async follow(userId: number): Promise<void> {
    // The create verb for following is POST, not PUT. SoundCloud's web client endpoint table sends myFollowingsCreate as POST to /me/followings/:id and myFollowingsDelete as DELETE — a live DELETE works while a live PUT answers 404 with an empty body, i.e. the PUT route simply doesn't exist. Likes differ: the like endpoint uses PUT. A POST gets stopped by bot protection instead (403 + DataDome = the "verify" code), which is what the check dialog is for.
    await this.http.json(`/me/followings/${userId}`, {}, { method: "POST", auth: "required" });
    this.followed?.add(userId);
    // the followings list was cached for a minute: show the new follow right away (track metadata stays cached)
    this.http.clearListCache();
  }

  async unfollow(userId: number): Promise<void> {
    await this.http.json(`/me/followings/${userId}`, {}, { method: "DELETE", auth: "required" });
    this.followed?.delete(userId);
    this.http.clearListCache();
  }
}
