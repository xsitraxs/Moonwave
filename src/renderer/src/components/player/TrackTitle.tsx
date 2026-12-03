import { useEffect, useRef, useState, type CSSProperties } from "react";

/**
 * The track title that fits its column: truncated while it is at rest, and a slow marquee scroll on hover or
 * keyboard focus when it is longer than the space (the shared `s-track-title-overflow` rules; reduced motion keeps
 * the plain ellipsis). The click still belongs to the caller — the stage goes to the track page, the bar too.
 */
export default function TrackTitle({ title, onClick, className = "" }: { title: string; onClick: () => void; className?: string }) {
  const box = useRef<HTMLButtonElement>(null);
  const text = useRef<HTMLSpanElement>(null);
  const [overflow, setOverflow] = useState(0);
  useEffect(() => {
    const measure = () => setOverflow(Math.max(0, (text.current?.scrollWidth ?? 0) - (box.current?.clientWidth ?? 0)));
    measure();
    const observer = new ResizeObserver(measure);
    if (box.current) observer.observe(box.current);
    if (text.current) observer.observe(text.current);
    return () => observer.disconnect();
  }, [title]);
  return (
    <button
      ref={box}
      type="button"
      onClick={onClick}
      title={title}
      className={`s-track-title block max-w-full overflow-hidden text-left font-semibold text-text hover:underline ${className} ${overflow > 0 ? "s-track-title-overflow" : ""}`}
      style={{ "--title-overflow": `${overflow}px` } as CSSProperties}
    >
      <span ref={text}>{title}</span>
    </button>
  );
}