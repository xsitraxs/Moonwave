// Source-level regressions for the studio shell's layout (Wave 3): the things that are decided in markup and CSS
// rather than in a function — which element marks the playing row, what stays visible without a hover, where a
// mask or a scroll area applies. The behavioural parts (carousel fades, the queue's Undo) have their own tests.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const read = (path) => readFileSync(new URL(`../src/renderer/src/${path}`, import.meta.url), "utf8");

const trackRow = read("components/tracks/TrackRow.tsx");
const studioCss = read("styles/studio.css");
const shellCss = read("styles/studio-shell.css");
const homeCss = read("styles/home.css");
const studioHome = read("screens/StudioHome.tsx");
const homeStart = read("components/home/HomeStart.tsx");
const playerBar = read("components/studio/PlayerBar.tsx");
const sidebar = read("components/studio/Sidebar.tsx");
const titleBar = read("components/studio/TitleBar.tsx");
const queue = read("components/studio/Queue.tsx");
const icons = read("components/ui/studio-icons.ts");
const icon = read("components/ui/Icon.tsx");
const ru = read("i18n/ru.ts");
const en = read("i18n/en.ts");

/** The text of the first CSS rule whose selector is `selector`. */
const rule = (css, selector) => {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return css.match(new RegExp(`${escaped}\\s*\\{[\\s\\S]*?\\n\\}`))?.[0] ?? "";
};

