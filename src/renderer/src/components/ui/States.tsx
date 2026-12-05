import type { ReactNode } from "react";
import { errorText, useT } from "@/i18n";
import { errorCode } from "@/lib/sky";
import { useSettings } from "@/state/settings";
import Icon, { type IconName } from "./Icon";
import { PaperButton } from "./Buttons";

/** A readable error and a retry button; SoundCloud being down or changing its API never crashes a screen. */
export function ErrorState({ error, onRetry, compact = false }: { error: unknown; onRetry: () => void; compact?: boolean }) {
  const t = useT();
  const studio = useSettings((s) => s.prefs.look.design === "studio");
  const text = errorText(t, errorCode(error));
  return (
    <div role="alert" className={`flex flex-col items-center gap-3 text-center ${compact ? "py-4" : "py-16"}`}>
      {studio ? (
        <>
          <span aria-hidden="true" className="grid h-10 w-10 place-items-center rounded-full bg-[rgba(217,67,75,0.12)] text-[#f0a49d] ring-1 ring-inset ring-[rgba(217,67,75,0.35)]">
            <Icon name="block" size={20} />
          </span>
          <p className="max-w-md text-balance text-sm text-text">{text}</p>
          <button type="button" onClick={onRetry} className="s-btn pri">
            {t.retry}
          </button>
        </>
      ) : (
        <>
          <p className="max-w-md font-type text-sm text-text">
            <span className="mr-1.5 inline-flex translate-y-[3px] text-blood" aria-hidden="true">
              <Icon name="block" size={14} />
            </span>
            {text}
          </p>
          <PaperButton onClick={onRetry}>{t.retry}</PaperButton>
        </>
      )}
    </div>
  );
}

/**
 * Empty screens and the sign-in screen. The night design keeps its scratched yellow star and the typewriter
 * caption; the studio design gets a calm round glass icon and clean typography: the caption is the heading
 * (`text-text`), the optional `hint` the explanation (`text-muted`), both balancing their lines.
 */
export function EmptyState({ caption, hint, icon = "disc", children }: { caption: string; hint?: string; icon?: IconName; children?: ReactNode }) {
  const studio = useSettings((s) => s.prefs.look.design === "studio");
  if (!studio) {
    return (
      <div className="flex flex-col items-center gap-5 py-12 text-center">
        <svg aria-hidden="true" viewBox="0 0 40 40" width="44" height="44" className="-rotate-6 text-glow" style={{ filter: "drop-shadow(0 0 6px color-mix(in srgb, var(--glow) 55%, transparent))" }}>
          <path d="M20.5 4 C 20 12, 20.6 26, 19.6 36 M5 19.4 C 13 20.2, 27 19.2, 35.5 20.4 M9.2 8.8 C 15 15, 25 25.6, 31 31.4 M30.6 8.4 C 24.6 14.6, 15.4 25, 9 31.8" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" />
        </svg>
        <div className="flex flex-col gap-1">
          <p className="font-type text-base tracking-wide text-muted">{caption}</p>
          {hint && <p className="max-w-md font-type text-sm tracking-wide text-muted">{hint}</p>}
        </div>
        {children}
      </div>
    );
  }
  return (
    <div className="flex min-h-[32vh] flex-col items-center justify-center gap-4 py-12 text-center">
      <span aria-hidden="true" className="grid h-14 w-14 place-items-center rounded-full bg-white/[0.05] text-[var(--s-dim)] ring-1 ring-inset ring-white/10">
        <Icon name={icon} size={24} />
      </span>
      <div className="flex flex-col gap-1.5">
        <p className="max-w-md text-balance text-[15px] font-medium text-text">{caption}</p>
        {hint && <p className="max-w-md text-balance text-sm text-muted">{hint}</p>}
      </div>
      {children}
    </div>
  );
}

export function Loading() {
  const t = useT();
  return <p className="py-10 text-center font-type text-sm text-muted">{t.loadingMore}</p>;
}

/** Subtle fallback while a lazy-loaded screen chunk resolves (local disk is usually instant). */
export function ScreenFallback() {
  return (
    <div className="flex h-full items-center justify-center" aria-busy="true">
      <div className="h-5 w-5 animate-spin rounded-full border-2 border-[var(--s-line2)] border-t-[var(--accent)] opacity-70" />
    </div>
  );
}

// The loading placeholders below share one look: the `.skeleton` class (studio.css) carries the shimmer and switches
// it off under `prefers-reduced-motion`, so no screen invents its own pulse any more.

/** Skeleton rows for track lists while the first page loads. */
export function TrackListSkeleton({ rows = 8 }: { rows?: number }) {
  return (
    <div className="space-y-2 py-2" aria-busy="true">
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="flex items-center gap-3 rounded-lg px-2 py-1.5">
          <div className="skeleton h-10 w-10 shrink-0" />
          <div className="min-w-0 flex-1 space-y-2">
            <div className="skeleton h-3.5" style={{ width: `${42 + ((i * 19) % 35)}%` }} />
            <div className="skeleton h-3 opacity-70" style={{ width: `${24 + ((i * 13) % 24)}%` }} />
          </div>
          <div className="skeleton h-3 w-10 shrink-0 opacity-70" />
        </div>
      ))}
    </div>
  );
}

/** Skeleton cards for playlist/album grids while loading. */
export function CardGridSkeleton({ cards = 8 }: { cards?: number }) {
  return (
    <div className="grid grid-cols-2 gap-4 py-2 sm:grid-cols-3 md:grid-cols-4" aria-busy="true">
      {Array.from({ length: cards }, (_, i) => (
        <div key={i} className="space-y-2.5">
          <div className="skeleton aspect-square w-full" />
          <div className="skeleton h-3.5 w-3/4" />
          <div className="skeleton h-3 w-1/2 opacity-70" />
        </div>
      ))}
    </div>
  );
}

/** Skeleton of an artist grid (round avatars with two lines) while searches load people. */
export function AvatarGridSkeleton({ cards = 8 }: { cards?: number }) {
  return (
    <div className="grid grid-cols-[repeat(auto-fill,minmax(120px,1fr))] gap-x-4 gap-y-6 py-2" aria-busy="true">
      {Array.from({ length: cards }, (_, i) => (
        <div key={i} className="space-y-2">
          <div className="skeleton skeleton-round aspect-square w-full" />
          <div className="skeleton mx-auto h-3.5 w-3/4" />
          <div className="skeleton mx-auto h-3 w-1/2 opacity-70" />
        </div>
      ))}
    </div>
  );
}

/** Skeleton of a page header: a big cover (square or round) with the title and meta lines under it. */
export function HeaderSkeleton({ round = false, cover = "h-52 w-52" }: { round?: boolean; cover?: string }) {
  return (
    <div className="mb-6 flex items-end gap-6" aria-busy="true">
      <div className={`skeleton shrink-0 ${cover} ${round ? "skeleton-round" : ""}`} />
      <div className="min-w-0 flex-1 space-y-3 pb-1">
        <div className="skeleton h-4 w-24" />
        <div className="skeleton h-9 w-2/3" />
        <div className="skeleton h-4 w-1/3 opacity-70" />
      </div>
    </div>
  );
}