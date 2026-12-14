import type { Look } from "@shared/ipc";

export type GraphicsStatus = { gpuCompositing: string; webgl: string };

export function softwareGraphics(graphics: GraphicsStatus): boolean {
  return !graphics.gpuCompositing.startsWith("enabled") || !graphics.webgl.startsWith("enabled");
}

/** Return the effective appearance without changing the user's saved preference object. */
export function shownLookForGraphics(look: Look, memorySaver: boolean, graphics: GraphicsStatus): Look {
  const forceLite = memorySaver || softwareGraphics(graphics);
  if (!forceLite || (look.lite && look.bg !== "liquid")) return look;
  return { ...look, lite: true, bg: look.bg === "liquid" ? "cover" : look.bg };
}
