// Animated Smart OPD logo for dark surfaces (sign-in panel, loading screen). The mark redraws the
// logo — medical cross, stethoscope, queue loop and pointer — as SVG and plays four stages once:
//   01 Pop-up bloom   the cross springs 0 → 1.25 → 0.95 → 1 and sends out a shockwave ring
//   02 Ribbon unfurl  the stethoscope and the loop draw out of the cross (indigo → cyan strokes)
//   03 Cursor strike  the pointer pops in from the bottom right, a ripple + coral particle burst
//   04 Type bounce    "Smart OPD" springs in letter by letter, then a breathing • LIVE badge
// Hover / click: a gentle elastic bounce and a fresh ripple at the pointer. Reduced motion (or
// MotionConfig reducedMotion="user") shows the finished logo with no movement.
import { useId, useState } from 'react';
import { motion, useReducedMotion } from 'framer-motion';

const INDIGO = '#6366F1';
const CYAN = '#38BDF8';
const CORAL = '#FB7185';

const crossVariants = {
  initial: { scale: 0, rotate: -20 },
  animate: { scale: [0, 1.25, 0.95, 1], rotate: 0, transition: { type: 'spring', stiffness: 350, damping: 14, duration: 0.55 } },
};
const shockwaveVariants = {
  initial: { scale: 0.6, opacity: 0 },
  animate: { scale: [0.6, 2], opacity: [0.8, 0], transition: { duration: 0.8, ease: 'easeOut' } },
};
const pathVariants = (delay) => ({
  initial: { pathLength: 0, opacity: 0 },
  animate: { pathLength: 1, opacity: 1, transition: { pathLength: { duration: 0.6, ease: 'easeOut', delay }, opacity: { duration: 0.01, delay } } },
});
const cursorVariants = {
  initial: { scale: 0, x: 20, y: 20, opacity: 0 },
  animate: { scale: [0, 1.2, 1], x: [20, -2, 0], y: [20, -2, 0], opacity: 1, transition: { type: 'spring', stiffness: 400, damping: 15, delay: 0.55, duration: 0.5 } },
};
const rippleVariants = {
  initial: { scale: 0.3, opacity: 0 },
  animate: { scale: [0.3, 2.2], opacity: [0.9, 0], transition: { duration: 0.7, ease: 'easeOut', delay: 0.72 } },
};
const PARTICLES = [0, 1, 2, 3, 4, 5].map((i) => {
  const a = (Math.PI * 2 * i) / 6 - Math.PI / 4;
  return { dx: Math.cos(a) * 14, dy: Math.sin(a) * 14, i };
});
const particleVariants = (p) => ({
  initial: { x: 0, y: 0, opacity: 0, scale: 0.4 },
  animate: { x: [0, p.dx], y: [0, p.dy], opacity: [0, 1, 0], scale: [0.4, 1, 0.6], transition: { duration: 0.6, ease: 'easeOut', delay: 0.75 + p.i * 0.015 } },
});
const letterVariants = {
  initial: { opacity: 0, y: 15 },
  animate: (i) => ({ opacity: [0, 1], y: [15, -2, 0], transition: { type: 'spring', stiffness: 300, damping: 15, delay: 0.7 + i * 0.035 } }),
};

