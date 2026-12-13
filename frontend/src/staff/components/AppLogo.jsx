// The Smart OPD logo (stethoscope, cross and pointer) served from /logo.png in every app.
// Decorative next to the "Smart OPD" name, so it has an empty alt text.
export default function AppLogo({ className = '' }) {
  return <img src="/logo.png" alt="" className={`app-logo ${className}`.trim()} draggable="false" decoding="async" />;
}
