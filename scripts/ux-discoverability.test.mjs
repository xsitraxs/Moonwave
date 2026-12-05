// Source-level regressions for the Moonwave UX discoverability & intuitiveness improvements:
// 1. Navigation & entry points (Import in Sidebar, clear Appearance trigger + Workshop/Steam links, TitleBar link hint + CommandPalette button)
// 2. PlayerBar & NowPlaying tooltips (including aria-disabled tooltips & ALT upload explanation & Device EQ link/indicator)
// 3. Disambiguating similar sections (Theme Workshop naming, distinct subtitles on DJ/Stations/Workshop, RoomSheet setup guide)
// 4. Contextual links to advanced features (LyricsSyncHint for unsynced/missing lyrics, Steam link in file background picker)
// 5. Help center (?) with Features/Shortcuts tabs, onboarding relaunch, and enriched Onboarding
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const read = (path) => readFileSync(new URL(`../src/renderer/src/${path}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");

const nav = read("state/nav.ts");
const ui = read("state/ui.ts");
const sidebar = read("components/studio/Sidebar.tsx");
const titleBar = read("components/studio/TitleBar.tsx");
const appearancePopover = read("components/studio/AppearancePopover.tsx");
const appearanceSettings = read("components/settings/Appearance.tsx");
const settings = read("screens/Settings.tsx");
const playerBar = read("components/studio/PlayerBar.tsx");
const sleepTimer = read("components/player/SleepTimer.tsx");
const nowPlaying = read("components/player/NowPlaying.tsx");
const lyricsPanel = read("components/player/LyricsPanel.tsx");
const dj = read("screens/Dj.tsx");
const library = read("screens/Library.tsx");
const workshop = read("screens/Workshop.tsx");
const roomSheet = read("components/room/RoomSheet.tsx");
const hotkeysModal = read("components/studio/HotkeysModal.tsx");
const onboarding = read("components/Onboarding.tsx");
const commandPalette = read("components/studio/CommandPalette.tsx");
const shellCss = read("styles/studio-shell.css");
const steamImport = read("components/settings/SteamImport.tsx");
const ru = read("i18n/ru.ts");
const en = read("i18n/en.ts");

test("Navigation & entry points: Import playlists in sidebar, clear Appearance footer button, TitleBar link hint & CommandPalette trigger", () => {
  assert.match(nav, /"import"/, "Section type includes 'import'");
  assert.match(sidebar, /<Nav section="import" route=\{\{ name: "import" \}\} icon="copy">\s*\{t\.importPlaylistsNav\}/);
  assert.match(sidebar, /data-appearance-toggle[\s\S]*?<span className="lbl truncate">\{t\.appearanceQuick\}<\/span>/);
  assert.match(titleBar, /<span className="min-w-0">\{t\.searchLinkHint\}<\/span>/);
  assert.match(titleBar, /data-command-palette-trigger/);
  assert.match(titleBar, /onClick=\{\(\) => setCommandPaletteOpen\(true\)\}/);
  assert.match(en, /searchEverywhere: ".*paste a SoundCloud link"/);
  assert.match(ru, /searchEverywhere: ".*ссылка SoundCloud"/);
});

test("AppearancePopover: contextual Steam Workshop link inside file picker block and Theme Workshop/Steam footer links", () => {
  assert.match(appearancePopover, /look\.bg === "file"[\s\S]*?t\.steamBgQuick/);
  assert.match(appearancePopover, /setViewValue\(JSON\.stringify\(\{ name: "settings" \}\), "settings:steam", true\)/);
  assert.match(appearancePopover, /openTarget\(\(\) => open\("workshop", \{ name: "workshop" \}\)\)/);
  assert.match(appearancePopover, /if \(useUi\.getState\(\)\.fullOpen\) closeFull\(\)/);
  assert.match(appearancePopover, /maxHeight: "calc\(100vh - 158px\)"/);
  assert.match(appearancePopover, /onClick=\{\(\) => set\(\{ bg: k \}\)\}/);
  assert.match(steamImport, /createPortal\(/);
  assert.match(steamImport, /s-pop !static/);
  assert.match(appearanceSettings, /getViewValue\(SETTINGS_ROUTE, "settings:steam"\)/);
  assert.match(appearanceSettings, /setSteam\(true\)/);
});

test("PlayerBar & NowPlaying: disabled buttons keep keyboard focus & opaque tooltips via aria-disabled, Device shows EQ quick-link", () => {
  assert.match(playerBar, /aria-disabled=\{disabled \|\| undefined\}/);
  assert.match(playerBar, /if \(!disabled\) onClick\(\)/);
  assert.match(nowPlaying, /aria-disabled=\{disabled \|\| undefined\}/);
  assert.match(shellCss, /\.s-ib\[aria-disabled="true"\] > svg \{\s*opacity: 0\.4;/);
  assert.match(shellCss, /\.s-pp\[aria-disabled="true"\] > svg \{\s*opacity: 0\.45;/);
  assert.match(sleepTimer, /t\.tipSleepEndOfTrack : left \? t\.tipSleepIn\(left\) : t\.tipSleepTimer/);
  assert.match(playerBar, /t\.eqOpenSettings/);
  assert.match(playerBar, /eqEnabled && \(/);
  assert.match(playerBar, /icon="pip"[\s\S]*?tipAlign="end"/);
  assert.match(playerBar, /expanded !== undefined \? undefined/);
  assert.match(en, /tryAnother: "Original is restricted \(DRM\/preview\)/);
  assert.match(ru, /tryAnother: "Оригинал ограничен \(DRM\/превью\)/);
});

test("Disambiguating similar sections & clear onboarding for Listen together", () => {
  assert.match(en, /workshop: "Theme Workshop"/);
  assert.match(ru, /workshop: "Мастерская тем"/);
  assert.match(dj, /<ScreenTitle>\{t\.dj\}<\/ScreenTitle>\s*<p[^>]*>\{t\.djTagline\}<\/p>/);
  assert.match(library, /<ScreenTitle>\{t\.stations\.toLowerCase\(\)\}<\/ScreenTitle>\s*<p[^>]*>\{t\.stationsHint\}<\/p>/);
  assert.match(workshop, /<p[^>]*>\{t\.workshopHint\}<\/p>/);
  assert.match(workshop, /p\?\.themes \?\? \[\]/);
  assert.match(roomSheet, /t\.roomIntroTitle/);
  assert.match(roomSheet, /t\.roomStep1[\s\S]*?t\.roomStep2[\s\S]*?t\.roomStep3/);
  assert.match(roomSheet, /t\.roomSetupButton/);
  assert.match(roomSheet, /\{profile && \(\s*<div className="flex items-center justify-end/);
  assert.match(roomSheet, /window\.addEventListener\("keydown", onKey, true\)/);
  assert.match(roomSheet, /aria-modal="true"/);
});

test("Contextual lyrics sync links: plain and empty lyrics expose Auto-sync Settings & TapSync prefill", () => {
  assert.match(lyricsPanel, /export function LyricsSyncHint/);
  assert.match(lyricsPanel, /t\.lyricsOpenTapSync/);
  assert.match(lyricsPanel, /t\.lyricsOpenSyncSettings/);
  assert.match(lyricsPanel, /phase === "empty" && <LyricsSyncHint/);
  assert.match(lyricsPanel, /\(\(mine \|\| defaultOpen\) && current \? asText\(current\) : ""\)/);
  assert.match(lyricsPanel, /setHotkeysOpen\(true, "hotkeys"\)/);
  assert.match(nowPlaying, /<LyricsSyncHint hasPlain onTapSync=\{onOwn\}/);
});

test("Help center (?) has Features and Shortcuts tabs, multi-element focus trap, onboarding relaunch, and Settings search fixes", () => {
  assert.match(ui, /hotkeysTab: "features" \| "hotkeys"/);
  assert.match(hotkeysModal, /role="tablist"/);
  assert.match(hotkeysModal, /t\.helpTabFeatures/);
  assert.match(hotkeysModal, /t\.helpTabHotkeys/);
  assert.match(hotkeysModal, /data-feature-card=\{f\.id\}/);
  assert.match(hotkeysModal, /t\.helpRestartOnboarding/);
  assert.match(hotkeysModal, /setPref\("onboardingDone", false\)/);
  assert.match(hotkeysModal, /focusables\[\(idx \+ 1\) % focusables\.length\]/);
  assert.match(onboarding, /if \(done !== wasDone\)/);
  assert.match(onboarding, /setStep\(0\)/);
  assert.match(commandPalette, /aria-label=\{t\.hkCommandPalette\}/);
  assert.match(commandPalette, /setHotkeysOpen\(true, "features"\)/);
  assert.match(commandPalette, /setHotkeysOpen\(true, "hotkeys"\)/);
  assert.match(settings, /tab: "app" as Tab, tabLabel: t\.settingsApp, label: t\.language/);
});
