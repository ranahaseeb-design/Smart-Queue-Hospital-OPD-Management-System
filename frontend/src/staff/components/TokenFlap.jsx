// Split-flap token number ("OPD-014"), taken from the token boards of OPD waiting halls. Each letter
// or digit is its own cell, keyed by its character, so only the characters that change flip again:
// a spring rotateX (stiffness 260, damping 24) under an 800px perspective (styles/brand.css, .flap).
// `serving` turns the digits coral, the colour reserved for "Now serving". Screen readers hear the
// whole number once (aria-label). Reduced motion: the cells appear without flipping.
import { motion, useReducedMotion } from 'framer-motion';

/** Split "OPD-014" into cells and separators; "_" is an empty cell (a board with no number). */
export function flapParts(value) {
  return String(value ?? '')
    .split('')
    .map((ch, i) => ({ ch: ch === '_' ? ' ' : ch, i, sep: !/[0-9A-Za-z_]/.test(ch) }));
}

const SPRING = { type: 'spring', stiffness: 260, damping: 24 };

export default function TokenFlap({ value, label, serving = false, quiet = false, ghost = false, className = '' }) {
  const reduce = useReducedMotion();
  const parts = flapParts(value);
  const classes = ['flap', serving ? 'flap--serving' : '', ghost ? 'flap--ghost' : '', className].filter(Boolean).join(' ');
  const still = reduce || quiet;
  return (
    <span className={classes} role="img" aria-label={label || String(value ?? '')}>
      {parts.map(({ ch, i, sep }) =>
        sep ? (
          <span key={`s${i}`} className="flap-sep" aria-hidden="true">{ch}</span>
        ) : (
          <motion.span
            key={`${i}-${ch}`}
            className="flap-cell"
            aria-hidden="true"
            initial={still ? false : { rotateX: -90, opacity: 0.4 }}
            animate={{ rotateX: 0, opacity: 1 }}
            transition={{ ...SPRING, delay: still ? 0 : i * 0.045 }}
          >
            {ch}
          </motion.span>
        ),
      )}
    </span>
  );
}
