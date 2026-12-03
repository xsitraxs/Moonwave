/**
 * The studio design's icons: unified geometric outlines (1.5 on a 24 grid), round ends, never mixing filled and
 * outline styles. Active states are communicated strictly by colour, never by filling an icon.
 */
const circle = (cx: number, cy: number, r: number) => `M${cx - r} ${cy}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0Z`;
const rect = (x: number, y: number, w: number, h: number, r: number) =>
  `M${x + r} ${y}h${w - 2 * r}a${r} ${r} 0 0 1 ${r} ${r}v${h - 2 * r}a${r} ${r} 0 0 1 ${-r} ${r}h${-(w - 2 * r)}a${r} ${r} 0 0 1 ${-r} ${-r}v${-(h - 2 * r)}a${r} ${r} 0 0 1 ${r} ${-r}Z`;

const HEART = "M12 19.5s-7-4.3-8.6-8.8C2.3 7.4 4.5 4.6 7.5 4.6c1.9 0 3.4 1 4.5 2.6 1.1-1.6 2.6-2.6 4.5-2.6 3 0 5.2 2.8 4.1 6.1-1.6 4.5-8.6 8.8-8.6 8.8z";

export const STUDIO_ICONS: Record<string, { fill?: string; stroke?: string }> = {
  play: { stroke: "M8 5.5v13l10.5-6.5z" },
  pause: { stroke: "M9 5.5v13M15 5.5v13" },
  next: { stroke: "M6 6v12l8.5-6zM17.5 6v12" },
  prev: { stroke: "M18 6v12l-8.5-6zM6.5 6v12" },
  shuffle: { stroke: "M16 4h4v4M5 19 20 4M20 16v4h-4M15 15l5 5M5 5l4.5 4.5" },
  repeat: { stroke: "M16.5 3 20 6.5 16.5 10M4 11v-.5A4 4 0 0 1 8 6.5h12M7.5 21 4 17.5 7.5 14M20 13v.5a4 4 0 0 1-4 4H4" },
  repeatOne: { stroke: "M16.5 3 20 6.5 16.5 10M4 11v-.5A4 4 0 0 1 8 6.5h12M7.5 21 4 17.5 7.5 14M20 13v.5a4 4 0 0 1-4 4H4M11 10.5l1.2-.8v4.6" },
  volume: { stroke: "M4 9.5v5h3.5L12 18V6L7.5 9.5zM15.5 9a4.2 4.2 0 0 1 0 6M18 6.5a8 8 0 0 1 0 11" },
  mute: { stroke: "M4 9.5v5h3.5L12 18V6L7.5 9.5zM16 9.5l5 5M21 9.5l-5 5" },
  queue: { stroke: "M4 6h16M4 11h16M4 16h9M16.5 14.5v5l4-2.5z" },
  heart: { stroke: HEART },
  plus: { stroke: "M12 5v14M5 12h14" },
  playNext: { stroke: "M4 6.5h12M4 12h8M4 17.5h8M18 13v7M14.5 16.5h7" },
  // a collection tile with a plus: "Add to playlist" by the player's ♥. Deliberately not another list of rows —
  // playNext/queue already mean "the queue" and the two must not read as the same action. The tile is roomy and
  // the plus long enough that the two strokes stay apart down to 16 px (checked on a 16–24 px render).
  playlistAdd: { stroke: `${rect(3.5, 4.5, 17, 15, 2)}M12 8.5v7M8.5 12h7` },
  chevronDown: { stroke: "m6 9.5 6 6 6-6" },
  close: { stroke: "M6 6l12 12M18 6 6 18" },
  minimize: { stroke: "M5 12h14" },
  maximize: { stroke: rect(5, 5, 14, 14, 1.5) },
  restore: { stroke: `${rect(5, 8, 11, 11, 1.2)}M8 8V6.5A1.5 1.5 0 0 1 9.5 5h8A1.5 1.5 0 0 1 19 6.5v8a1.5 1.5 0 0 1-1.5 1.5H16` },
  back: { stroke: "m14.5 6-6 6 6 6" },
  forward: { stroke: "m9.5 6 6 6-6 6" },
  search: { stroke: `${circle(11, 11, 6.5)}M15.6 15.6l4.4 4.4` },
  history: { stroke: `M4.5 12a7.5 7.5 0 1 0 2.2-5.3M4.5 4.5v3h3M12 8v4.5l3 2` },
  playlists: { stroke: `M4 6.5h11M4 12h11M4 17.5h7${circle(17.5, 17, 2.5)}M20 17V7.5l1.5.8` },
  list: { stroke: "M4 6.5h16M4 12h16M4 17.5h10" },
  user: { stroke: `${circle(12, 8.5, 3.5)}M5 19.5a7 7 0 0 1 14 0` },
  crown: { stroke: "M4 17.5 3 7.5l5 4 4-6.5 4 6.5 5-4-1 10ZM4.5 20.5h15" },
  users: { stroke: `${circle(9, 8.5, 3.2)}M3 19.5a6 6 0 0 1 12 0M16 5.5a3.2 3.2 0 0 1 0 6.2M21 19.5a6 6 0 0 0-3.5-5.4` },
  external: { stroke: "M14 5h5v5M19 5l-8 8M17 13.5V18a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V8a1 1 0 0 1 1-1h4.5" },
  settings: {
    stroke: `${circle(12, 12, 3)}M12 3v2.5M12 18.5V21M4.6 6.6l1.8 1.8M17.6 15.6l1.8 1.8M3 12h2.5M18.5 12H21M4.6 17.4l1.8-1.8M17.6 8.4l1.8-1.8`,
  },
  link: { stroke: "M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1" },
  block: { stroke: `${circle(12, 12, 8)}M6.4 6.4l11.2 11.2` },
  moon: { stroke: "M19 14.5A7.5 7.5 0 0 1 9.5 5a7.5 7.5 0 1 0 9.5 9.5z" },
  lyrics: { stroke: "M4 6.5h10M4 11h16M4 15.5h7M14.5 20v-6.5l4.5-1.5V18M14.5 20a1.8 1.8 0 1 1-3.6 0 1.8 1.8 0 0 1 3.6 0zM19 18a1.8 1.8 0 1 1-3.6 0 1.8 1.8 0 0 1 3.6 0z" },
  feed: { stroke: `M5 11a8 8 0 0 1 8 8M5 5a14 14 0 0 1 14 14${circle(6, 18, 1)}` },
  home: { stroke: "M4 10.5 12 4l8 6.5V20h-5.5v-5.5h-5V20H4z" },
  inbox: { stroke: "M4 13.5 6.5 5h11l2.5 8.5V19H4zM4 13.5h4.5l1.5 2.5h4l1.5-2.5H20" },
  send: { stroke: "M20.5 3.5 10 14M20.5 3.5 14 20.5l-4-6.5-6.5-4z" },
  brush: { stroke: "M14.5 4.5 19.5 9.5 11 18l-5-5zM6 13c-2 0-3 1.5-3 3.5S2 20 2 20s3 .5 5-1 2-3.5 2-3.5" },
  copy: { stroke: `${rect(8, 8, 11, 11, 1.5)}M5 15.5V6.5A1.5 1.5 0 0 1 6.5 5h9` },
  check: { stroke: "m5 12.5 4.5 4.5L19 7.5" },
  expand: { stroke: "M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" },
  collapse: { stroke: "M4 14h6v6M20 10h-6V4" },
  // picture-in-picture: a small window in the corner of a frame — the mini player. (collapse reads as "shrink",
  // which is not what the button does: the window changes, the player stays.)
  pip: { stroke: `${rect(3.5, 5, 17, 14, 1.5)}${rect(11.5, 11.5, 6.5, 5, 0.8)}` },
  grip: { stroke: `${circle(9, 6.5, 0.9)}${circle(15, 6.5, 0.9)}${circle(9, 12, 0.9)}${circle(15, 12, 0.9)}${circle(9, 17.5, 0.9)}${circle(15, 17.5, 0.9)}` },
  bell: { stroke: "M6 16.5V11a6 6 0 0 1 12 0v5.5l1.5 1.5h-15zM10 20.5a2 2 0 0 0 4 0" },
  disc: { stroke: `${circle(12, 12, 8)}${circle(12, 12, 2.2)}` },
  radio: { stroke: `${rect(4, 9, 16, 11, 1.5)}M8 9l9-5${circle(9, 14.5, 2)}` },
  device: { stroke: `${rect(3, 5, 13, 9.5, 1.2)}M7 18.5h5M9.5 14.5v4${rect(18, 8.5, 3.2, 10.5, 0.8)}` },
  wave: { stroke: "M4 12h1.5M8 8.5v7M12 5.5v13M16 9v6M19.5 11v2" },
  image: { stroke: `${rect(3.5, 5, 17, 14, 1.5)}${circle(9, 10, 1.8)}M20.5 16l-5-5-8.5 8` },
  sparkle: { stroke: "M12 4v4M12 16v4M4 12h4M16 12h4" },
  more: { stroke: `${circle(5.5, 12, 1)}${circle(12, 12, 1)}${circle(18.5, 12, 1)}` },
  // headphones: the DJ's own mark (disc is taken by the vinyl, sparkle by the popular/spectrum bits)
  dj: { stroke: `M5 16v-4a7 7 0 0 1 14 0v4${rect(3.5, 15, 3, 5.5, 1)}${rect(17.5, 15, 3, 5.5, 1)}` },
};
