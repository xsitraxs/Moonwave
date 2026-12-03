import { artwork } from "@shared/types";
import { useSettings } from "@/state/settings";
import Icon, { type IconName } from "./Icon";

/**
 * The big cover of a page header (the playlist's, the track's).
 *
 * The night design keeps its "polaroid": the paper frame with tape, the tilt and the hand-drawn border. The studio
 * design drops all of it — one clean square with the standard radius, a soft shadow, the thin inner rim light the
 * cards use, and a neutral placeholder with an icon instead of the purple sky.
 */
export function BigCover({ url, size, icon = "disc" }: { url: string | null; size: string; icon?: IconName }) {
  const studio = useSettings((s) => s.prefs.look.design === "studio");
  const src = artwork(url, "t500x500") ?? undefined;
  if (!studio) {
    return (
      <div className={`paper-fill tape relative shrink-0 -rotate-2 rounded-md p-2 ${size}`}>
        <div className="card-frame" aria-hidden="true" />
        <div className="h-full w-full overflow-hidden rounded-sm bg-[var(--sky)]">
          {src && <img src={src} alt="" className="h-full w-full object-cover" draggable={false} />}
        </div>
      </div>
    );
  }
  return (
    <div className={`relative shrink-0 overflow-hidden rounded-[var(--r)] bg-white/[0.06] shadow-[0_16px_40px_rgba(0,0,0,0.35)] ring-1 ring-inset ring-white/10 ${size}`}>
      {src ? (
        <img src={src} alt="" className="h-full w-full object-cover" draggable={false} />
      ) : (
        <span aria-hidden="true" className="grid h-full w-full place-items-center text-white/25">
          <Icon name={icon} size={44} />
        </span>
      )}
    </div>
  );
}