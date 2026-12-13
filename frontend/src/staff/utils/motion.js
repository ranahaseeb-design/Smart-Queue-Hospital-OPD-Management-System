// Shared motion vocabulary for every screen (framer-motion). Motion only answers a state change:
// a token called, a count updated, a control revealed by the user, a dialog opened. Durations stay
// in the 160–260 ms band and animate transform / opacity only. Reduced motion: callers pass
// `useReducedMotion()` and get instant transitions.
import { useEffect, useRef, useState } from 'react';

/** Standard ease for UI state changes (~200 ms). */
export const QUICK = { duration: 0.2, ease: [0.2, 0, 0, 1] };
/** Spring for bars, pills and highlights that track live values. */
export const SPRING = { type: 'spring', stiffness: 320, damping: 30 };
/** Shared highlight (layoutId) glide. */
export const GLIDE = { type: 'spring', stiffness: 420, damping: 34 };

/** Reveal a control the user just unlocked (y 8 → 0, opacity 0 → 1, ~200 ms). */
export function reveal(reduce) {
  return reduce
    ? { initial: false, animate: { opacity: 1 }, exit: { opacity: 0 }, transition: { duration: 0 } }
    : { initial: { opacity: 0, y: 8 }, animate: { opacity: 1, y: 0 }, exit: { opacity: 0, y: -4 }, transition: QUICK };
}

/** Dialog / drawer panel presets. */
export function dialogMotion(reduce) {
  return reduce
    ? { initial: false, animate: { opacity: 1 }, exit: { opacity: 0 }, transition: { duration: 0 } }
    : { initial: { opacity: 0, scale: 0.97, y: 6 }, animate: { opacity: 1, scale: 1, y: 0 }, exit: { opacity: 0, scale: 0.98 }, transition: QUICK };
}
export function drawerMotion(reduce, side = 'right') {
  const x = side === 'right' ? '100%' : '-100%';
  return reduce
    ? { initial: false, animate: { opacity: 1 }, exit: { opacity: 0 }, transition: { duration: 0 } }
    : { initial: { x }, animate: { x: 0 }, exit: { x }, transition: { type: 'spring', stiffness: 380, damping: 38 } };
}
export const backdropMotion = { initial: { opacity: 0 }, animate: { opacity: 1 }, exit: { opacity: 0 }, transition: { duration: 0.16 } };

/**
 * True for ~900 ms after `value` changes (never on the first render), so a badge can play one
 * quick highlight when a room's token or a count updates live.
 */
export function useChangePulse(value, ms = 900) {
  const prev = useRef(value);
  const [pulse, setPulse] = useState(false);
  useEffect(() => {
    if (prev.current === value) return undefined;
    const had = prev.current !== undefined && prev.current !== null;
    prev.current = value;
    if (!had || value === undefined || value === null) return undefined;
    setPulse(true);
    const t = setTimeout(() => setPulse(false), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return pulse;
}
