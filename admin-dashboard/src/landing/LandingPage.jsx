// Public product page (/ when signed out, and /welcome): what Smart OPD does, shown with the
// real system — a token-board demo in the hero, live rooms from GET /api/display, the patient
// journey, a screen for each role, how waits are predicted and how branches are compared.
// The hero board is the page's one automatic animation; everything else moves on user action.
import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import TokenFlap from '@staff/components/TokenFlap.jsx';
import ThemeToggle from '../components/ThemeToggle.jsx';
import { API_URL } from '../api/client.js';
import { haversineKm } from '../patient/geo.js';
import './landing.css';

const DEMO = { room: 'Room 1', doctor: 'Dr. Ahmed Raza', first: 13, mine: 17, consult: 4 };
const STEP_MS = 3400;

/** One frame of the hero demo: the board serves 13 → 17 while the patient's ticket counts down. */
export function heroFrame(step) {
  const span = DEMO.mine - DEMO.first + 1;
  const serving = DEMO.first + (((step % span) + span) % span);
  const ahead = Math.max(0, DEMO.mine - serving - 1);
  const called = serving === DEMO.mine;
  return {
    serving: `OPD-${String(serving).padStart(3, '0')}`,
    mine: `OPD-${String(DEMO.mine).padStart(3, '0')}`,
    ahead,
    called,
    minutes: called ? 0 : ahead * DEMO.consult + 2,
  };
}

const BRANCHES = [
  { name: 'Model Town', lat: 31.4834, lng: 74.3255 },
  { name: 'Gulberg', lat: 31.5204, lng: 74.3587 },
  { name: 'Johar Town', lat: 31.4697, lng: 74.2728 },
];

function usePrefersReducedMotion() {
  const [reduced, setReduced] = useState(() => {
    try {
      return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    } catch {
      return false;
    }
  });
  useEffect(() => {
    const mq = window.matchMedia?.('(prefers-reduced-motion: reduce)');
    if (!mq) return undefined;
    const on = () => setReduced(mq.matches);
    mq.addEventListener?.('change', on);
    return () => mq.removeEventListener?.('change', on);
  }, []);
  return reduced;
}

function Logo() {
  return (
    <span className="lp-logo">
      <span className="lp-logo-mark" aria-hidden="true">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round">
          <path d="M12 6v12M6 12h12" />
        </svg>
      </span>
      Smart OPD
    </span>
  );
}

