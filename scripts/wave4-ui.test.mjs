// Source-level regressions for the Wave 4 UI upgrade: the shared empty/error states, the cover styling, the
// Playlist/Track/Profile action hierarchy, the studio skeleton shimmer, the mini player's new seek bar and
// controls, and the Settings cosmetics. These are layout/markup decisions, not behaviour — the behavioural parts
// (the like store, the queue, the DJ start) have their own tests.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const read = (path) => readFileSync(new URL(`../src/renderer/src/${path}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");

const states = read("components/ui/States.tsx");
const studioCss = read("styles/studio.css");
const shellCss = read("styles/studio-shell.css");
const playlist = read("screens/Playlist.tsx");
const track = read("screens/Track.tsx");
const profile = read("screens/Profile.tsx");
const search = read("screens/Search.tsx");
const playlistCard = read("components/playlists/PlaylistCard.tsx");
const bigCover = read("components/ui/BigCover.tsx");
const miniPlayer = read("components/studio/MiniPlayer.tsx");
const commandPalette = read("components/studio/CommandPalette.tsx");
const settings = read("screens/Settings.tsx");
const controls = read("components/settings/Controls.tsx");
const editor = read("components/playlists/PlaylistEditor.tsx");
const ru = read("i18n/ru.ts");
const en = read("i18n/en.ts");

/** The body (between the braces) of the first CSS rule whose selector is `selector`. */
const rule = (css, selector) => {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return css.match(new RegExp(`${escaped}\\s*\\{[\\s\\S]*?\\n\\}`))?.[0] ?? "";
};

test("EmptyState keeps the hand-drawn star for the night design only, and the studio design gets a calm glass circle", () => {
  assert.match(states, /const studio = useSettings\(\(s\) => s\.prefs\.look\.design === "studio"\)/, "EmptyState branches on the design setting");
  assert.ok(states.includes("-rotate-6"), "the hand-drawn star tilt is still there…");
  assert.match(states, /icon = "disc"/, "the studio empty state's default icon is the disc");
  assert.match(states, /icon\?: IconName/, "the icon can be overridden per screen");
  assert.match(states, /<Icon name=\{icon\} size=\{24\} \/>/, "the studio circle renders the chosen icon");
  assert.match(states, /hint\?: string/, "a second, quieter line is available");
  assert.match(states, /text-balance/, "titles and captions balance their lines");
  // og-only marker: the star branch is what a non-studio render shows, and the studio branch comes after it
  const star = states.indexOf("-rotate-6");
  const studioCircle = states.indexOf("h-14 w-14");
  assert.ok(star > 0 && studioCircle > star, "both branches exist, one after the other");
  assert.match(states, /fill="none"/, "the star stays a line drawing");
  assert.match(states, /className="-rotate-6 text-glow"/, "the star keeps its marker glow");
});

test("ErrorState replaces the raw ✖ with a tidy round badge and a styled retry in studio; og keeps its look", () => {
  assert.ok(!states.includes("✖"), "no raw ✖ anywhere in States");
  assert.match(states, /<Icon name="block"/, "the studio badge shows the tidy error icon");
  assert.match(states, /s-btn pri/, "the studio retry is the primary pill button");
  assert.match(states, /PaperButton/, "the night design keeps its PaperButton retry");
  const errBody = states.slice(states.indexOf("export function ErrorState"));
  assert.match(errBody, /compact/, "the compact variant stays for inline errors");
  assert.match(errBody, /onRetry/, "retry stays wired");
});

