import test from "node:test";
import assert from "node:assert/strict";
import { cleanLyricsQuery, lyricsQueryInternals, queryCandidates, searchChips } from "./lyricsQuery.ts";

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

test("query candidates: the cleaned pair, the cleaned title and the raw title, best first", () => {
  assert.deepEqual(queryCandidates("Luna", "Midnight City (Live at Radio City)"), [
    "Luna Midnight City",
    "Midnight City",
    "Midnight City (Live at Radio City)",
  ]);
});

test("query candidates collapse when the variants are the same text", () => {
  // the title already carries the artist: the cleaned pair and the cleaned title are one query
  assert.deepEqual(queryCandidates("Luna", "Luna Midnight City"), ["Luna Midnight City"]);
  assert.deepEqual(queryCandidates("", ""), []);
  assert.deepEqual(queryCandidates("   ", "  "), []);
});

test("query candidates never repeat a query under another casing", () => {
  assert.deepEqual(queryCandidates("LOVA", "lova song"), ["lova song"]);
});

test("search chips skip whatever the input already holds", () => {
  const artist = "Luna";
  const title = "Midnight City (Live at Radio City)";
  assert.deepEqual(searchChips("Luna Midnight City", artist, title), ["Midnight City", "Midnight City (Live at Radio City)"]);
  assert.deepEqual(searchChips("Midnight City", artist, title), ["Luna Midnight City", "Midnight City (Live at Radio City)"]);
  // the comparison ignores casing and stray spacing
  assert.deepEqual(searchChips("  luna midnight CITY ", artist, title), ["Midnight City", "Midnight City (Live at Radio City)"]);
  assert.deepEqual(searchChips("Midnight City (Live at Radio City)", artist, title), ["Luna Midnight City", "Midnight City"]);
  assert.deepEqual(searchChips("", "", ""), []);
});

test("search chips keep at most three distinct candidates", () => {
  const chips = searchChips("", "A", "B (C) D");
  assert.ok(chips.length >= 2 && chips.length <= 3);
  assert.equal(new Set(chips.map((c) => c.toLowerCase())).size, chips.length);
});