/** The hero's token board and the patient's ticket, advancing every few seconds. */
function HeroBoard() {
  const reduced = usePrefersReducedMotion();
  const [step, setStep] = useState(0);
  useEffect(() => {
    if (reduced) return undefined;
    const timer = setInterval(() => {
      if (!document.hidden) setStep((s) => s + 1);
    }, STEP_MS);
    return () => clearInterval(timer);
  }, [reduced]);
  const f = heroFrame(step);

  return (
    <div className="lp-board-wrap">
      <figure className="lp-board" aria-label="Example: the waiting-hall token board">
        <figcaption className="lp-board-head">
          <span className="lp-live"><span className="lp-live-dot" aria-hidden="true" /> Now serving</span>
          <span>{DEMO.room}</span>
        </figcaption>
        <TokenFlap value={f.serving} className="lp-board-number" label={`Now serving ${f.serving}`} />
        <p className="lp-board-doctor">{DEMO.doctor}, General Medicine</p>
      </figure>

      <div className={`lp-ticket${f.called ? ' is-called' : ''}`} aria-live="polite">
        <div className="lp-ticket-main">
          <span className="lp-ticket-label">Your token</span>
          <TokenFlap value={f.mine} quiet className="lp-ticket-number" />
        </div>
        <div className="lp-ticket-stub">
          {f.called ? (
            <>
              <strong>It’s your turn</strong>
              <span>Please go to {DEMO.room}</span>
            </>
          ) : (
            <>
              <strong>{f.ahead === 0 ? 'You’re next' : `${f.ahead} ahead of you`}</strong>
              <span>About {f.minutes} min, predicted for this doctor</span>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

/** Live rooms of one branch from the public waiting-room feed (token numbers only). */
function LiveRooms() {
  const [data, setData] = useState(null);
  useEffect(() => {
    let alive = true;
    const load = () =>
      fetch(`${API_URL}/api/display`)
        .then((r) => (r.ok ? r.json() : null))
        .then((j) => alive && j && setData(j))
        .catch(() => {});
    load();
    const t = setInterval(load, 15000);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, []);
  const rooms = (data?.servicePoints || []).filter((s) => s.type === 'OPD').slice(0, 6);
  if (!rooms.length) return null;
  const waiting = (data.servicePoints || []).reduce((n, s) => n + (s.waiting || 0), 0);
  return (
    <section className="lp-section lp-live-rooms" aria-labelledby="lp-live-title">
      <div className="lp-section-head">
        <h2 id="lp-live-title">Live from {data.branch?.name} right now</h2>
        <p>
          {waiting === 0 ? 'No one is waiting at the moment.' : `${waiting} patient${waiting === 1 ? '' : 's'} waiting across the branch.`}{' '}
          These numbers come straight from the running system.
        </p>
      </div>
      <ul className="lp-rooms">
        {rooms.map((r) => (
          <li key={r.id} className="lp-room">
            <div className="lp-room-head">
              <strong>{r.name}</strong>
              <span>{r.departmentName?.replace(/ OPD$/, '')}</span>
            </div>
            <span className="lp-room-doctor">{r.doctorName || 'No doctor today'}</span>
            <div className="lp-room-now">
              {r.nowServing ? <TokenFlap value={r.nowServing.displayNumber} quiet /> : <span className="lp-room-idle">Waiting for the next patient</span>}
            </div>
            <span className="lp-room-meta">
              {r.waiting} waiting{r.estimatedWaitMinutes != null ? `, about ${Math.round(r.estimatedWaitMinutes)} min` : ''}
            </span>
          </li>
        ))}
      </ul>
      <Link className="lp-btn lp-btn--ghost" to="/display">Open the full waiting-room board</Link>
    </section>
  );
}

const STEPS = [
  {
    title: 'Get a token from your phone or the kiosk',
    text: 'Choose the branch, department and doctor. You see each doctor’s queue and predicted wait before you join.',
  },
  {
    title: 'Watch your place move',
    text: 'Your token pass updates live: patients ahead, the doctor’s pace and a fresh estimate whenever the queue changes.',
  },
  {
    title: 'Walk in when you’re called',
    text: 'The board and your phone show “Now serving”. Lab and pharmacy tokens for the same visit follow automatically.',
  },
];

const ROLES = {
  patient: {
    tab: 'Patients',
    title: 'A token in your pocket',
    points: [
      'Book a walk-in token or an appointment slot',
      'Live position and a predicted wait for your doctor',
      'A faster branch suggested when your queue is busy',
      'Reminders, visit history and feedback',
    ],
  },
  staff: {
    tab: 'Doctors and staff',
    title: 'One button to call the next patient',
    points: [
      'Call, start, skip, recall and complete in one place',
      'Send the patient to lab or pharmacy with a linked token',
      'Priority for emergencies, seniors and differently-abled patients',
      'Every action is logged for the audit trail',
    ],
  },
  admin: {
    tab: 'Hospital administrators',
    title: 'The whole OPD on one screen',
    points: [
      'Live waiting, waits and congestion per branch and department',
      'Hourly forecasts of busy periods with staffing advice',
      'Reports with CSV export and patient feedback',
      'Model retraining with a scorecard against the baseline',
    ],
  },
};

function RoleMock({ role }) {
  if (role === 'patient') {
    return (
      <div className="lp-mock lp-mock--patient" aria-hidden="true">
        <span className="lp-mock-label">Your token</span>
        <TokenFlap value="OPD-021" quiet className="lp-mock-number" />
        <div className="lp-mock-bar"><span style={{ width: '70%' }} /></div>
        <div className="lp-mock-row"><span>Patients ahead</span><strong>2</strong></div>
        <div className="lp-mock-row"><span>Predicted wait</span><strong>8–14 min</strong></div>
      </div>
    );
  }
  if (role === 'staff') {
    return (
      <div className="lp-mock lp-mock--staff" aria-hidden="true">
        <span className="lp-mock-label">Room 3, Cardiology</span>
        <TokenFlap value="OPD-008" quiet className="lp-mock-number" />
        <div className="lp-mock-actions"><span className="is-primary">Call next</span><span>Refer to pharmacy</span><span>Skip</span></div>
        <div className="lp-mock-row"><span>Next: OPD-009</span><strong>Senior</strong></div>
      </div>
    );
  }
  return (
    <div className="lp-mock lp-mock--admin" aria-hidden="true">
      <span className="lp-mock-label">Today at a glance</span>
      <div className="lp-mock-kpis">
        <div><strong>42</strong><span>waiting</span></div>
        <div><strong>11 min</strong><span>average wait</span></div>
        <div><strong>28</strong><span>doctors on duty</span></div>
      </div>
      <div className="lp-mock-bars">
        {[30, 52, 78, 95, 70, 48, 36].map((h, i) => <span key={i} style={{ height: `${h}%` }} className={h > 90 ? 'is-peak' : ''} />)}
      </div>
    </div>
  );
}

function Roles() {
  const [role, setRole] = useState('patient');
  const r = ROLES[role];
  return (
    <section className="lp-section" aria-labelledby="lp-roles-title">
      <div className="lp-section-head">
        <h2 id="lp-roles-title">One system, a screen for everyone</h2>
        <p>Patients, doctors, lab and pharmacy staff and administrators sign in at the same address and each get their own screen.</p>
      </div>
      <div className="lp-tabs" role="tablist" aria-label="Who uses Smart OPD">
        {Object.entries(ROLES).map(([key, v]) => (
          <button
            key={key}
            type="button"
            role="tab"
            id={`lp-tab-${key}`}
            aria-selected={role === key}
            aria-controls="lp-role-panel"
            className={`lp-tab${role === key ? ' is-on' : ''}`}
            onClick={() => setRole(key)}
          >
            {v.tab}
          </button>
        ))}
      </div>
      <div className="lp-role" id="lp-role-panel" role="tabpanel" aria-labelledby={`lp-tab-${role}`} key={role}>
        <div className="lp-role-text">
          <h3>{r.title}</h3>
          <ul>{r.points.map((p) => <li key={p}>{p}</li>)}</ul>
        </div>
        <RoleMock role={role} />
      </div>
    </section>
  );
}

function BranchMap() {
  // The three branches placed by their real coordinates, with haversine distances. Model Town is
  // drawn busy and the suggested move (the shorter queue) is the solid line.
  const pts = useMemo(() => {
    const lats = BRANCHES.map((b) => b.lat);
    const lngs = BRANCHES.map((b) => b.lng);
    const [minLat, maxLat, minLng, maxLng] = [Math.min(...lats), Math.max(...lats), Math.min(...lngs), Math.max(...lngs)];
    return BRANCHES.map((b) => ({
      ...b,
      x: 70 + ((b.lng - minLng) / (maxLng - minLng)) * 300,
      y: 50 + ((maxLat - b.lat) / (maxLat - minLat)) * 170,
    }));
  }, []);
  const pairs = [[0, 1, true], [0, 2, false], [1, 2, false]];
  return (
    <figure className="lp-map-panel">
      <svg className="lp-map" viewBox="0 0 440 290" role="img" aria-label="Model Town is busy; Gulberg, 5 km away, has the shorter queue">
        {pairs.map(([a, b, suggested]) => {
          const A = pts[a];
          const B = pts[b];
          const km = haversineKm(A, B);
          return (
            <g key={`${a}-${b}`}>
              <line x1={A.x} y1={A.y} x2={B.x} y2={B.y} className={suggested ? 'lp-map-line is-suggested' : 'lp-map-line'} />
              <text x={(A.x + B.x) / 2 + 10} y={(A.y + B.y) / 2 + 4} className="lp-map-km">{km.toFixed(1)} km</text>
            </g>
          );
        })}
        {pts.map((p, i) => (
          <g key={p.name}>
            {i === 0 && <circle cx={p.x} cy={p.y} r="22" className="lp-map-halo" />}
            <circle cx={p.x} cy={p.y} r={i === 0 ? 11 : 9} className={i === 0 ? 'lp-map-dot is-busy' : 'lp-map-dot'} />
            <text x={p.x} y={p.y + (i === 1 ? -20 : 32)} className="lp-map-name" textAnchor="middle">{p.name}</text>
          </g>
        ))}
      </svg>
      <figcaption className="lp-map-legend">
        <span><i className="is-busy" /> Busy queue</span>
        <span><i /> Shorter wait</span>
        <span><i className="is-line" /> Suggested switch</span>
      </figcaption>
    </figure>
  );
}

export default function LandingPage() {
  useEffect(() => {
    document.title = 'Smart OPD — digital queues for hospital OPDs';
  }, []);

  return (
    <div className="lp">
      <a className="lp-skip" href="#lp-main">Skip to content</a>
      <header className="lp-nav">
        <Link to="/welcome" className="lp-nav-brand" aria-label="Smart OPD home"><Logo /></Link>
        <nav className="lp-nav-links" aria-label="Page sections">
          <a href="#how">How it works</a>
          <a href="#roles">Who it’s for</a>
          <a href="#ai">Wait prediction</a>
          <Link to="/display">Waiting-room board</Link>
        </nav>
        <div className="lp-nav-actions">
          <ThemeToggle className="lp-theme" />
          <Link className="lp-btn lp-btn--quiet" to="/login">Sign in</Link>
          <Link className="lp-btn lp-btn--signal" to="/login?portal=patient">Get a token</Link>
        </div>
      </header>

      <main id="lp-main">
        <section className="lp-hero" aria-labelledby="lp-hero-title">
          <div className="lp-hero-copy">
            <h1 id="lp-hero-title">Wait at home, not in the hallway.</h1>
            <p className="lp-hero-lead">
              Smart OPD gives every patient a live digital token, predicts the wait for their own doctor and
              points them to the branch with the shortest queue. Doctors call the next patient with one tap.
            </p>
            <div className="lp-hero-actions">
              <Link className="lp-btn lp-btn--signal lp-btn--lg" to="/login?portal=patient">Get a token</Link>
              <Link className="lp-btn lp-btn--outline lp-btn--lg" to="/login">Sign in as staff</Link>
            </div>
            <p className="lp-hero-note">Three Lahore branches, 28 doctors and lab and pharmacy counters in one live system.</p>
          </div>
          <HeroBoard />
        </section>

        <LiveRooms />

        <section className="lp-section" id="how" aria-labelledby="lp-how-title">
          <div className="lp-section-head">
            <h2 id="lp-how-title">From the front door to the doctor in three steps</h2>
          </div>
          <ol className="lp-steps">
            {STEPS.map((s, i) => (
              <li key={s.title} className="lp-step">
                <span className="lp-step-num" aria-hidden="true">{i + 1}</span>
                <h3>{s.title}</h3>
                <p>{s.text}</p>
              </li>
            ))}
          </ol>
        </section>

        <div id="roles"><Roles /></div>

        <section className="lp-section lp-split" id="ai" aria-labelledby="lp-ai-title">
          <div>
            <h2 id="lp-ai-title">Estimates you can check</h2>
            <p>
              A Random Forest model learns each doctor’s pace from past consultations, the queue in front of you,
              interruptions and the time of day. A new model goes live only if it beats the simple formula on recent
              patients, and the system falls back to the formula on its own if the model is unavailable.
            </p>
            <div className="lp-explain" aria-label="Example breakdown of one estimate">
              <div><span>Patients ahead</span><strong>3</strong></div>
              <div><span>Doctor’s average consultation</span><strong>6.8 min</strong></div>
              <div><span>Simple formula</span><strong>20 min</strong></div>
              <div><span>Model adjustment for today</span><strong>+6 min</strong></div>
              <div className="is-total"><span>Your estimate</span><strong>21–31 min</strong></div>
            </div>
            <p className="lp-small">Patients can open this breakdown on their own token pass.</p>
          </div>
          <div>
            <h2>The right branch, not just the nearest</h2>
            <p>
              When a queue gets busy, branches with the same specialty are scored by predicted wait, distance and
              congestion. The patient decides whether to switch; a token never moves on its own.
            </p>
            <BranchMap />
          </div>
        </section>

        <section className="lp-cta" aria-labelledby="lp-cta-title">
          <h2 id="lp-cta-title">See it running</h2>
          <p>Open the live waiting-room board, take a token as a patient, then call it from the doctor’s screen.</p>
          <div className="lp-hero-actions">
            <Link className="lp-btn lp-btn--signal lp-btn--lg" to="/login?portal=patient">Get a token</Link>
            <Link className="lp-btn lp-btn--outline lp-btn--lg" to="/display">Waiting-room board</Link>
          </div>
        </section>
      </main>

      <footer className="lp-footer">
        <Logo />
        <p>Smart digital queue management for hospital OPDs, with AI wait prediction and branch recommendation.</p>
        <nav aria-label="Footer">
          <Link to="/login">Sign in</Link>
          <Link to="/display">Waiting-room board</Link>
        </nav>
      </footer>
    </div>
  );
}