test("TrackRow marks the playing row per design: studio has the accent bar and a live equalizer, the night design keeps its marker stroke and ✦", () => {
  assert.match(trackRow, /\{current && !studio && <MarkerStroke \/>\}/, "the marker stroke belongs to the night design only");
  const studioBranch = trackRow.indexOf("className={`s-eq group-hover:hidden");
  const nightBranch = trackRow.indexOf("text-base text-glow group-hover:hidden");
  assert.ok(studioBranch > 0, "studio shows an equalizer in the number column");
  assert.ok(nightBranch > studioBranch, "the night design's ✦ comes after the studio branch");
  assert.ok(trackRow.indexOf("✦", nightBranch) > nightBranch, "✦ is rendered in the night design's branch");
  assert.equal(trackRow.indexOf("✦", studioBranch), trackRow.indexOf("✦", nightBranch), "no ✦ between the studio branch and the night one");
  assert.match(trackRow, /className=\{`s-eq group-hover:hidden \$\{playing \? "" : "paused"\}`\}/, "the equalizer pauses with the track");
  // .s-eq sets its own display outside Tailwind's layers, so group-hover:hidden alone would not hide it
  assert.match(rule(studioCss, 'html[data-design="studio"] .track-row:hover .s-eq'), /display: none/, "the equalizer steps aside for the pause glyph on hover");
  assert.match(trackRow, /\$\{marked \? "s-current" : ""\}/);
  assert.match(trackRow, /\$\{marked \? "text-\[var\(--accent\)\]" : "text-text"\}/, "the playing title takes the accent");
  assert.match(rule(studioCss, 'html[data-design="studio"] .track-row.s-current'), /background: rgba\(255, 255, 255, 0\.06\)/);
  assert.match(rule(studioCss, 'html[data-design="studio"] .track-row.s-current::before'), /width: 3px;[\s\S]*?background: var\(--accent\)/);
  // the night design is not restyled by any of this
  for (const selector of studioCss.match(/^[^\n{}]*\.track-row[^\n{}]*\{/gm) ?? []) assert.match(selector, /html\[data-design="studio"\]/, `${selector.trim()} must be scoped to studio`);
});

test("TrackRow keeps a liked track's heart in view and reveals the other actions on hover or focus", () => {
  assert.match(trackRow, /const REVEAL = "opacity-0 group-focus-within:opacity-100 group-hover:opacity-100"/);
  assert.match(trackRow, /liked \? "text-glow opacity-100" : `\$\{REVEAL\} text-muted hover:text-text`/, "a liked heart is always visible");
  for (const action of ["t.playNext", "t.addToQueueEnd", "t.moreActions"]) {
    const at = trackRow.indexOf(`{...tip(${action})}`);
    assert.ok(at > 0, `${action} has a tooltip`);
    assert.match(trackRow.slice(at, trackRow.indexOf(">", at)), /\$\{ACTION\}\$\{TIP\} \$\{REVEAL\}/, `${action} only shows on hover or focus`);
  }
});

test("TrackRow rows are five cells, with nothing nested inside a cell", () => {
  assert.equal(trackRow.match(/role="gridcell"/g)?.length, 5, "one cell per column: number, cover, title, actions, duration");
  assert.doesNotMatch(trackRow, /<div className="flex min-w-0 items-center gap-2 text-\[13px\] text-muted" role="gridcell">/, "the artist line is part of the title cell");
  // the title cell is closed before the actions cell opens
  const title = trackRow.indexOf('className={`min-w-0 ${dim}`} role="gridcell"');
  const actions = trackRow.indexOf('className="track-row-actions flex items-center gap-0.5" role="gridcell"');
  assert.ok(title > 0 && actions > title);
  assert.match(trackRow.slice(title, actions), /\{badge && <AvailabilityBadge[^>]*\/>\}\s*<\/div>\s*<\/div>/, "the badge and the artist line close with the title cell");
});

test("TrackRow shows one explicit play/pause trigger per row", () => {
  assert.match(trackRow, /\)\s*:\s*studio \? \(\s*<span>\{index \+ 1\}<\/span>\s*\) : \(/, "an ordinary studio row shows its number, not a Play icon");
  assert.match(trackRow, /\{!marked && <Icon name=\{current && playing \? "pause" : "play"\} size=\{14\} \/>\}/, "the cover's icon is hidden on the studio playing row: the number column's glyph is the trigger there");
});

test("TrackRow tells 'play next' from 'add to the end of the queue', with one tooltip style", () => {
  assert.match(trackRow, /aria-label=\{t\.playNext\} \{\.\.\.tip\(t\.playNext\)\}/);
  assert.match(trackRow, /aria-label=\{t\.addToQueueEnd\} \{\.\.\.tip\(t\.addToQueueEnd\)\}/);
  assert.match(ru, /addToQueueEnd: "Добавить в конец очереди"/);
  assert.match(en, /addToQueueEnd: "Add to the end of the queue"/);
  // one tooltip style for the row's actions — studio's own label, and the night design's native titles left as they were
  assert.match(trackRow, /const ACTION = "track-row-action grid h-8 w-8/);
  assert.match(trackRow, /const TIP = studio \? " s-tip s-tip-row" : ""/);
  assert.match(trackRow, /const tip = \(text: string\) => \(studio \? \{ "data-tip": text \} : \{ title: text \}\)/);
  assert.match(shellCss, /\.s-tip\.s-tip-row\[data-tip\]:hover::after[\s\S]*?right: calc\(100% \+ 8px\)/, "the label sits inside the row, where the scroller cannot clip it");
});

test("Home carousels fade only the edges that still hide cards", () => {
  assert.match(studioHome, /import \{ carouselFades \} from "@\/lib\/carousel"/);
  assert.match(studioHome, /const \{ left, right \} = carouselFades\(el\)/);
  assert.match(studioHome, /data-fade-left=\{canPrev \? "" : undefined\} data-fade-right=\{canNext \? "" : undefined\}/);
  const base = rule(homeCss, ".home-carousel");
  assert.match(base, /mask-image: none/, "no mask at rest: a row scrolled to its end is not darkened");
  assert.doesNotMatch(base, /linear-gradient/);
  assert.match(rule(homeCss, ".home-carousel[data-fade-right]"), /linear-gradient\(90deg, #000 92%, transparent 100%\)/);
  assert.match(rule(homeCss, ".home-carousel[data-fade-left]"), /linear-gradient\(90deg, transparent 0, #000 8%\)/);
  assert.match(rule(homeCss, ".home-carousel[data-fade-left][data-fade-right]"), /linear-gradient\(90deg, transparent 0, #000 8%, #000 92%, transparent 100%\)/);
});

test("Home cards: one standard for the cover buttons, an icon for the menu, and the artist leads to their profile", () => {
  assert.doesNotMatch(studioHome, /⋯/, "no text glyph for the menu");
  assert.match(studioHome, /const COVER_BUTTON = "absolute grid h-8 w-8 place-items-center rounded-full border border-white\/15 bg-black\/75 transition-opacity/);
  assert.doesNotMatch(studioHome, /COVER_BUTTON[^\n]*backdrop-blur/);
  assert.match(studioHome, /transform: `scaleX\(\$\{pct \/ 100\}\)`/);
  assert.equal(studioHome.match(/\$\{COVER_BUTTON\}/g)?.length, 2, "the ♥ and the menu share the standard");
  assert.match(studioHome, /<Icon name="more" size=\{16\} \/>/);
  assert.match(studioHome, /onClick=\{\(\) => go\(\{ name: "profile", userId: track\.user\.id \}\)\}/);
});

test("Home hero: 'up next' is a button that opens the queue, and the studio strip is compact", () => {
  assert.match(homeStart, /const openQueue = useUi\(\(s\) => s\.openSideQueue\)/);
  assert.match(homeStart, /<button type="button" onClick=\{openQueue\} title=\{t\.queue\} className="home-hero-next">/);
  assert.match(homeStart, /<Icon name="forward" size=\{14\} className="home-hero-next-chevron" \/>/);
  assert.match(rule(homeCss, ".home-hero-next:hover"), /background: rgba\(255, 255, 255, 0\.06\)/);
  assert.match(rule(homeCss, 'html[data-design="studio"] .home-hero'), /padding: 10px 16px;/);
  assert.match(rule(homeCss, 'html[data-design="studio"] .home-start'), /margin-bottom: 24px;/);
  assert.match(rule(homeCss, 'html[data-design="studio"] .home-start-head'), /margin-bottom: 12px;/);
});

test("Studio player bar: the volume slider matches the full screen one and shows its value", () => {
  assert.doesNotMatch(rule(shellCss, ".s-vol::-webkit-slider-thumb"), /opacity: 0/, "the knob is visible at rest");
  assert.match(shellCss, /\.s-vol:hover::-webkit-slider-thumb,\s*\.s-vol:active::-webkit-slider-thumb,\s*\.s-vol:focus-visible::-webkit-slider-thumb \{[\s\S]*?background: var\(--accent\)/);
  assert.match(playerBar, /aria-valuetext=\{`\$\{Math\.round\(shown \* 100\)\}%`\}/);
  assert.match(playerBar, /<output[\s\S]*?group-hover\/volume:opacity-100 group-focus-within\/volume:opacity-100 group-active\/volume:opacity-100[\s\S]*?\{Math\.round\(shown \* 100\)\}%/);
});

test("Studio player bar: the queue and mini player icons, and the ALT badge for another upload", () => {
  assert.match(playerBar, /<Btn icon="queue" label=\{t\.queue\}/, "the queue opens with the list + play icon");
  assert.match(playerBar, /<Btn icon="pip" label=\{t\.miniPlayer\}/);
  assert.match(icons, /pip: \{ stroke: /, "the mini player has its own picture-in-picture icon");
  assert.match(icon, /\| "pip"/);
  assert.match(playerBar, /\{track && sound && sound\.id !== track\.id && <AltUpload \/>\}/);
  assert.match(playerBar, /player\s*\.tryAnotherVersion\(\)[\s\S]*?t\.nowFromUpload[\s\S]*?t\.noOtherUpload/);
  assert.match(playerBar, /aria-label=\{t\.tryAnother\}\s+data-tip=\{t\.tryAnother\}/);
  assert.match(playerBar, /\{t\.altUpload\}/);
});

test("Sidebar: the unread dot when collapsed, no × over a collapsed pin, the hint is a button, and the top scrolls as one", () => {
  assert.match(sidebar, /<span className="dot" aria-hidden="true" \/>/);
  assert.match(sidebar, /aria-label=\{badge \? named : undefined\} title=\{named\}/, "the count stays in the name when the number is hidden");
  assert.match(rule(shellCss, ".s-nav .dot"), /display: none/);
  assert.match(rule(shellCss, ".s-shell.s-collapsed .s-nav .dot"), /display: block/);
  // the × is a sibling of the pin (inside .group), and Tailwind's group-hover:grid shows it on hover: the rule that
  // hides it has to match the real markup and outrank that utility
  assert.match(sidebar, /<button type="button" onClick=\{\(\) => go\(\{ name: "playlist", id: p\.id \}\)\} title=\{p\.title\} className=\{`s-pin \$\{on \? "on" : ""\}`\}>[\s\S]*?<\/button>\s*\{?\/\*[\s\S]*?\*\/\}?\s*<button[\s\S]*?className="s-pin-x absolute[\s\S]*?group-hover:grid"/, "the × follows its pin inside .group");
  assert.match(rule(shellCss, ".s-shell.s-collapsed .group .s-pin-x"), /display: none/);
  assert.match(rule(shellCss, ".s-shell .group .s-pin-x"), /display: none/, "and on narrow windows, where the sidebar is collapsed too");
  assert.doesNotMatch(shellCss, /\.s-pin \.s-pin-x/, "the pin is not an ancestor of the ×");
  assert.match(sidebar, /<button type="button" onClick=\{\(\) => open\("playlists", \{ name: "playlists" \}\)\} title=\{t\.pinnedEmpty\} className="s-pin-hint">/);
  assert.match(sidebar, /<span className="hint-text truncate">\{t\.pinnedEmptyShort\}<\/span>/, "the hint is one line; the whole explanation is the tooltip");
  assert.doesNotMatch(sidebar, /role="note"/);
  assert.match(ru, /pinnedEmptyShort: "Закрепите плейлист"/);
  assert.match(en, /pinnedEmptyShort: "Pin a playlist"/);

  const scroll = rule(shellCss, ".s-side-scroll");
  assert.match(scroll, /min-height: 0/);
  assert.match(scroll, /flex: 1 1 0%/);
  assert.match(scroll, /overflow-y: auto/);
  const nav = sidebar.slice(sidebar.indexOf("<nav aria-label={t.appName}"), sidebar.lastIndexOf("</nav>"));
  const open = nav.indexOf('<div className="s-side-scroll">');
  const foot = nav.indexOf('<div className="s-side-foot mt-auto">');
  assert.ok(open >= 0 && foot > open, "the places are wrapped in one scroll area, above the footer");
  assert.ok(nav.slice(open, foot).includes("<Pinned />"), "the pinned playlists scroll with the places");
  assert.ok(!nav.slice(open, foot).includes("s-collapse"), "the footer stays outside the scroller");
  assert.doesNotMatch(sidebar, /className="min-h-0 overflow-y-auto" aria-label=\{t\.pinned\}/, "the pinned list no longer scrolls — and collapses — on its own");
});

test("Title bar: the brand follows the collapsed sidebar, help matches the bell, and the search panel offers the palette", () => {
  assert.match(rule(shellCss, ".s-shell.s-collapsed .s-brand"), /width: 56px/);
  assert.match(rule(shellCss, ".s-shell.s-collapsed .s-brand span"), /display: none/);
  assert.match(titleBar, /className="s-ib s-glass !h-\[30px\] !w-\[30px\]" onClick=\{\(\) => setHotkeysOpen\(true\)\}/);
  assert.match(titleBar, /data-search-suggestion\s+onClick=\{\(\) => \{\s*setFocused\(false\);\s*openPalette\(true\);\s*\}\}/);
  assert.match(titleBar, /<kbd className="s-kbd">Ctrl P<\/kbd>/);
});

test("Queue: the keys hint lives in the empty state only, and the two actions are one pair of buttons with Undo", () => {
  assert.equal(queue.match(/t\.queueKeysHint/g)?.length, 1, "the hint is rendered once: in the empty state");
  const empty = queue.slice(queue.indexOf("{t.queueEmpty}"), queue.indexOf("{t.queueEmptyHint}") + 400);
  assert.match(empty, /t\.queueKeysHint/);
  const start = queue.indexOf("onClick={() => void saveQueue()}");
  assert.ok(start > 0, "the save action is a button of its own");
  const actions = queue.slice(start, queue.indexOf("</div>", start));
  assert.match(actions, /className="s-btn !px-2\.5"[\s\S]*?<Icon name="playlistAdd"/);
  assert.match(actions, /className="s-btn quiet-danger ml-auto !px-2\.5"[\s\S]*?<Icon name="close"/);
  assert.match(rule(shellCss, ".s-btn.quiet-danger:hover:not(:disabled)"), /background: rgba\(217, 67, 75, 0\.12\)/);
  assert.match(queue, /toast\(t\.clearQueue, \{\s*label: t\.restore,/, "clearing still offers Undo");
  assert.match(queue, /restoreQueueTail\(s\.queue, s\.index, currentId, upcoming\)/);
});
