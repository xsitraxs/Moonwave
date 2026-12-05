import { useMemo } from "react";
import type { Track } from "@shared/types";
import { useSettings } from "@/state/settings";

type BlockedArtists = ReturnType<typeof useSettings.getState>["prefs"]["blockedArtists"];
type HiddenKeywords = ReturnType<typeof useSettings.getState>["prefs"]["hiddenKeywords"];

interface CompiledHidden {
  blockedRef: BlockedArtists;
  keywordsRef: HiddenKeywords;
  empty: boolean;
  blockedSet: Set<number>;
  lowerKeywords: string[];
}

let cached: CompiledHidden | null = null;
const trackText = new WeakMap<Track, string>();

function getCompiled(blocked: BlockedArtists, keywords: HiddenKeywords): CompiledHidden {
  if (cached && cached.blockedRef === blocked && cached.keywordsRef === keywords) return cached;
  const blockedSet = new Set(blocked.map((a) => a.id));
  const lowerKeywords = keywords.map((k) => k.trim().toLowerCase()).filter(Boolean);
  cached = {
    blockedRef: blocked,
    keywordsRef: keywords,
    empty: blockedSet.size === 0 && lowerKeywords.length === 0,
    blockedSet,
    lowerKeywords,
  };
  return cached;
}

function haystack(track: Track): string {
  let text = trackText.get(track);
  if (text === undefined) {
    text = `${track.title} ${track.artist} ${track.user.username}`.toLowerCase();
    trackText.set(track, text);
  }
  return text;
}

function matchesHidden(track: Track, rules: CompiledHidden): boolean {
  if (rules.empty) return false;
  if (rules.blockedSet.has(track.user.id)) return true;
  if (!rules.lowerKeywords.length) return false;
  const text = haystack(track);
  for (let i = 0; i < rules.lowerKeywords.length; i++) {
    if (text.includes(rules.lowerKeywords[i]!)) return true;
  }
  return false;
}

/** Blocked artists and hidden keywords (Settings): such tracks are left out of lists and skipped in the queue. */
export function isHidden(track: Track): boolean {
  const { blockedArtists, hiddenKeywords } = useSettings.getState().prefs;
  return matchesHidden(track, getCompiled(blockedArtists, hiddenKeywords));
}

/** Same, as a hook-friendly filter for lists (re-renders when the settings change). */
export function useVisibleTracks(tracks: Track[]): Track[] {
  const blocked = useSettings((s) => s.prefs.blockedArtists);
  const keywords = useSettings((s) => s.prefs.hiddenKeywords);
  return useMemo(() => {
    const rules = getCompiled(blocked, keywords);
    return rules.empty ? tracks : tracks.filter((t) => !matchesHidden(t, rules));
  }, [tracks, blocked, keywords]);
}
