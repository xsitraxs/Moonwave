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

export const lyricsQueryInternals = { cleanPart, normalized, titleHasArtist };