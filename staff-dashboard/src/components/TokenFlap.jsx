// Split-flap token number ("OPD-014"), the Smart OPD signature taken from the LED token boards of
// OPD waiting halls. Each letter or digit is its own cell; a cell is keyed by its character, so
// only the characters that change drop into place again (styles/brand.css, .flap).
// Screen readers get the whole number once (aria-label), not cell by cell.

/** Split "OPD-014" into cells and separators; "_" is an empty cell (a board with no number). */
export function flapParts(value) {
  return String(value ?? '')
    .split('')
    .map((ch, i) => ({ ch: ch === '_' ? ' ' : ch, i, sep: !/[0-9A-Za-z_]/.test(ch) }));
}

export default function TokenFlap({ value, label, quiet = false, ghost = false, className = '' }) {
  const parts = flapParts(value);
  const classes = ['flap', quiet ? 'flap--quiet' : '', ghost ? 'flap--ghost' : '', className].filter(Boolean).join(' ');
  return (
    <span className={classes} role="img" aria-label={label || String(value ?? '')}>
      {parts.map(({ ch, i, sep }) =>
        sep ? (
          <span key={`s${i}`} className="flap-sep" aria-hidden="true">{ch}</span>
        ) : (
          <span key={`${i}-${ch}`} className="flap-cell" style={{ '--i': i }} aria-hidden="true">{ch}</span>
        ),
      )}
    </span>
  );
}
