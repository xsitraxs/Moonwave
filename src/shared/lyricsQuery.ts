/**
 * A search box for lyrics should start from the song, not from SoundCloud's decorations.
 *
 * Artists often upload "кишлак ☆ — кишлак-мой милый эмо бой v2": the artist is repeated, the title carries a version
 * and the name is full of ornaments. This turns the track's two fields into one calm query, dropping the noise while
 * keeping the words a lyrics database is likely to know.
 */

/** Emoji, dingbats (☆ ★ ✦) and variation selectors. */
const DECORATION = /[\u2600-\u27bf]|[\u2b00-\u2bff]|[\u{1f000}-\u{1faff}]|[\u{1fc00}-\u{1fffd}]|\ufe0e|\ufe0f|\u200d/gu;

/** Trailing notes about the upload rather than the song: "(slowed + reverb)", "prod. by …", "feat. …". */
const VERSION = /\b(?:v|ver\.?|version)\s*\d+\b/gi;
const STYLE = /\b(?:slowed(?:\s*\+\s*reverb)?|reverb|sped\s*up|nightcore|remix(?:ed)?|mashup|bass\s*boosted|8d(?:\s*audio)?|loop(?:ed)?)\b/gi;
const CREDIT = /(?:^|\s)(?:prod\.?|produced\s+by|feat\.?|ft\.?|featuring)\s+.*$/i;
const BRACKETS = /\([^)]*\)|\[[^\]]*\]|\{[^}]*\}/g;

function cleanPart(value: string): string {
  return value
    .replace(BRACKETS, " ")
    .replace(DECORATION, " ")
    .replace(CREDIT, " ")
    .replace(VERSION, " ")
    .replace(STYLE, " ")
    // hyphens, dashes and underscores are separators, not part of a search term
    .replace(/[\p{Pd}_]+/gu, " ")
    // anything left that is not a letter, a number or an apostrophe is decoration too
    .replace(/[^\p{L}\p{N}'’\s]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

const normalized = (value: string) =>
  value
    .toLocaleLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

/** True when `artist` already occurs in `title` as a whole phrase, so prepending it would repeat it. */
function titleHasArtist(artist: string, title: string): boolean {
  const a = normalized(artist);
  const t = normalized(title);
  if (!a || !t) return false;
  return t === a || t.startsWith(`${a} `) || t.endsWith(` ${a}`) || t.includes(` ${a} `);
}

/** "кишлак ☆" + "кишлак-мой милый эмо бой v2" → "кишлак мой милый эмо бой". */
export function cleanLyricsQuery(artist: string, title: string): string {
  const who = cleanPart(artist);
  const what = cleanPart(title);
  if (!who) return what;
  if (!what) return who;
  return titleHasArtist(who, what) ? what : `${who} ${what}`;
}

/**
 * The quick chip candidates for the manual search, best first: the cleaned artist+title, then the cleaned title on
 * its own (databases often index the song without the upload's artist), then the title exactly as it is on
 * SoundCloud (the cleaning can over-trim an unusual name). Empty and repeated variants are dropped, so the list
 * holds only queries that differ from each other — at most three.
 */
export function queryCandidates(artist: string, title: string): string[] {
  const out: string[] = [];
  const push = (value: string) => {
    const v = value.replace(/\s+/g, " ").trim();
    if (!v) return;
    if (out.some((x) => x.toLowerCase() === v.toLowerCase())) return;
    out.push(v);
  };
  push(cleanLyricsQuery(artist, title));
  push(cleanPart(title));
  push(title);
  return out.slice(0, 3);
}

/**
 * The chips shown under the manual search's input: the candidates that are not what the user already typed (an
 * identical chip would only repeat the search), best first.
 */
export function searchChips(current: string, artist: string, title: string): string[] {
  const now = current.replace(/\s+/g, " ").trim().toLowerCase();
  return queryCandidates(artist, title).filter((q) => q.toLowerCase() !== now);
}

export const lyricsQueryInternals = { cleanPart, normalized, titleHasArtist };