test("the skeletons use the shared shimmer class, with a round variant for avatars", () => {
  assert.ok(!states.includes("animate-pulse"), "no pulse animations left in the states");
  assert.match(states, /className="skeleton/, "list skeletons carry the shared class");
  assert.match(states, /className="skeleton skeleton-round/, "avatar skeletons take the round variant");
  const sk = rule(studioCss, ".skeleton::after");
  assert.match(sk, /animation: skeleton-shimmer/, "the shared skeleton shimmers");
  assert.match(studioCss, /@keyframes skeleton-shimmer/, "…with a keyframe to run");
  assert.match(rule(studioCss, ".skeleton.skeleton-round"), /border-radius: 50%/, "the round variant is a circle");
  assert.match(studioCss, /@media \(prefers-reduced-motion: reduce\) \{\s*\.skeleton::after \{ animation: none; \}/, "the shimmer stops under reduced motion");
  assert.match(states, /export function HeaderSkeleton/, "the header skeleton exists for the page headers");
});

test("the text <Loading /> is gone from Playlist, Track, Profile and Search; they show skeletons instead", () => {
  for (const [name, src, want] of [
    ["Playlist", playlist, "TrackListSkeleton"],
    ["Track", track, "HeaderSkeleton"],
    ["Profile", profile, "TrackListSkeleton"],
    ["Search", search, "TrackListSkeleton"],
  ]) {
    assert.ok(!/<Loading \/>/.test(src), `${name} no longer renders the text loader`);
    assert.ok(!src.includes("Loading,") && !src.includes(", Loading }") && !src.includes(", Loading\n"), `${name} no longer imports Loading`);
    assert.ok(src.includes(want), `${name} shows a ${want}`);
  }
  assert.ok(search.includes("CardGridSkeleton") && search.includes("AvatarGridSkeleton"), "Search's playlist/user tabs get their own grids");
  assert.ok(editor.includes("TrackListSkeleton"), "the playlist editor loads with the list skeleton too");
});

test("the big header cover is a clean square in studio and the polaroid only for og", () => {
  assert.match(bigCover, /prefs\.look\.design === "studio"/, "BigCover branches on the design");
  // og keeps the exact old polaroid
  assert.match(bigCover, /paper-fill tape relative shrink-0 -rotate-2/, "og keeps the tilted paper frame");
  assert.match(bigCover, /card-frame/, "og keeps the hand-drawn frame");
  assert.match(bigCover, /bg-\[var\(--sky\)\]/, "og keeps the violet placeholder");
  // studio: square, rim light, neutral placeholder, soft shadow
  const studioBranch = bigCover.slice(bigCover.lastIndexOf("return ("));
  assert.match(studioBranch, /rounded-\[var\(--r\)\]/, "the standard radius");
  assert.match(studioBranch, /bg-white\/\[0\.06\]/, "a neutral backing instead of the violet sky");
  assert.match(studioBranch, /ring-1 ring-inset ring-white\/10/, "the inner rim light of the other covers");
  assert.match(studioBranch, /shadow-\[0_16px_40px_rgba\(0,0,0,0\.35\)\]/, "a soft shadow");
  assert.match(studioBranch, /<Icon name=\{icon\} size=\{44\} \/>/, "a calm icon when there is no artwork");
  assert.ok(!studioBranch.includes("rotate"), "no tilt in studio");
  // both screens use it
  assert.ok(playlist.includes("<BigCover") && !playlist.includes("paper-fill tape"), "Playlist renders through BigCover");
  assert.ok(track.includes("<BigCover") && !track.includes("paper-fill tape"), "Track renders through BigCover");
});

test("PlaylistCard drops the paper in studio: no tilt, no tape, no glitch; og unchanged", () => {
  assert.match(playlistCard, /if \(studio\) \{/, "the card branches on the design");
  const ogStart = playlistCard.indexOf('className={`paper-fill relative');
  assert.ok(ogStart > 0, "the paper card markup is there");
  const studioBranch = playlistCard.slice(playlistCard.indexOf("if (studio) {"), ogStart);
  assert.match(studioBranch, /rounded-\[var\(--r2\)\] bg-white\/\[0\.06\] ring-1 ring-inset ring-white\/10/, "a clean square cover with the rim light");
  assert.ok(!studioBranch.includes("tape") && !studioBranch.includes("rotate") && !studioBranch.includes("card-frame"), "no paper dressing on the studio card");
  const ogBranch = playlistCard.slice(ogStart);
  assert.match(ogBranch, /paper-fill relative/, "og keeps the paper card");
  assert.match(ogBranch, /TILTS\[index % TILTS\.length\]/, "og keeps the tilt");
  assert.match(ogBranch, /tape/, "og keeps the tape");
  assert.match(ogBranch, /rgb-glitch/, "og keeps the glitch frame");
});

test("the Playlist header has one compact hierarchy: primary play, secondary commands, the rest behind ⋯", () => {
  // studio branch (up to the `) : (` that opens the og row)
  const studioStart = playlist.indexOf("{studio ? (");
  const ogStart = playlist.indexOf(') : (\n              <div', studioStart);
  const studioBranch = playlist.slice(studioStart, ogStart);
  assert.match(studioBranch, /className="s-btn pri"[\s\S]{0,200}?<Icon name="play"/, "the primary action is the accent play pill");
  assert.match(studioBranch, /className="s-btn"[\s\S]{0,200}?<Icon name="shuffle"/, "shuffle is a secondary button");
  assert.match(studioBranch, /s-btn \$\{like\.liked \? "on" : ""\}/, "the like toggle keeps its pressed state visible");
  assert.match(studioBranch, /<DjStartPlaylistButton/, "the DJ session starts from the same row");
  assert.match(studioBranch, /<MoreMenu items=\{moreItems\} label=\{t\.moreActions\} \/>/, "the rest lives behind ⋯");
  assert.match(playlist, /role="menu"/, "the ⋯ is a real menu");
  assert.match(playlist, /aria-haspopup="menu"/, "…and announces itself");
  // the secondary commands moved into the menu, not left as loose buttons
  for (const cmd of ["t.editPlaylist", "t.copyToMine", "t.sendToFriends", "t.openOnSoundCloud", "t.deletePlaylist"]) {
    const inMenu = playlist.indexOf(`label: ${cmd}`);
    assert.ok(inMenu > playlist.indexOf("const moreItems"), `${cmd} is in the ⋯ list`);
  }
  // danger styling and the disabled state are real
  assert.match(playlist, /item\.danger \? "danger" : ""/, "the delete row is marked dangerous");
  assert.match(shellCss, /\.s-opt\.danger/, "…and styled as such");
  assert.match(shellCss, /\.s-opt:disabled/, "a busy menu row cannot run");
  // og keeps its full button row untouched
  const ogBranch = playlist.slice(ogStart);
  assert.match(ogBranch, /MarkerButton/, "og keeps the marker button row");
  assert.ok(!ogBranch.includes("MoreMenu"), "og has no dropdown");
  assert.match(playlist, /\{p && !studio && \(/, "og keeps the standalone DJ block");
});

test("the Track panel gained the ♥ like, the playlist picker and the DJ start", () => {
  assert.match(track, /useCanLike\(\)/, "the track checks whether it can be liked");
  assert.match(track, /aria-pressed=\{liked\} aria-label=\{liked \? t\.unlike : t\.like\}/, "the like is a real toggle");
  assert.match(track, /openPicker\(tr\)/, "the playlist picker opens from the panel");
  assert.match(track, /<DjSourceButton/, "the DJ session can start from this track");
  assert.match(track, /!inRoom && !localFile/, "…unless it is a local file or the room already hosts a session");
  // the og/night design is untouched: same MarkerButton + PaperButton family as before
  assert.match(track, /MarkerButton disabled=\{unplayable\}/, "og keeps the marker play button");
});

test("the Profile action row wraps on narrow windows and carries the DJ start", () => {
  assert.match(profile, /max-\[1000px\]:flex-wrap/, "the header wraps instead of squeezing the name");
  assert.match(profile, /ml-auto flex shrink-0 flex-wrap items-center justify-end gap-2/, "the actions wrap within their group");
  assert.match(profile, /<DjStartArtistButton/, "the DJ session starts from the row itself");
  assert.ok(!profile.includes('className="mb-4"') || !profile.slice(profile.indexOf("<header"), profile.indexOf("</header>")).includes("mb-4"), "no standalone DJ block below the header");
});

test("Search's playlist tile matches the home cards: rim light, hover zoom, darkening", () => {
  assert.match(search, /ring-1 ring-inset ring-white\/\[0\.06\][^"]*group-hover:ring-white\/20/, "the quiet rim light");
  assert.match(search, /transition-transform duration-300 motion-safe:group-hover:scale-\[1\.03\]/, "the smooth hover zoom");
  assert.match(search, /bg-black\/20 opacity-0 transition-opacity motion-color group-hover:opacity-100/, "the darkening on hover");
});

test("the CommandPalette's queue action uses the queue icon (one icon for one action)", () => {
  assert.ok(!commandPalette.includes("playNext"), "no stray playNext icon in the palette");
  const at = commandPalette.indexOf('id: "act-queue"');
  assert.ok(at > 0, "the queue action exists");
  assert.match(commandPalette.slice(at, at + 200), /icon: "queue"/, "…with the queue icon");
});

test("the MiniPlayer has a custom seek slider, the ♥ like and the volume button", () => {
  assert.ok(!/<input\s+type="range"\s+className="[^"]*mini-progress/.test(miniPlayer), "the seek input is not the old bare one");
  assert.match(miniPlayer, /className="mini-seek"/, "the seek bar is the custom slider");
  assert.match(miniPlayer, /"--fill": `\$\{fill\}%`/, "…driven by the fill variable");
  const seek = rule(shellCss, ".mini-seek");
  assert.match(seek, /-webkit-appearance: none/, "the raw slider chrome is gone");
  assert.match(shellCss, /\.mini-seek::-webkit-slider-runnable-track/, "a thin styled track");
  assert.match(shellCss, /\.mini-seek::-webkit-slider-thumb/, "a visible thumb");
  assert.match(shellCss, /\.mini-seek:hover:not\(:disabled\)::-webkit-slider-thumb/, "…that reacts to hover and focus");
  // the like and the volume
  assert.match(miniPlayer, /aria-pressed=\{liked\}/, "the ♥ keeps its pressed state");
  assert.match(miniPlayer, /toggleLike\(displayTrack\)/, "…and toggles the like");
  assert.match(miniPlayer, /onClick=\{player\.toggleMute\}/, "the sound button mutes on click");
  assert.match(miniPlayer, /onWheel=\{onWheel\}/, "…and steps the volume on the wheel");
  assert.match(miniPlayer, /Math\.min\(1, volume \+ delta\)/, "the wheel clamps at 100%");
  assert.match(miniPlayer, /\{pct \?\? 0\}%\n\s*<\/output>/, "the percent readout is rendered");
  // the cover doubles as play/pause and says so
  assert.match(miniPlayer, /className="mini-cover/, "the cover is a button");
  assert.match(miniPlayer, /aria-label=\{playing \? t\.pause : t\.play\} title=\{playing \? t\.pause : t\.play\} onClick=\{resume\}/, "the tooltip states play/pause");
  assert.match(shellCss, /\.mini-cover/, "the cover keeps its tile styling");
  assert.match(shellCss, /box-shadow: inset 0 0 0 1px rgba\(255, 255, 255, 0\.1\)/, "…with the thin inner rim light");
});

test("the Settings cosmetics: keyword chips and field height in both designs, the select matches", () => {
  // the input and the «Добавить» button share one 32 px height
  assert.match(settings, /flex max-w-md items-stretch gap-2/, "the row aligns heights");
  assert.match(settings, /field sketch sketch-thin paper-fill flex h-8 flex-1 items-center rounded-md/, "the field is 32 px");
  assert.match(settings, /<PaperButton type="submit" className="h-8">/, "the button matches");
  // the hidden-keyword chips are clean in studio (the CSS also neuters .torn there)
  assert.match(shellCss, /--fill/, "the fill variable is defined for sliders");
  const select = rule(studioCss, 'html[data-design="studio"] .sketch-select');
  assert.match(select, /box-shadow: inset 0 0 0 1px var\(--s-line2\)/, "the studio select gets the thin 1 px line");
  assert.match(select, /border-radius: var\(--r2\)/, "…and the standard radius");
  assert.match(select, /background-image/, "…without the paper stipple");
  // the Choice chips drop the torn edge in studio at the markup level
  assert.match(controls, /\$\{studio \? "" : "torn "\}/, "Choice chips are clean in studio");
  assert.match(controls, /import \{ useSettings \} from "@\/state\/settings"/, "…reading the design from the settings store");
});

test("every new string exists in both dictionaries", () => {
  for (const key of ["playlistEmptyTitle", "playlistEmptyHint"]) {
    assert.ok(ru.includes(`${key}:`), `ru.ts has ${key}`);
    assert.ok(en.includes(`${key}:`), `en.ts has ${key}`);
  }
  // strings the Wave 4 UI leans on but must not break
  for (const key of ["playAll", "shuffleAll", "moreActions", "openOnSoundCloud", "addToPlaylist", "mute", "unmute", "djStartFromTrack"]) {
    assert.ok(ru.includes(`${key}:`), `ru.ts has ${key}`);
    assert.ok(en.includes(`${key}:`), `en.ts has ${key}`);
  }
});