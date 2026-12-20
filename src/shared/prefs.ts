/**
 * The settings schema's validation and patching, apart from Electron and the stores so npm test can check it
 * (main/index.ts applies them to what the page sends).
 *
 * The page never replaces the whole `prefs` object: `patchRenderer` spreads a patch over the stored renderer state
 * (store/index.ts), so a patch carrying only one nested value would drop every other key of that group — a theme
 * switch resetting the background, the blur and the opacity with it. `mergePrefs` is what keeps the omitted ones.
 */

/** A JSON object: not null, not an array. */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Merge a validated partial prefs patch without resetting omitted nested settings. */
export function mergePrefs(before: Record<string, unknown>, patch: Record<string, unknown>): Record<string, unknown> {
  const merged: Record<string, unknown> = { ...before };
  for (const [key, value] of Object.entries(patch)) {
    merged[key] = isRecord(value) && isRecord(before[key]) ? mergePrefs(before[key] as Record<string, unknown>, value) : value;
  }
  return merged;
}

/**
 * Keep only fields whose structure and primitive types match the settings schema. A key the patch leaves out stays out of
 * the result (the caller merges with what is stored); a key whose value doesn't match the schema is dropped entirely.
 */
export function sanitizePrefsValue(template: unknown, value: unknown, key = ""): unknown | undefined {
  const enums: Record<string, string[]> = {
    mode: ["auto", "system", "direct", "custom", "builtin"], streamQuality: ["high", "low"],
    discordStatus: ["app", "artist", "track"], popupCorner: ["bottom-right", "top-right", "bottom-left", "top-left"],
    language: ["auto", "en", "ru"], design: ["studio", "og"], bg: ["liquid", "cover", "file", "none"],
    bgFileType: ["", "image", "video"], place: ["cover", "bottom", "both", "off"],
    style: ["bars", "lines", "dots"], color: ["accent", "white"],
  };
  if (Array.isArray(template)) {
    if (!Array.isArray(value) || value.length > 20_000) return undefined;
    if (key === "blockedArtists") {
      if (value.length > 2_000 || !value.every((v) => isRecord(v) && Number.isSafeInteger(v.id) && (v.id as number) > 0 && typeof v.username === "string" && v.username.length <= 100)) return undefined;
      return value.map((v) => ({ id: (v as Record<string, unknown>).id, username: (v as Record<string, unknown>).username }));
    }
    if (key === "gains") return value.length === 10 && value.every((v) => typeof v === "number" && Number.isFinite(v) && v >= -12 && v <= 12) ? [...value] : undefined;
    if (key === "noSubstitute") return value.length <= 20_000 && value.every((v) => Number.isSafeInteger(v) && (v as number) > 0) ? [...value] : undefined;
    const strings = key === "hiddenKeywords" || key === "searchHistory";
    if (!value.every((v) => strings ? typeof v === "string" && v.length <= 300 : typeof v === "number" && Number.isFinite(v))) return undefined;
    return [...value];
  }
  if (isRecord(template)) {
    if (!isRecord(value)) return undefined;
    const out: Record<string, unknown> = {};
    for (const [name, expected] of Object.entries(template)) {
      if (!(name in value)) continue;
      const clean = sanitizePrefsValue(expected, value[name], name);
      if (clean !== undefined) out[name] = clean;
    }
    return out;
  }
  if (typeof template === "boolean") return typeof value === "boolean" ? value : undefined;
  if (typeof template === "number") {
    if (typeof value !== "number" || !Number.isFinite(value)) return undefined;
    const bounds: Record<string, [number, number]> = { crossfade: [0, 12], substituteTolerance: [0, 20], height: [20, 800], bgBlur: [0, 80], bgDim: [0, 100], bgReact: [0, 100], panelOpacity: [0, 100], panelBlur: [0, 80] };
    const [min, max] = bounds[key] ?? [-1_000_000, 1_000_000];
    return value >= min && value <= max ? value : undefined;
  }
  if (typeof template === "string") {
    if (typeof value !== "string" || value.length > (key === "css" ? 10_000 : ["playPause", "next", "previous", "showWindow"].includes(key) ? 64 : 2_000)) return undefined;
    const allowed = enums[key];
    if (allowed) return allowed.includes(value) ? value : undefined;
    return value;
  }
  return undefined;
}
