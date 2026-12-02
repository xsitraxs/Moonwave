import test from "node:test";
import assert from "node:assert/strict";
import { cleanLyricsQuery, lyricsQueryInternals } from "./lyricsQuery.ts";

const { cleanPart, titleHasArtist } = lyricsQueryInternals;

test("SoundCloud decorations and a repeated artist become one clean query", () => {
  assert.equal(cleanLyricsQuery("кишлак ☆", "кишлак-мой милый эмо бой v2"), "кишлак мой милый эмо бой");
});

test("the artist is kept once when the title already starts with it", () => {
  assert.equal(cleanLyricsQuery("Luna", "Luna — Midnight City"), "Luna Midnight City");
});

test("an artist missing from the title is prepended", () => {
  assert.equal(cleanLyricsQuery("Luna", "Midnight City"), "Luna Midnight City");
  assert.equal(cleanLyricsQuery("Luna", "midnight_city"), "Luna midnight city");
});

test("brackets, emoji and ornaments are removed", () => {
  assert.equal(cleanPart("  ☆★ ✦ Hello (Live) [Official] 🌙  "), "Hello");
});

test("version, feature, producer and style suffixes are removed", () => {
  assert.equal(cleanPart("Song v3"), "Song");
  assert.equal(cleanPart("Song feat. Someone"), "Song");
  assert.equal(cleanPart("Song ft. Someone"), "Song");
  assert.equal(cleanPart("Song prod. by Someone"), "Song");
  assert.equal(cleanPart("Song (slowed + reverb)"), "Song");
  assert.equal(cleanPart("Song slowed reverb remix"), "Song");
});

test("a bracketed credit goes with its brackets, before the credit rule", () => {
  assert.equal(cleanLyricsQuery("Artist", "Song (feat. Guest) [v2]"), "Artist Song");
});

test("extra separators are collapsed and trimmed", () => {
  assert.equal(cleanPart("  a -- b__c  "), "a b c");
});

test("an empty artist or title is handled without stray spaces", () => {
  assert.equal(cleanLyricsQuery("", "  Song  "), "Song");
  assert.equal(cleanLyricsQuery(" Artist ☆ ", ""), "Artist");
  assert.equal(cleanLyricsQuery("", ""), "");
});

test("artist matching is case-insensitive and uses whole phrases", () => {
  assert.equal(titleHasArtist("Luna", "luna rising"), true);
  assert.equal(titleHasArtist("Luna", "Lunatic dream"), false);
  assert.equal(titleHasArtist("The", "The Song"), true);
  assert.equal(titleHasArtist("Ann", "Joanna's song"), false);
});