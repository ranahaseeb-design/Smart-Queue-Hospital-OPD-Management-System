// Live digital token pass (FR-04, FR-05, FR-06, FR-07). Live via the socket room token:<id> and
// the patient's user room, with a 4 s polling fallback, so "Call next" in the doctor's room shows
// here at once: "NOW SERVING — Proceed to Room 1" with a pulse and an optional chime.
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { usePatient } from './PatientContext.jsx';
import { errorText, papi } from './patientApi.js';
import { AREAS } from './geo.js';
import { explainLines } from './explain.js';
import { chimeEnabled, playChime, setChimeEnabled } from './chime.js';
import { alertsPermission, enableAlerts } from './browserAlerts.js';
import TokenFlap from '@staff/components/TokenFlap.jsx';
import { motion, useReducedMotion } from 'framer-motion';
import { QRCodeSVG } from 'qrcode.react';
import ProgressRing from '../components/ProgressRing.jsx';
import { waitRange } from '../utils/format.js';
import LiveToken from '@staff/components/LiveToken.jsx';

const POLL_MS = 4000;
const ACTIVE = ['WAITING', 'CALLED', 'IN_SERVICE'];

export function priorityTag(token) {
  if (!token) return { label: 'Standard', tone: 'slate' };
  if (token.priorityLevel >= 2) return { label: 'Urgent', tone: 'red' };
  if (token.priorityLevel === 1) return { label: 'Senior / Priority', tone: 'amber' };
  if (token.appointmentId) return { label: 'Appointment', tone: 'blue' };
  return { label: 'Standard', tone: 'slate' };
}

/** Status banner text for each token status. */
export function statusBanner(token) {
  const room = token?.servicePoint?.name || 'the consultation room';
  switch (token?.status) {
    case 'WAITING':
      return { tone: 'wait', title: 'Waiting', text: token.patientsAhead === 0 ? 'You are next' : `${token.patientsAhead} patient${token.patientsAhead === 1 ? '' : 's'} ahead of you` };
    case 'CALLED':
      return { tone: 'called', title: `NOW SERVING — Proceed to ${room}`, text: 'Please go to the room now.' };
    case 'IN_SERVICE':
      return { tone: 'service', title: 'In consultation', text: `With ${token.doctor?.fullName || 'the doctor'} in ${room}` };
    case 'COMPLETED':
      return { tone: 'done', title: 'Consultation completed', text: 'Thank you for visiting.' };
    case 'SKIPPED':
      return { tone: 'skipped', title: 'Missed your turn', text: 'You were called but not present. Please tell the reception desk — staff can recall your token.' };
    case 'CANCELLED':
      return { tone: 'muted', title: 'Token cancelled', text: 'This token is no longer in the queue.' };
    case 'TRANSFERRED':
      return { tone: 'muted', title: 'Token transferred', text: 'Staff moved you to another queue — see your active tokens.' };
    case 'NO_SHOW':
      return { tone: 'muted', title: 'Marked as no-show', text: 'Please contact the reception desk.' };
    default:
      return { tone: 'muted', title: token?.status || '', text: '' };
  }
}

/** Journey: 1 Registration → 2 OPD consultation → 3 Lab / Pharmacy → 4 Completed. */
export function journeySteps(token) {
  const linked = token?.linkedTokens || [];
  const opdDone = token?.status === 'COMPLETED';
  const opdActive = ACTIVE.includes(token?.status);
  const linkedOpen = linked.filter((t) => ACTIVE.includes(t.status));
  const linkedDone = linked.length > 0 && linkedOpen.length === 0;
  const lab = linked.length
    ? {
      state: linkedOpen.length ? 'active' : 'done',
      detail: linked
        .map((t) => `${t.queueType === 'LAB' ? 'Lab' : 'Pharmacy'} ${t.displayNumber} — ${t.status === 'WAITING' ? `${t.patientsAhead} ahead${t.estimate ? ` · ${waitRange(t.estimate.minutes)}` : ''}` : t.status.replace('_', ' ').toLowerCase()}`)
        .join(' · '),
    }
    : { state: opdDone ? 'skipped' : 'pending', detail: opdDone ? 'Not required' : 'If the doctor orders tests or medicines' };
  const finished = opdDone && (linked.length === 0 || linkedDone);
  return [
    { key: 'reg', label: 'Registration', state: 'done', detail: `Token ${token?.displayNumber || ''}` },
    { key: 'opd', label: 'OPD consultation', state: opdDone ? 'done' : opdActive ? 'active' : 'pending', detail: token?.doctor?.fullName || '' },
    { key: 'lab', label: 'Lab / Pharmacy', ...lab },
    { key: 'done', label: 'Completed', state: finished ? 'done' : 'pending', detail: finished ? 'Visit finished' : '' },
  ];
}

