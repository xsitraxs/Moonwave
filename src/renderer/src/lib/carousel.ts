/**
 * A horizontal carousel's fade masks: which edge still hides cards. The masks follow the real scroll position —
 * nothing fades on the right once the row is scrolled to its end, and the left edge fades as soon as the row has
 * been scrolled away from its start. `slack` keeps rounding noise (a few pixels) from flickering a mask on.
 */
export interface CarouselFades {
  /** cards are hidden to the left: the row has been scrolled right */
  left: boolean;
  /** cards are hidden to the right: the row can still scroll on */
  right: boolean;
}

export function carouselFades({ scrollLeft, clientWidth, scrollWidth }: { scrollLeft: number; clientWidth: number; scrollWidth: number }, slack = 4): CarouselFades {
  const max = Math.max(0, scrollWidth - clientWidth);
  return { left: scrollLeft > slack, right: scrollLeft < max - slack };
}
