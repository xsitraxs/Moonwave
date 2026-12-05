import { useState } from "react";
import { createPortal } from "react-dom";

/** A real focus tooltip, portalled out of virtual rows and the dimmed/unplayable track. */
export default function AvailabilityBadge({ id, label, hint, alternate }: { id: string; label: string; hint: string; alternate: boolean }) {
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const [rect, setRect] = useState<DOMRect | null>(null);
  const open = (hovered || focused) && rect;
  const above = !!rect && rect.top > 200;
  return <>
    <span
      tabIndex={0}
      role="note"
      aria-label={label}
      aria-describedby={id}
      onMouseEnter={(e) => { setRect(e.currentTarget.getBoundingClientRect()); setHovered(true); }}
      onMouseLeave={() => setHovered(false)}
      onFocus={(e) => { setRect(e.currentTarget.getBoundingClientRect()); setFocused(true); }}
      onBlur={() => setFocused(false)}
      onKeyDown={(e) => {
        if (e.key === "Escape" && open) {
          e.preventDefault();
          e.stopPropagation();
          setHovered(false);
          setFocused(false);
        }
      }}
      className={`shrink-0 rounded-sm border px-1 font-type text-[0.65rem] uppercase leading-4 ${alternate ? "border-white/30 text-text" : "border-white/20 text-muted/75"}`}
    >{label}</span>
    {createPortal(<span
      id={id}
      role="tooltip"
      hidden={!open}
      className="pointer-events-none fixed z-[100] w-64 rounded-md border border-[var(--s-line2)] bg-[var(--bg-2,#10121a)] p-2 text-xs leading-relaxed text-text shadow-lg"
      style={rect ? {
        left: Math.max(8, Math.min(window.innerWidth - 272, rect.left)),
        top: above ? rect.top - 8 : rect.bottom + 8,
        transform: above ? "translateY(-100%)" : undefined,
      } : undefined}
    >{hint}</span>, document.body)}
  </>;
}
