// Shared sign-in of the Smart OPD Dashboard (FR-01): all five login types on one screen.
// Left: the clinical-teal brand panel with live system status (GET /api/health, /api/display).
// Right: the role stack — a gliding highlight (framer-motion layoutId "activeRolePill") follows the
// hovered or chosen role, and the chosen role's form opens inline under it. The card is sent as `portal`, so the backend refuses an account
// of another type before issuing a token (roles matrix, Table 2.4). After sign-in the page
// reloads into the account's section: admin screens or doctor/staff screens.
// Styled only by tokens.css + portal.css (no section stylesheet is loaded on this page).
import SmartOpdAnimatedLogo from '@staff/components/SmartOpdAnimatedLogo.jsx';
import { useEffect, useId, useRef, useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion';
import { Activity, BrainCircuit, Building2, ChevronRight, ClipboardList, ShieldCheck, Stethoscope, Ticket, Users } from 'lucide-react';
import { Link, useLocation, useSearchParams } from 'react-router-dom';
import { API_URL, api, errorMessage } from '../api/client.js';
import ThemeToggle from '../components/ThemeToggle.jsx';
import { LOGIN_PORTALS, portalById } from '@staff/utils/loginPortals.js';
import { destinationAfterLogin, saveSession } from '../utils/unifiedSession.js';
import { safeReturnPath } from '../utils/navigation.js';
import { useDemoTools } from '@staff/utils/demoMode.js';
import SmartOPDAssistant from '../assistant/SmartOPDAssistant.jsx';
import '@staff/styles/portal.css';

// Development-only quick fill with the seed accounts (docs/API_CONTRACT.md). Removed from
// production builds because import.meta.env.DEV is false there.
const DEV_ACCOUNTS = import.meta.env.DEV
  ? {
    patient: { identifier: 'patient@opd.test', password: 'Patient@123' },
    doctor: { identifier: 'doctor1@opd.test', password: 'Staff@123' },
    staff: { identifier: 'lab1@opd.test', password: 'Staff@123' },
    'branch-admin': { identifier: 'branchadmin@opd.test', password: 'Admin@123' },
    'hospital-admin': { identifier: 'admin@opd.test', password: 'Admin@123' },
  }
  : {};

/**
 * Kiosk walk-in: one click creates a guest patient session (POST /auth/guest) and opens the
 * patient portal — no credentials. The optional name is shown to staff in the queue.
 */
function WalkInCheckIn({ disabled }) {
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [priority, setPriority] = useState('NORMAL');
  const [birthYear, setBirthYear] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const nameId = useId();
  const phoneId = useId();
  const yearId = useId();
  const senior = priority === 'URGENT_SENIOR';

  async function checkIn() {
    setBusy(true);
    setError(null);
    try {
      const res = await api.guestCheckIn({
        fullName: name.trim() || undefined,
        phone: phone.trim() || undefined,
        priority,
        birthYear: senior && birthYear ? Number(birthYear) : undefined,
      });
      saveSession(res.token, res.user);
      window.location.assign('/');
    } catch (err) {
      setError(err?.status === 404 ? 'Walk-in check-in is turned off on this server.' : errorMessage(err));
      setBusy(false);
    }
  }

  return (
    <div className="portal-walkin">
      <div className="portal-divider" role="separator"><span>or walk in</span></div>
      <div className="portal-walkin-grid">
        <div className="portal-field">
          <label className="portal-label" htmlFor={nameId}>Name (optional)</label>
          <input id={nameId} className="portal-input" type="text" autoComplete="name" maxLength={100} placeholder="e.g. Ayesha Bibi"
            value={name} onChange={(e) => setName(e.target.value)} disabled={busy || disabled} />
        </div>
        <div className="portal-field">
          <label className="portal-label" htmlFor={phoneId}>Phone (optional)</label>
          <input id={phoneId} className="portal-input" type="tel" autoComplete="tel" inputMode="tel" maxLength={20} placeholder="03xx xxxxxxx"
            value={phone} onChange={(e) => setPhone(e.target.value)} disabled={busy || disabled} />
        </div>
      </div>
      <fieldset className="portal-priority" disabled={busy || disabled}>
        <legend className="portal-label">Priority</legend>
        <div className="portal-priority-options" role="radiogroup">
          {[['NORMAL', 'Normal'], ['URGENT_SENIOR', 'Urgent / Senior']].map(([value, label]) => (
            <label key={value} className={priority === value ? 'portal-radio is-on' : 'portal-radio'}>
              <input type="radio" name="walkin-priority" value={value} checked={priority === value} onChange={() => setPriority(value)} />
              {label}
            </label>
          ))}
        </div>
        {senior && (
          <div className="portal-field">
            <label className="portal-label" htmlFor={yearId}>Year of birth (seniors 60+ are prioritised)</label>
            <input id={yearId} className="portal-input" type="number" inputMode="numeric" min="1900" max={new Date().getFullYear()}
              placeholder="e.g. 1955" value={birthYear} onChange={(e) => setBirthYear(e.target.value)} />
            <p className="portal-dev">For an urgent medical need, please also tell the reception desk — staff set emergency priority.</p>
          </div>
        )}
      </fieldset>
      {error && <p className="portal-error" role="alert">{error}</p>}
      <button type="button" className="portal-submit portal-submit--walkin" onClick={checkIn} disabled={busy || disabled}>
        {busy && <span className="portal-submit-spinner" aria-hidden="true" />}
        {busy ? 'Checking in…' : '1-click walk-in / guest check-in'}
      </button>
      <p className="portal-dev">No account needed — get a token at the kiosk in one tap.</p>
    </div>
  );
}

/**
 * FR-01: a patient creates an account (e-mail or phone + password, optional date of birth and
 * priority category). Patients aged 60+ get priority automatically from the date of birth.
 */
function RegisterForm({ onCancel }) {
  const [form, setForm] = useState({ fullName: '', email: '', phone: '', password: '', confirm: '', dateOfBirth: '', disabled: false });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const nameRef = useRef(null);
  const ids = { name: useId(), email: useId(), phone: useId(), pw: useId(), confirm: useId(), dob: useId(), error: useId() };
  const set = (key) => (e) => setForm((f) => ({ ...f, [key]: e.target.type === 'checkbox' ? e.target.checked : e.target.value }));

  useEffect(() => {
    nameRef.current?.focus();
  }, []);

  function validate() {
    if (!form.fullName.trim()) return 'Enter your full name.';
    if (!form.email.trim() && !form.phone.trim()) return 'Enter an e-mail address or a phone number (or both).';
    if (form.password.length < 6) return 'The password needs at least 6 characters.';
    if (form.password !== form.confirm) return 'The two passwords do not match.';
    return null;
  }

  async function submit(e) {
    e.preventDefault();
    const problem = validate();
    if (problem) {
      setError(problem);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await api.register({
        fullName: form.fullName.trim(),
        email: form.email.trim() || undefined,
        phone: form.phone.trim() || undefined,
        password: form.password,
        dateOfBirth: form.dateOfBirth || undefined,
        priorityCategory: form.disabled ? 'DIFFERENTLY_ABLED' : undefined,
      });
      saveSession(res.token, res.user);
      window.location.assign('/');
    } catch (err) {
      setError(err?.status === 409 ? 'An account with this e-mail or phone already exists. Sign in instead.' : errorMessage(err));
      setBusy(false);
    }
  }

  return (
    <form className="portal-register" onSubmit={submit} noValidate aria-describedby={error ? ids.error : undefined}>
      <h3 className="portal-register-title">Create a patient account</h3>
      <div className="portal-field">
        <label className="portal-label" htmlFor={ids.name}>Full name</label>
        <input ref={nameRef} id={ids.name} className="portal-input" autoComplete="name" maxLength={100} value={form.fullName} onChange={set('fullName')} disabled={busy} />
      </div>
      <div className="portal-walkin-grid">
        <div className="portal-field">
          <label className="portal-label" htmlFor={ids.email}>E-mail</label>
          <input id={ids.email} className="portal-input" type="email" autoComplete="email" value={form.email} onChange={set('email')} disabled={busy} />
        </div>
        <div className="portal-field">
          <label className="portal-label" htmlFor={ids.phone}>Phone</label>
          <input id={ids.phone} className="portal-input" type="tel" inputMode="tel" autoComplete="tel" placeholder="03xx xxxxxxx" value={form.phone} onChange={set('phone')} disabled={busy} />
        </div>
      </div>
      <div className="portal-walkin-grid">
        <div className="portal-field">
          <label className="portal-label" htmlFor={ids.pw}>Password (6+ characters)</label>
          <input id={ids.pw} className="portal-input" type="password" autoComplete="new-password" value={form.password} onChange={set('password')} disabled={busy} />
        </div>
        <div className="portal-field">
          <label className="portal-label" htmlFor={ids.confirm}>Repeat password</label>
          <input id={ids.confirm} className="portal-input" type="password" autoComplete="new-password" value={form.confirm} onChange={set('confirm')} disabled={busy} />
        </div>
      </div>
      <div className="portal-field">
        <label className="portal-label" htmlFor={ids.dob}>Date of birth (optional — patients 60+ get priority)</label>
        <input id={ids.dob} className="portal-input" type="date" max={new Date().toISOString().slice(0, 10)} value={form.dateOfBirth} onChange={set('dateOfBirth')} disabled={busy} />
      </div>
      <label className="portal-check">
        <input type="checkbox" checked={form.disabled} onChange={set('disabled')} disabled={busy} />
        I am differently-abled (staff confirm priority at the counter)
      </label>
      {error && <p id={ids.error} className="portal-error" role="alert">{error}</p>}
      <button type="submit" className="portal-submit" disabled={busy} aria-busy={busy || undefined}>
        {busy && <span className="portal-submit-spinner" aria-hidden="true" />}
        {busy ? 'Creating account…' : 'Create account'}
      </button>
      <button type="button" className="portal-link-btn" onClick={onCancel} disabled={busy}>I already have an account — sign in</button>
    </form>
  );
}

/** Forgot password (UC-01, alternative flow A2): ask for a reset link by e-mail. */
function ForgotPasswordForm({ onCancel }) {
  const [email, setEmail] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [sent, setSent] = useState(null);
  const emailId = useId();

  async function submit(e) {
    e.preventDefault();
    if (!/^\S+@\S+\.\S+$/.test(email.trim())) {
      setError('Enter the e-mail address of your account.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      setSent(await api.forgotPassword(email.trim()));
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  if (sent) {
    return (
      <div className="portal-register" role="status">
        <p>If an account uses <strong>{email.trim()}</strong>, a link to choose a new password has been sent. It works for 30 minutes.</p>
        {sent.resetLink && (
          <p className="portal-dev">
            Development server (no e-mail configured): <a href={sent.resetLink}>open the reset link</a>
          </p>
        )}
        <button type="button" className="portal-link-btn" onClick={onCancel}>Back to sign in</button>
      </div>
    );
  }

  return (
    <form className="portal-register" onSubmit={submit} noValidate>
      <p>Enter your e-mail address and we will send you a link to choose a new password.</p>
      <div className="portal-field">
        <label className="portal-label" htmlFor={emailId}>E-mail</label>
        <input id={emailId} className="portal-input" type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} disabled={busy} />
      </div>
      {error && <p className="portal-error" role="alert">{error}</p>}
      <button type="submit" className="portal-submit" disabled={busy}>{busy ? 'Sending…' : 'Send reset link'}</button>
      <button type="button" className="portal-link-btn" onClick={onCancel} disabled={busy}>Back to sign in</button>
    </form>
  );
}

function LoginForm({ portal, returnTo }) {
  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const idRef = useRef(null);
  const headingId = useId();
  const idId = useId();
  const pwId = useId();
  const errorId = useId();
  const devAccount = DEV_ACCOUNTS[portal.id];
  const [registering, setRegistering] = useState(false);
  const [forgot, setForgot] = useState(false);

  useEffect(() => {
    idRef.current?.focus();
  }, []);

  async function submit(e) {
    e.preventDefault();
    if (!identifier.trim() || !password) {
      setError('Enter your username, email or phone and your password.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await api.login(identifier.trim(), password, portal.apiPortal);
      if (!res?.token || !res?.user) throw new Error('Unexpected response from the server.');
      const section = saveSession(res.token, res.user);
      // Full page load into the account's section: the requested page if it is one of that
      // section's screens, else the section's landing page.
      const from = returnTo ? safeReturnPath(returnTo) : null;
      window.location.assign(destinationAfterLogin(section, from));
    } catch (err) {
      setError(err?.status === 401 ? 'Incorrect username/email/phone or password.' : errorMessage(err));
      setPassword('');
      setBusy(false);
    }
  }

  return (
    <section className="portal-form-view portal-form-view--inline" aria-labelledby={headingId}>
      <h2 id={headingId} className="sr-only">{portal.title}</h2>
      {forgot && <ForgotPasswordForm onCancel={() => setForgot(false)} />}
      {registering && <RegisterForm onCancel={() => setRegistering(false)} />}
      {!forgot && !registering && (
      <form onSubmit={submit} noValidate aria-describedby={error ? errorId : undefined}>
        <div className="portal-field">
          <label className="portal-label" htmlFor={idId}>
            {portal.id === 'patient' ? 'Phone or email' : 'Username, email or phone'}
          </label>
          <input
            ref={idRef}
            id={idId}
            className="portal-input"
            type="text"
            inputMode="email"
            autoComplete="username"
            value={identifier}
            onChange={(e) => setIdentifier(e.target.value)}
            disabled={busy}
            aria-invalid={error && !identifier.trim() ? 'true' : undefined}
          />
        </div>
        <div className="portal-field">
          <label className="portal-label" htmlFor={pwId}>Password</label>
          <div className="portal-password">
            <input
              id={pwId}
              className="portal-input"
              type={showPassword ? 'text' : 'password'}
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              disabled={busy}
              aria-invalid={error && !password ? 'true' : undefined}
            />
            <button
              type="button"
              className="portal-password-toggle"
              onClick={() => setShowPassword((v) => !v)}
              aria-pressed={showPassword}
              aria-label={showPassword ? 'Hide password' : 'Show password'}
            >
              {showPassword ? 'Hide' : 'Show'}
            </button>
          </div>
        </div>

        {error && (
          <p id={errorId} className="portal-error" role="alert">
            {error}
          </p>
        )}

        <button type="submit" className="portal-submit" disabled={busy} aria-busy={busy || undefined}>
          {busy && <span className="portal-submit-spinner" aria-hidden="true" />}
          {busy ? 'Signing in…' : 'Sign in'}
        </button>
        <button type="button" className="portal-link-btn" onClick={() => { setForgot(true); setError(null); }} disabled={busy}>
          Forgot password?
        </button>
        {portal.id === 'patient' && (
          <button type="button" className="portal-link-btn" onClick={() => { setRegistering(true); setError(null); }} disabled={busy}>
            New patient? Create an account
          </button>
        )}
      </form>
      )}

      {portal.id === 'patient' && !registering && !forgot && <WalkInCheckIn disabled={busy} />}

      {devAccount && !registering && !forgot && (
        <p className="portal-dev">
          Development seed account:{' '}
          <button
            type="button"
            className="portal-dev-fill"
            onClick={() => { setIdentifier(devAccount.identifier); setPassword(devAccount.password); setError(null); }}
          >
            Fill {devAccount.identifier}
          </button>
        </p>
      )}
    </section>
  );
}

/** Presentation switch for this browser (see @staff/utils/demoMode.js). */
function DemoToolsSwitch() {
  const [on, setOn] = useDemoTools();
  return (
    <label className="portal-demo-switch" title="Shows the patient load simulator (adds demo patients to a doctor's queue)">
      <input type="checkbox" checked={on} onChange={(e) => setOn(e.target.checked)} />
      <span>Demo tools for presentations: <strong>{on ? 'On' : 'Off'}</strong></span>
    </label>
  );
}

const ROLE_ICONS = { patient: Ticket, doctor: Stethoscope, staff: Users, 'branch-admin': Building2, 'hospital-admin': ShieldCheck };
const PILL_SPRING = { type: 'spring', stiffness: 420, damping: 34 };

function formatUptime(seconds) {
  if (!Number.isFinite(seconds)) return null;
  const m = Math.floor(seconds / 60);
  if (m < 1) return 'just started';
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  return h < 24 ? `${h} h ${m % 60} min` : `${Math.floor(h / 24)} d ${h % 24} h`;
}

/** Live status of the running system for the brand panel (real numbers only; offline says so). */
function useSystemStatus() {
  const [status, setStatus] = useState({ state: 'loading' });
  useEffect(() => {
    let alive = true;
    async function load() {
      try {
        const [health, board] = await Promise.all([
          fetch(`${API_URL}/api/health`).then((r) => r.json()),
          fetch(`${API_URL}/api/display`).then((r) => (r.ok ? r.json() : null)).catch(() => null),
        ]);
        if (!alive) return;
        const rooms = (board?.servicePoints || []).filter((sp) => sp.type === 'OPD');
        setStatus({
          state: health?.status === 'ok' ? 'online' : 'degraded',
          uptime: formatUptime(health?.uptimeSeconds),
          aiModel: health?.ai ? health.aiActiveModel : null,
          branches: board?.branches?.length ?? null,
          branchName: board?.branch?.name ?? null,
          rooms: rooms.length,
          waiting: rooms.reduce((n, r) => n + (r.waiting || 0), 0),
        });
      } catch {
        if (alive) setStatus({ state: 'offline' });
      }
    }
    load();
    const t = setInterval(load, 20000);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, []);
  return status;
}

function LoginAside() {
  const s = useSystemStatus();
  return (
    <aside className="portal-aside" aria-label="Smart OPD system status">
      <SmartOpdAnimatedLogo size={52} showLive className="portal-aside-logo" />

      <div className="portal-aside-copy">
        <h2>Every OPD queue, live, in one place.</h2>
        <p>Patients follow their token from home. Doctors call the next patient with one tap. Administrators see every branch as it happens.</p>
      </div>

      <div className="portal-status" role="status" aria-live="polite">
        <div className={`portal-status-head is-${s.state}`}>
          <span className="portal-status-dot" aria-hidden="true" />
          {s.state === 'loading' && 'Checking the system…'}
          {s.state === 'online' && `System online${s.uptime ? ` for ${s.uptime}` : ''}`}
          {s.state === 'degraded' && 'Database unreachable — retrying'}
          {s.state === 'offline' && 'Server offline — retrying every 20 seconds'}
        </div>
        {s.state === 'online' && (
          <dl className="portal-status-grid">
            <div><dt><Activity size={15} aria-hidden="true" /> Waiting now</dt><dd>{s.waiting}<small> at {s.branchName}</small></dd></div>
            <div><dt><ClipboardList size={15} aria-hidden="true" /> OPD rooms</dt><dd>{s.rooms}<small> in {s.branches} branches</small></dd></div>
            <div className="is-wide"><dt><BrainCircuit size={15} aria-hidden="true" /> Wait prediction</dt><dd className="is-ai">{s.aiModel ? `Random Forest ${s.aiModel}` : 'Formula (AI service offline)'}</dd></div>
          </dl>
        )}
      </div>

      <Link to="/welcome" className="portal-aside-back">About Smart OPD</Link>
    </aside>
  );
}

/** The five roles; hovering or choosing one moves the shared highlight, choosing opens its form. */
function RoleStack({ selected, onSelect, returnTo }) {
  const [hovered, setHovered] = useState(null);
  const reduce = useReducedMotion();
  const pillOn = hovered || selected?.id || null;
  return (
    <div className="role-stack" role="list" aria-label="Login options" onMouseLeave={() => setHovered(null)}>
      {LOGIN_PORTALS.map((portal) => {
        const Icon = ROLE_ICONS[portal.id] || Ticket;
        const open = selected?.id === portal.id;
        return (
          <div key={portal.id} role="listitem" className={`role-item${open ? ' is-open' : ''}${portal.featured ? ' is-featured' : ''}`}>
            <button
              type="button"
              className="role-row"
              aria-expanded={open}
              aria-controls={`role-form-${portal.id}`}
              onMouseEnter={() => setHovered(portal.id)}
              onFocus={() => setHovered(portal.id)}
              onClick={() => onSelect(open ? null : portal)}
            >
              {pillOn === portal.id && (
                <motion.span layoutId="activeRolePill" className="role-pill" transition={reduce ? { duration: 0 } : PILL_SPRING} aria-hidden="true" />
              )}
              <span className="role-icon" aria-hidden="true"><Icon size={22} strokeWidth={1.8} /></span>
              <span className="role-text">
                <span className="role-title">{portal.title}</span>
                <span className="role-sub">{portal.subtitle}</span>
              </span>
              <motion.span className="role-go" aria-hidden="true" animate={{ rotate: open ? 90 : 0 }} transition={PILL_SPRING}>
                <ChevronRight size={18} />
              </motion.span>
            </button>
            <AnimatePresence initial={false}>
              {open && (
                <motion.div
                  id={`role-form-${portal.id}`}
                  className="role-form"
                  initial={reduce ? false : { height: 0, opacity: 0 }}
                  animate={{ height: 'auto', opacity: 1 }}
                  exit={reduce ? { opacity: 0 } : { height: 0, opacity: 0 }}
                  transition={{ type: 'spring', stiffness: 300, damping: 32 }}
                >
                  <div className="role-form-inner">
                    <LoginForm key={portal.id} portal={portal} returnTo={returnTo} />
                  </div>
                </motion.div>
              )}
            </AnimatePresence>
          </div>
        );
      })}
    </div>
  );
}

export default function UnifiedLoginPage() {
  const location = useLocation();
  const [params, setParams] = useSearchParams();
  const selected = portalById(params.get('portal'));
  const returnTo = location.state?.from;

  const choose = (portal) => setParams(portal ? { portal: portal.id } : {}, { state: location.state, replace: true });

  return (
    <main className="portal-page portal-page--split">
      <LoginAside />
      <div className="portal-main">
        <ThemeToggle className="portal-theme" />
        <div className="portal-shell portal-shell--roles">
          <header className="portal-header">
            <p className="portal-welcome">Sign in</p>
            <p className="portal-lead">Choose how you use Smart OPD. Patients can get a token without a password.</p>
          </header>
          <RoleStack selected={selected} onSelect={choose} returnTo={returnTo} />
          <p className="portal-footnote">Your role is verified when you sign in.</p>
          <DemoToolsSwitch />
        </div>
      </div>
      <SmartOPDAssistant placement="public" />
    </main>
  );
}
