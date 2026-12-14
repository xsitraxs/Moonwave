import { memo, useState } from "react";
import type { Playlist } from "@shared/types";
import { useT } from "@/i18n";
import { useNav } from "@/state/nav";
import { useSettings } from "@/state/settings";
import PlaylistCover from "./PlaylistCover";

const TILTS = [-1.6, 1.2, -0.8, 1.8, -1.2, 0.6];

/**
 * Paper card with a thick uneven outline, a slight alternating tilt and tape on some corners (site: Work cards).
 * Hovering plays a short grainy glitch on the frame; the cover itself stays clean.
 *
 * The studio design drops the paper: one clean card with a square cover — the standard radius, a neutral backing,
 * the thin inner rim light of the other covers, and a quiet hover fill. No tilt, no tape, no glitch frame.
 */
function PlaylistCard({ playlist, index }: { playlist: Playlist; index: number }) {
  const t = useT();
  const go = useNav((s) => s.go);
  const studio = useSettings((s) => s.prefs.look.design === "studio");
  const [glitch, setGlitch] = useState(0);
  const tape = index % 3 === 0 ? "tape" : index % 5 === 2 ? "tape tape-right" : "";

  if (studio) {
    return (
      <button
        type="button"
        onClick={() => go({ name: "playlist", id: playlist.id })}
        className="cv-card group relative flex min-w-0 flex-col gap-2.5 rounded-[var(--r)] p-2 text-left transition-colors motion-color hover:bg-white/[0.04]"
      >
        <span className="relative block aspect-square w-full overflow-hidden rounded-[var(--r2)] bg-white/[0.06] ring-1 ring-inset ring-white/10 transition-[box-shadow] duration-200 group-hover:ring-white/20">
          <PlaylistCover playlist={playlist} size="t300x300" />
        </span>
        <span className="min-w-0 px-1 pb-1">
          <span className="line-clamp-2 block text-[0.95rem] font-medium leading-snug text-text">{playlist.title}</span>
          <span className="mt-1 block truncate text-xs text-muted">
            {[playlist.isAlbum ? t.album : "", playlist.user.username, t.tracks(playlist.trackCount)].filter(Boolean).join(" · ")}
          </span>
        </span>
      </button>
    );
  }

  return (
    <button
      type="button"
      onClick={() => go({ name: "playlist", id: playlist.id })}
      onMouseEnter={() => setGlitch((g) => g + 1)}
      className={`paper-fill relative flex flex-col gap-2 rounded-md p-2.5 pb-3 text-left transition-transform motion-color hover:-translate-y-0.5 hover:rotate-0 motion-reduce:hover:translate-y-0 ${tape}`}
      style={{ rotate: `${TILTS[index % TILTS.length]}deg` }}
    >
      <div key={glitch} className={`card-frame ${glitch ? "rgb-glitch" : ""}`} aria-hidden="true" />
      <div className="aspect-square w-full overflow-hidden rounded-sm bg-[var(--sky)]">
        <PlaylistCover playlist={playlist} size="t300x300" />
      </div>
      <div className="min-w-0 px-0.5">
        <div className="line-clamp-2 text-[0.95rem] font-medium leading-snug text-text">{playlist.title}</div>
        <div className="mt-1 truncate font-type text-xs text-muted">
          {[playlist.isAlbum ? t.album : "", playlist.user.username, t.tracks(playlist.trackCount)].filter(Boolean).join(" · ")}
        </div>
      </div>
    </button>
  );
}

export default memo(PlaylistCard);