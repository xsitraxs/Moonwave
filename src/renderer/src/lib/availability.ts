/** The explanation must distinguish a disabled replacement from a search that found none. */
export function availabilityState({ alternate, substitute, unplayable, preview, none, failed }: {
  alternate: boolean; substitute: boolean; unplayable: boolean; preview: boolean; none: boolean; failed: boolean;
}): "alternate" | "off" | "unavailable" | "previewOnly" | "replacePreview" | "replaceProtected" {
  if (alternate) return "alternate";
  if (!substitute) return "off";
  if (unplayable) return "unavailable";
  if (preview && none && !failed) return "previewOnly";
  return preview ? "replacePreview" : "replaceProtected";
}
