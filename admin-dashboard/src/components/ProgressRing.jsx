// SVG circular countdown ring: the coloured arc shrinks as `value` (0..1 left) goes down, with a
// spring so it depletes smoothly as patients ahead are served. Children sit in the middle.
import { motion, useReducedMotion } from 'framer-motion';

export default function ProgressRing({ value, size = 96, stroke = 8, tone = 'primary', label, transition, children }) {
  const reduce = useReducedMotion();
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  const left = Math.max(0, Math.min(1, Number.isFinite(value) ? value : 0));
  return (
    <div className={`ring ring--${tone}`} style={{ width: size, height: size }} role="img" aria-label={label}>
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden="true">
        <circle className="ring-track" cx={size / 2} cy={size / 2} r={r} strokeWidth={stroke} fill="none" />
        <motion.circle
          className="ring-arc"
          cx={size / 2}
          cy={size / 2}
          r={r}
          strokeWidth={stroke}
          fill="none"
          strokeLinecap="round"
          strokeDasharray={c}
          initial={false}
          animate={{ strokeDashoffset: c * (1 - left) }}
          transition={reduce ? { duration: 0 } : transition || { type: 'spring', stiffness: 120, damping: 20 }}
          transform={`rotate(-90 ${size / 2} ${size / 2})`}
        />
      </svg>
      <div className="ring-center">{children}</div>
    </div>
  );
}
