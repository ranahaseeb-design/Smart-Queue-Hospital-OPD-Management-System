import AppLogo from './AppLogo.jsx';

export default function Spinner({ label = 'Loading…', fullPage = false, small = false }) {
  const cls = ['spinner-wrap', fullPage ? 'spinner-wrap--page' : '', small ? 'spinner-wrap--small' : '']
    .filter(Boolean)
    .join(' ');
  return (
    <div className={cls} role="status" aria-live="polite">
      {fullPage && (
        <span className="brand-mark brand-mark--lg" aria-hidden="true">
          <BrandGlyph />
        </span>
      )}
      <span className="spinner" aria-hidden="true" />
      {label && <span className="spinner-label">{label}</span>}
    </div>
  );
}

/** The Smart OPD logo used in the brand mark. */
export function BrandGlyph() {
  return <AppLogo />;
}