/** "How was this estimated?" — the inputs behind the estimate (FR-06 transparency). */
function ExplainEstimate({ estimate }) {
  const ex = explainLines(estimate);
  if (!ex) return null;
  return (
    <details className="pt-explain">
      <summary>How was this estimate calculated?</summary>
      <p className="pt-small">{ex.headline}</p>
      <dl className="pt-explain-list">
        {ex.lines.map((l) => (
          <div key={l.label}><dt>{l.label}</dt><dd>{l.value}</dd></div>
        ))}
        <div className="is-total"><dt>Your estimate</dt><dd>{ex.range}</dd></div>
      </dl>
      {ex.note && <p className="pt-muted pt-small">{ex.note}</p>}
      <p className="pt-muted pt-small">The range is ±20 % (at least ±5 min) and updates whenever the queue moves.</p>
    </details>
  );
}

/**
 * FR-09: compare doctors of the same specialty in every branch (GET /recommendations) and move this
 * token there — only when the patient presses "Switch my token here" (POST /tokens/:id/switch).
 */
function CompareAndSwitch({ token, onSwitched }) {
  const { selection } = usePatient();
  const [state, setState] = useState({ status: 'idle', items: [], error: null });
  const [switching, setSwitching] = useState(null);
  const area = AREAS.find((a) => a.id === selection.areaId) || null;
  const current = token.estimate?.minutes ?? null;

  async function compare() {
    setState({ status: 'loading', items: [], error: null });
    try {
      const res = await papi.recommendations({
        specialty: token.doctor.specialty,
        lat: area?.lat,
        lng: area?.lng,
        excludeDoctorId: token.doctor.id,
      });
      const items = (res.items || [])
        .filter((i) => i.predictedWaitMinutes != null && (current == null || i.predictedWaitMinutes < current))
        .slice(0, 3);
      setState({ status: 'done', items, error: null });
    } catch (err) {
      setState({ status: 'error', items: [], error: errorText(err) });
    }
  }

  async function switchTo(item) {
    if (!window.confirm(`Move your token to ${item.doctorName} at ${item.branchName}? Your place in the current queue (${token.displayNumber}) will be given up.`)) return;
    setSwitching(item.doctorId);
    try {
      const res = await papi.switchToken(token.id, item.doctorId);
      onSwitched(res.token);
    } catch (err) {
      setState((s) => ({ ...s, error: errorText(err) }));
      setSwitching(null);
    }
  }

  if (state.status === 'idle') {
    return (
      <button type="button" className="pt-btn pt-btn--ghost pt-btn--block" onClick={compare}>
        Compare faster options in other branches
      </button>
    );
  }
  return (
    <section className="pt-compare" aria-label="Faster options">
      <h3 className="pt-compare-title">Faster options for {token.doctor.specialty}</h3>
      {state.status === 'loading' && <div className="pt-skeleton pt-skeleton--rec" aria-label="Checking other branches" />}
      {state.status === 'done' && state.items.length === 0 && (
        <p className="pt-muted pt-small">Your current queue is already the quickest option right now.</p>
      )}
      {state.items.map((i) => (
        <div key={i.doctorId} className="pt-compare-row">
          <div>
            <strong>{i.branchName} · {i.doctorName}</strong>
            <span className="pt-muted pt-small">
              {waitRange(i.predictedWaitMinutes)} wait
              {current != null ? ` (about ${Math.round(current - i.predictedWaitMinutes)} min sooner)` : ''}
              {i.distanceKm != null ? ` · ${i.distanceKm} km from ${area?.name}` : ''}
            </span>
          </div>
          <button type="button" className="pt-btn pt-btn--primary pt-btn--sm" disabled={Boolean(switching)} onClick={() => switchTo(i)}>
            {switching === i.doctorId ? 'Switching…' : 'Switch my token here'}
          </button>
        </div>
      ))}
      {state.error && <p className="pt-error" role="alert">{state.error}</p>}
      <p className="pt-muted pt-small">Your token never moves unless you press “Switch my token here”.</p>
    </section>
  );
}