/** The logo drawing (shared by the animated and the still version). */
function Mark({ gid, still }) {
  const v = (variants) => (still ? {} : { variants, initial: 'initial', animate: 'animate' });
  return (
    <svg viewBox="0 0 120 120" className="sol-svg" aria-hidden="true">
      <defs>
        <linearGradient id={`${gid}-ribbon`} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor={INDIGO} />
          <stop offset="100%" stopColor={CYAN} />
        </linearGradient>
        <linearGradient id={`${gid}-cross`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={CYAN} />
          <stop offset="100%" stopColor={INDIGO} />
        </linearGradient>
        <filter id={`${gid}-glow`} x="-50%" y="-50%" width="200%" height="200%">
          <feGaussianBlur stdDeviation="2.2" result="b" />
          <feMerge><feMergeNode in="b" /><feMergeNode in="SourceGraphic" /></feMerge>
        </filter>
      </defs>

      {/* 01 shockwave from the cross */}
      {!still && <motion.circle cx="60" cy="62" r="18" fill="none" stroke={CYAN} strokeWidth="2" style={{ originX: '60px', originY: '62px' }} {...v(shockwaveVariants)} />}

      {/* 02 stethoscope (earpieces, tube) and the queue loop */}
      <g fill="none" stroke={`url(#${gid}-ribbon)`} strokeWidth="6" strokeLinecap="round" strokeLinejoin="round" filter={`url(#${gid}-glow)`}>
        <motion.path d="M24 12 C24 24 26 34 32 40 M44 12 C44 24 42 34 36 40" {...v(pathVariants(0.25))} />
        <motion.path d="M34 41 C33 60 26 78 28 92 C30 106 50 108 56 96 C60 88 58 80 56 74" {...v(pathVariants(0.3))} />
        <motion.path d="M70 56 C72 34 96 26 106 42 C114 56 104 74 88 70" {...v(pathVariants(0.35))} />
      </g>
      <circle cx="24" cy="12" r="3.4" fill={INDIGO} />
      <circle cx="44" cy="12" r="3.4" fill={INDIGO} />

      {/* 01 the medical cross */}
      <motion.path
        d="M54 46 h12 a2 2 0 0 1 2 2 v8 h8 a2 2 0 0 1 2 2 v12 a2 2 0 0 1 -2 2 h-8 v8 a2 2 0 0 1 -2 2 h-12 a2 2 0 0 1 -2 -2 v-8 h-8 a2 2 0 0 1 -2 -2 v-12 a2 2 0 0 1 2 -2 h8 v-8 a2 2 0 0 1 2 -2 z"
        fill={`url(#${gid}-cross)`}
        style={{ originX: '60px', originY: '64px' }}
        {...v(crossVariants)}
      />

      {/* 03 pointer strike: ripple, coral burst, then the arrow */}
      {!still && (
        <g>
          <motion.circle cx="90" cy="86" r="8" fill="none" stroke={CYAN} strokeWidth="2" style={{ originX: '90px', originY: '86px' }} {...v(rippleVariants)} />
          {PARTICLES.map((p) => (
            <motion.circle key={p.i} cx="90" cy="86" r="1.8" fill={CORAL} {...v(particleVariants(p))} />
          ))}
        </g>
      )}
      <g stroke={CYAN} strokeWidth="2.4" strokeLinecap="round" opacity="0.9">
        <path d="M84 78 l-4 -4 M90 76 v-5 M82 84 h-5" />
      </g>
      <motion.path
        d="M88 84 L108 93 L99 96 L104 106 L99 108 L94 98 L88 104 Z"
        fill={`url(#${gid}-cross)`}
        stroke="#0B1220"
        strokeWidth="1.2"
        strokeLinejoin="round"
        style={{ originX: '96px', originY: '96px' }}
        {...v(cursorVariants)}
      />
    </svg>
  );
}

export default function SmartOpdAnimatedLogo({ size = 56, showText = true, showLive = false, label = 'Smart OPD', className = '' }) {
  const reduce = useReducedMotion();
  const gid = useId().replace(/:/g, '');
  const [replay, setReplay] = useState(0);
  const still = Boolean(reduce);
  const letters = label.split('');

  return (
    <span className={`sol ${className}`.trim()} role="img" aria-label={label}>
      <motion.span
        className="sol-mark"
        style={{ width: size, height: size }}
        whileHover={still ? undefined : { scale: 1.08 }}
        whileTap={still ? undefined : { scale: 0.96 }}
        transition={{ type: 'spring', stiffness: 400, damping: 12 }}
        onHoverStart={() => !still && setReplay((n) => n + 1)}
        onTap={() => !still && setReplay((n) => n + 1)}
      >
        <Mark gid={gid} still={still} />
        {!still && replay > 0 && (
          <motion.span
            key={`hover-ripple-${replay}`}
            className="sol-hover-ripple"
            initial={{ scale: 0.4, opacity: 0.7 }}
            animate={{ scale: 1.8, opacity: 0 }}
            transition={{ duration: 0.6, ease: 'easeOut' }}
            aria-hidden="true"
          />
        )}
      </motion.span>

      {showText && (
        <span className="sol-text" aria-hidden="true">
          {letters.map((ch, i) =>
            still ? (
              <span key={i}>{ch === ' ' ? ' ' : ch}</span>
            ) : (
              <motion.span key={i} custom={i} variants={letterVariants} initial="initial" animate="animate">
                {ch === ' ' ? ' ' : ch}
              </motion.span>
            ),
          )}
          {showLive && (
            <motion.span
              className="sol-live"
              initial={still ? false : { opacity: 0, scale: 0.6 }}
              animate={{ opacity: 1, scale: 1 }}
              transition={{ type: 'spring', stiffness: 300, damping: 15, delay: still ? 0 : 1.1 }}
            >
              <span className="sol-live-dot" /> LIVE
            </motion.span>
          )}
        </span>
      )}
    </span>
  );
}
