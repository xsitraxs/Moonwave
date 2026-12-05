import { useEffect } from "react";
import { getActivity, subscribeActivity } from "@/lib/activity";
import { usePlayer } from "@/state/player";

/**
 * The one shared 30-fps ticker for every visual that follows the music.
 *
 * A plain requestAnimationFrame loop wakes the main thread on every screen frame — 120/144/165 times a second on a
 * fast monitor — just to check whether 33 ms have passed. Instead, all subscribers share a single timer: each tick
 * waits out the remaining budget with a `setTimeout`, then takes one `requestAnimationFrame` so the frame lands on
 * VSync. JavaScript wakes ~30 times a second however fast the display is, every visualizer runs in the same frame
 * pass, and with no subscribers left nothing is scheduled at all (zero idle wakes).
 */
const subscribers = new Set<(now: number) => void>();
let timer = 0;
let raf = 0;
let last = 0;

function schedule() {
  if (timer || raf || subscribers.size === 0) return;
  const elapsed = last ? performance.now() - last : 33;
  timer = window.setTimeout(() => {
    timer = 0;
    // the timeout already spent the budget; one rAF lands the tick on VSync (in a page-less test harness there is
    // no rAF, and the tick simply runs off the timeout)
    if (typeof window.requestAnimationFrame === "function") raf = window.requestAnimationFrame(tick);
    else tick(performance.now());
  }, Math.max(0, 33 - elapsed - 4));
}

function tick(now: number) {
  raf = 0;
  last = now;
  // a snapshot: a callback may subscribe or unsubscribe (itself included) while the pass runs
  for (const fn of [...subscribers]) fn(now);
  schedule();
}

/** Run `fn` at 30 fps, aligned to VSync, alongside every other subscriber. Returns the unsubscribe. */
export function subscribeFrame30(fn: (now: number) => void): () => void {
  subscribers.add(fn);
  if (subscribers.size === 1) last = 0;
  schedule();
  return () => {
    subscribers.delete(fn);
    if (subscribers.size === 0) {
      if (timer) window.clearTimeout(timer);
      if (raf && typeof window.cancelAnimationFrame === "function") window.cancelAnimationFrame(raf);
      timer = 0;
      raf = 0;
      last = 0;
    }
  };
}

/**
 * runs `fn` 30 times a second while music plays and the window is in front — and `blurredMs` apart while it is
 * visible behind another window, when given; `idle` once whenever it stops
 */
export function usePlayingLoop(fn: (now: number) => void, idle: () => void, deps: unknown[], blurredMs = 0) {
  useEffect(() => {
    let offFrame: (() => void) | null = null;
    let timer = 0;
    let mode: "active" | "blurred" | "stopped" = "stopped";
    const sync = () => {
      const activity = getActivity();
      const playing = usePlayer.getState().status === "playing";
      const next: typeof mode = playing && activity === "active" ? "active" : playing && activity === "blurred" && blurredMs > 0 ? "blurred" : "stopped";
      if (next === mode) return;
      const prev = mode;
      mode = next;
      if (next === "active") {
        if (timer) window.clearInterval(timer);
        timer = 0;
        if (!offFrame) offFrame = subscribeFrame30((now) => fn(now));
      } else if (next === "blurred") {
        if (offFrame) offFrame();
        offFrame = null;
        if (!timer) timer = window.setInterval(() => fn(performance.now()), blurredMs);
      } else {
        if (offFrame) offFrame();
        offFrame = null;
        if (timer) window.clearInterval(timer);
        timer = 0;
        if (prev !== "stopped") idle();
      }
    };
    sync();
    const offActivity = subscribeActivity(sync);
    const offPlayer = usePlayer.subscribe((s, prev) => s.status !== prev.status && sync());
    return () => {
      if (offFrame) offFrame();
      if (timer) window.clearInterval(timer);
      offActivity();
      offPlayer();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
}