export default function TokenPassPage() {
  const { id } = useParams();
  const navigate = useNavigate();
  const reduce = useReducedMotion();
  const tokenId = Number(id);
  const { live, onLive, watchRoom } = usePatient();
  const [token, setToken] = useState(null);
  const [error, setError] = useState(null);
  const [chime, setChime] = useState(() => chimeEnabled());
  const [alerts, setAlerts] = useState(() => alertsPermission());
  const [flash, setFlash] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const lastStatus = useRef(null);
  const startAhead = useRef(null); // patients ahead when this page first saw the token

  const load = useCallback(async () => {
    try {
      const t = await papi.token(tokenId);
      if (t.status === 'WAITING' && (startAhead.current === null || t.patientsAhead > startAhead.current)) {
        startAhead.current = t.patientsAhead;
      }
      setToken(t);
      setError(null);
      if (lastStatus.current && lastStatus.current !== t.status && t.status === 'CALLED') {
        setFlash(true);
        if (chimeEnabled()) playChime();
        setTimeout(() => setFlash(false), 6000);
      }
      lastStatus.current = t.status;
    } catch (err) {
      setError(errorText(err));
    }
  }, [tokenId]);

  useEffect(() => {
    load();
    const timer = setInterval(load, POLL_MS);
    return () => clearInterval(timer);
  }, [load]);

  // Live updates: our token room + linked tokens' rooms; any event about them triggers a refetch.
  useEffect(() => watchRoom(`token:${tokenId}`), [tokenId, watchRoom]);
  const linkedIds = (token?.linkedTokens || []).map((t) => t.id).join(',');
  useEffect(() => {
    const leaves = linkedIds ? linkedIds.split(',').map((lid) => watchRoom(`token:${lid}`)) : [];
    return () => leaves.forEach((leave) => leave());
  }, [linkedIds, watchRoom]);
  useEffect(() => onLive(() => load()), [onLive, load]);

  function toggleChime() {
    const next = !chime;
    setChime(next);
    setChimeEnabled(next);
    if (next) playChime();
  }

  async function cancel() {
    if (!window.confirm(`Cancel token ${token.displayNumber}? You will leave the queue.`)) return;
    setCancelling(true);
    try {
      setToken(await papi.cancelToken(tokenId));
    } catch (err) {
      setError(errorText(err));
    } finally {
      setCancelling(false);
    }
  }

  if (!token) {
    return (
      <div className="pt-pass-wrap">
        {error ? (
          <div className="pt-banner pt-banner--error" role="alert">
            {error} <Link className="pt-link" to="/">Back to booking</Link>
          </div>
        ) : (
          <div className="pt-pass pt-skeleton pt-skeleton--pass" aria-label="Loading your token" />
        )}
      </div>
    );
  }

  const banner = statusBanner(token);
  const tag = priorityTag(token);
  const est = token.estimate;
  const steps = journeySteps(token);
  // Share of the queue already passed since the pass was opened (next in line ≈ almost full).
  const total = (startAhead.current ?? token.patientsAhead ?? 0) + 1;
  // Ring: the share of the queue still in front of the patient (full when the pass opened).
  const progressLeft = token.status === 'WAITING' ? ((token.patientsAhead ?? 0) + 1) / total : 0;
  // QR on the pass: opens this live pass on another phone (staff can scan it at the desk).
  const passUrl = typeof window !== 'undefined' ? `${window.location.origin}/token/${token.id}` : `/token/${token.id}`;

  return (
    <div className="pt-pass-wrap">
      <div className="pt-pass-tools">
        <Link className="pt-link" to="/">← Book another token</Link>
        <div className="pt-pass-tools-right">
          <span className={`pt-live${live ? ' is-on' : ''}`} title={live ? 'Live updates connected' : 'Live channel reconnecting — refreshing every few seconds'}>
            <span className="pt-live-dot" aria-hidden="true" /> {live ? 'Live' : 'Polling'}
          </span>
          <button type="button" className={`pt-btn pt-btn--ghost pt-btn--sm${chime ? ' is-on' : ''}`} aria-pressed={chime} onClick={toggleChime}>
            {chime ? '🔔 Chime on' : '🔕 Chime off'}
          </button>
          {alerts === 'default' && (
            <button type="button" className="pt-btn pt-btn--ghost pt-btn--sm" onClick={async () => setAlerts(await enableAlerts())} title="Show a phone / desktop notification when it is your turn">
              Turn on alerts
            </button>
          )}
          {alerts === 'granted' && <span className="pt-muted pt-small">Alerts on</span>}
        </div>
      </div>

      <motion.article
        className={`pt-pass pt-pass--${banner.tone}${flash ? ' is-flash' : ''}`}
        aria-labelledby="pt-pass-number"
        initial={reduce ? false : { y: -36, opacity: 0, clipPath: 'inset(0 0 100% 0 round 20px)' }}
        animate={{ y: 0, opacity: 1, clipPath: 'inset(0 0 0% 0 round 20px)' }}
        transition={{ type: 'spring', stiffness: 160, damping: 22 }}
      >
        <header className="pt-pass-top">
          <div>
            <span className="pt-eyebrow">Smart OPD · Live token pass</span>
            <p className="pt-pass-branch">{token.branch?.name}</p>
          </div>
          <span className={`pt-badge pt-badge--${tag.tone}`}>{tag.label}</span>
        </header>

        <p id="pt-pass-number" className="pt-pass-number"><TokenFlap value={token.displayNumber} serving={token.status === 'CALLED' || token.status === 'IN_SERVICE'} label={`Token ${token.displayNumber}`} /></p>
        <p className="pt-pass-where">
          {token.servicePoint?.name} · {token.doctor?.fullName || token.queueType}
        </p>

        <div className={`pt-status pt-status--${banner.tone}`} role="status" aria-live="assertive">
          <strong>{banner.title}</strong>
          {banner.text && <span>{banner.text}</span>}
        </div>

        <div className="pt-perforation" aria-hidden="true" />

        {token.status === 'WAITING' && (
          <>
            <div className="pt-pass-metrics">
              <ProgressRing
                value={progressLeft}
                size={112}
                stroke={9}
                label={`${token.patientsAhead} patients ahead of you`}
              >
                <strong>{token.patientsAhead}</strong>
                <small>ahead</small>
              </ProgressRing>
              <div>
                <span className="pt-eyebrow">Estimated wait</span>
                <p className="pt-metric">
                  {est ? `${est.low}–${est.high}` : '—'}
                  <small> min</small>
                </p>
              </div>
            </div>
            {token.nowServing && <p className="pt-muted pt-small">Now serving in this room: <LiveToken value={token.nowServing.displayNumber} className="pt-now-token" /></p>}
            <ExplainEstimate estimate={est} />
          </>
        )}

        <ol className="pt-journey" aria-label="Visit journey">
          {steps.map((s, i) => (
            <li key={s.key} className={`pt-journey-step is-${s.state}`}>
              <span className="pt-journey-dot" aria-hidden="true">{s.state === 'done' ? '✓' : i + 1}</span>
              <span className="pt-journey-text">
                <strong>{i + 1}. {s.label}</strong>
                {s.detail && <span className="pt-muted pt-small">{s.detail}</span>}
              </span>
            </li>
          ))}
        </ol>

        {token.status === 'WAITING' && token.queueType === 'OPD' && token.doctor && (
          <CompareAndSwitch
            token={token}
            onSwitched={(next) => {
              startAhead.current = null;
              lastStatus.current = null;
              navigate(`/token/${next.id}`, { replace: true });
            }}
          />
        )}

        <div className="pt-pass-qr">
          <QRCodeSVG value={passUrl} size={92} level="M" bgColor="transparent" fgColor="currentColor" title={`QR code for token ${token.displayNumber}`} />
          <div>
            <strong>Scan to follow this token</strong>
            <span className="pt-muted pt-small">Opens this live pass on another phone, or show it at the desk.</span>
          </div>
        </div>

        {token.status === 'WAITING' && (
          <button type="button" className="pt-btn pt-btn--danger-ghost pt-btn--block" onClick={cancel} disabled={cancelling}>
            {cancelling ? 'Cancelling…' : 'Cancel token'}
          </button>
        )}
      </motion.article>
      {error && <p className="pt-error" role="alert">{error}</p>}
    </div>
  );
}
