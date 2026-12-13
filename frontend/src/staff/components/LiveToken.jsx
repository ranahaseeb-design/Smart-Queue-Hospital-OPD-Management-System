// A token badge that plays one quick highlight when its token changes (a room called the next
// patient), so staff and evaluators spot live updates. Tabular digits keep the width steady.
import { useChangePulse } from '../utils/motion.js';

export default function LiveToken({ value, className = 'token-pill', idle = null }) {
  const pulse = useChangePulse(value || null);
  if (!value) return idle;
  return <span className={`${className} live-token${pulse ? ' is-pulse' : ''}`}>{value}</span>;
}
