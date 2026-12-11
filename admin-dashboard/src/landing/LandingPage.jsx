// Public product page (/ when signed out, and /welcome). Built from the running system:
// - Live OPD Command Preview: a demo board + boarding-pass ticket; "Simulate doctor calling next
//   patient" flips the token, advances the queue ring, recalculates the wait and slides in the
//   notification the patient would get (clearly marked as a demo; nothing is sent).
// - Live six-room grid and branch routing from the public waiting-room feed (GET /api/display).
// - Role switcher with a shared highlight (layoutId "activePill").
import AppLogo from '@staff/components/AppLogo.jsx';
import SmartOpdAnimatedLogo from '@staff/components/SmartOpdAnimatedLogo.jsx';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { AnimatePresence, motion, useInView, useReducedMotion, useScroll, useSpring } from 'framer-motion';
import { ArrowRight, BellRing, BrainCircuit, Building2, CheckCircle2, MapPin, MonitorPlay, Navigation, RotateCcw, ShieldCheck, Sparkles, Stethoscope, Ticket } from 'lucide-react';
import TokenFlap from '@staff/components/TokenFlap.jsx';
import ThemeToggle from '../components/ThemeToggle.jsx';
import ProgressRing from '../components/ProgressRing.jsx';
import { API_URL } from '../api/client.js';
import { haversineKm } from '../patient/geo.js';
import SmartOPDAssistant from '../assistant/SmartOPDAssistant.jsx';
import './landing.css';

const DEMO = { room: 'Room 1', doctor: 'Dr. Example (General Medicine)', first: 13, mine: 17, consult: 4 };
const STAGGER = { hidden: {}, show: { transition: { staggerChildren: 0.045 } } };
const RISE = { hidden: { opacity: 0, y: 14 }, show: { opacity: 1, y: 0, transition: { type: 'spring', stiffness: 260, damping: 26 } } };

/** One step of the demo: the board serves 13 → 17 while the patient's ticket counts down. */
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
  { id: 1, name: 'Model Town', lat: 31.4834, lng: 74.3255 },
  { id: 2, name: 'Gulberg', lat: 31.5204, lng: 74.3587 },
  { id: 3, name: 'Johar Town', lat: 31.4697, lng: 74.2728 },
];
const TRAVEL_MIN_PER_KM = 3; // about 20 km/h through Lahore traffic

/** Public waiting-room feeds of every branch (token numbers only); null while loading / offline. */
function useBranchFeeds() {
  const [feeds, setFeeds] = useState({ state: 'loading', items: [] });
  useEffect(() => {
    let alive = true;
    async function load() {
      try {
        const items = await Promise.all(
          BRANCHES.map((b) => fetch(`${API_URL}/api/display?branchId=${b.id}`).then((r) => (r.ok ? r.json() : Promise.reject()))),
        );
        if (alive) setFeeds({ state: 'ok', items });
      } catch {
        if (alive) setFeeds((f) => ({ state: f.items.length ? 'stale' : 'offline', items: f.items }));
      }
    }
    load();
    const t = setInterval(load, 15000);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, []);
  return feeds;
}

/** Dark closing band: the animated logo (with LIVE) plays its intro when the band scrolls into view. */
function CtaLogo() {
  const ref = useRef(null);
  const seen = useInView(ref, { once: true, amount: 0.6 });
  return (
    <div ref={ref} className="lp-cta-logo">
      {seen ? <SmartOpdAnimatedLogo size={72} showLive /> : <span className="lp-cta-logo-placeholder" aria-hidden="true" />}
    </div>
  );
}

function Logo() {
  return (
    <span className="lp-logo">
      <span className="lp-logo-mark" aria-hidden="true"><AppLogo /></span>
      Smart OPD
    </span>
  );
}

function NetworkStatus({ feeds }) {
  const online = feeds.state === 'ok';
  const label = feeds.state === 'loading' ? 'Connecting…' : online ? `${feeds.items.length} branches live` : 'Server offline';
  return (
    <span className={`lp-net${online ? ' is-on' : ''}`} role="status">
      <span className="lp-net-dot" aria-hidden="true" /> {label}
    </span>
  );
}

/** Live OPD Command Preview — an interactive demo of one call. */
const QUICK = { duration: 0.24, ease: [0.2, 0, 0, 1] };

/** A number that rolls vertically when it changes (queue-ahead counter). */
function RollingNumber({ value, reduce }) {
  return (
    <span className="lp-roll" aria-hidden="true">
      <AnimatePresence initial={false} mode="popLayout">
        <motion.span
          key={value}
          initial={reduce ? false : { y: '-70%', opacity: 0 }}
          animate={{ y: 0, opacity: 1 }}
          exit={reduce ? { opacity: 0 } : { y: '70%', opacity: 0 }}
          transition={QUICK}
        >
          {value}
        </motion.span>
      </AnimatePresence>
    </span>
  );
}

/** Live OPD Command Preview — an interactive demo of one call (state lives in the page). */
function CommandPreview({ step, onCall, onReset }) {
  const reduce = useReducedMotion();
  const [notes, setNotes] = useState([]);
  const f = heroFrame(step);
  const total = DEMO.mine - DEMO.first;
  const done = f.called;

  function callNext() {
    const next = heroFrame(step + 1);
    onCall();
    const text = next.called
      ? `It’s your turn: token ${next.mine}, please go to ${DEMO.room}.`
      : `${next.serving} called in ${DEMO.room}. ${next.ahead === 0 ? 'You’re next.' : `${next.ahead} ahead of you, about ${next.minutes} min.`}`;
    setNotes((n) => [{ id: Date.now(), text }, ...n].slice(0, 2));
  }
  function reset() {
    onReset();
    setNotes([]);
  }

  return (
    <div className="lp-preview" aria-label="Live OPD Command Preview (demo)">
      <div className="lp-preview-head">
        <span className="lp-preview-title"><MonitorPlay size={16} aria-hidden="true" /> Live OPD Command Preview</span>
        <span className="lp-demo-tag">Demo</span>
      </div>

      <div className="lp-board">
        <div className="lp-board-head">
          <span className="lp-serving"><span className="lp-serving-dot" aria-hidden="true" /> Now serving</span>
          <span className="lp-board-room">{DEMO.room}</span>
        </div>
        <TokenFlap value={f.serving} serving className="lp-board-number" label={`Now serving ${f.serving}`} />
        <p className="lp-board-doctor">{DEMO.doctor}</p>
      </div>

      <div className={`lp-pass${done ? ' is-called' : ''}`}>
        <div className="lp-pass-main">
          <span className="lp-pass-label"><Ticket size={14} aria-hidden="true" /> Your token</span>
          <TokenFlap value={f.mine} quiet className="lp-pass-number" serving={done} />
          <motion.p
            key={`${step}-${f.minutes}`}
            className="lp-pass-wait"
            initial={reduce || step === 0 ? false : { backgroundColor: 'var(--color-ai-soft)' }}
            animate={{ backgroundColor: 'rgba(0, 0, 0, 0)' }}
            transition={{ duration: 0.26, delay: 0.24 }}
            aria-live="polite"
          >
            {done ? 'Please go to Room 1 now' : <>AI wait <strong>~{f.minutes} min</strong></>}
          </motion.p>
        </div>
        <div className="lp-pass-stub">
          <ProgressRing value={done ? 0 : (f.ahead + 1) / (total + 1)} size={82} stroke={7} tone={done ? 'signal' : 'primary'} label={done ? 'Your turn' : `${f.ahead} patients ahead`} transition={QUICK}>
            <strong><RollingNumber value={done ? 0 : f.ahead} reduce={reduce} /></strong>
            <small>ahead</small>
          </ProgressRing>
        </div>
      </div>

      <div className="lp-preview-actions">
        {done ? (
          <motion.button type="button" className="lp-btn lp-btn--ghost lp-btn--block" onClick={reset} whileTap={reduce ? undefined : { scale: 0.98 }}>
            <RotateCcw size={16} aria-hidden="true" /> Start again
          </motion.button>
        ) : (
          <motion.button type="button" className="lp-btn lp-btn--primary lp-btn--block" onClick={callNext} whileTap={reduce ? undefined : { scale: 0.98 }}>
            <Stethoscope size={18} aria-hidden="true" /> Simulate doctor calling next patient
          </motion.button>
        )}
      </div>

      <div className="lp-notes" aria-live="polite">
        <AnimatePresence initial={false}>
          {notes.map((n) => (
            <motion.div
              key={n.id}
              className="lp-note"
              initial={reduce ? false : { opacity: 0, y: -8 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, height: 0, marginTop: 0 }}
              transition={QUICK}
            >
              <BellRing size={16} aria-hidden="true" />
              <span><strong>Patient notification</strong>{n.text}</span>
            </motion.div>
          ))}
        </AnimatePresence>
        <p className="lp-note-hint">Demo only — no message is sent.</p>
      </div>
    </div>
  );
}

/** Slim hairline at the top that fills as the page scrolls. */
function ScrollProgress() {
  const reduce = useReducedMotion();
  const { scrollYProgress } = useScroll();
  const scaleX = useSpring(scrollYProgress, { stiffness: 200, damping: 30, restDelta: 0.001 });
  return <motion.div className="lp-progress" style={{ scaleX: reduce ? scrollYProgress : scaleX }} aria-hidden="true" />;
}

/** Live status of Model Town, shown in the header once the hero has scrolled away (real data). */
function MiniStatus({ feeds, visible }) {
  const board = feeds.items[0];
  const rooms = (board?.servicePoints || []).filter((s) => s.type === 'OPD');
  const serving = rooms.find((r) => r.nowServing);
  const waiting = rooms.reduce((n, r) => n + (r.waiting || 0), 0);
  return (
    <AnimatePresence>
      {visible && board && (
        <motion.span
          className="lp-mini"
          role="status"
          initial={{ opacity: 0, y: -6 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: -6 }}
          transition={QUICK}
        >
          <span className="lp-mini-dot" aria-hidden="true" />
          {serving
            ? <>{board.branch?.name} · {serving.name} now serving <strong>{serving.nowServing.displayNumber}</strong></>
            : <>{board.branch?.name} · {waiting} waiting</>}
        </motion.span>
      )}
    </AnimatePresence>
  );
}

const STEPS = [
  { title: 'Get a token', text: 'Pick the branch, department and doctor — from your phone or the kiosk. You see each queue and its predicted wait first.', icon: Ticket },
  { title: 'Watch your place move', text: 'Your pass updates live: patients ahead, the doctor’s pace and a fresh AI estimate whenever the queue changes.', icon: Sparkles },
  { title: 'Walk in when called', text: 'The lobby board and your phone show “Now serving”. Lab and pharmacy tokens for the same visit follow automatically.', icon: BellRing },
];

/**
 * The patient journey. The active step follows the demo above (token → waiting → called), and
 * hovering or focusing a step highlights it; the line between the steps fills up to the active one.
 */
function HowItWorks({ demoStep }) {
  const [hover, setHover] = useState(null);
  const f = heroFrame(demoStep);
  const fromDemo = f.called ? 2 : demoStep > 0 ? 1 : 0;
  const active = hover ?? fromDemo;
  return (
    <section className="lp-section" id="how" aria-labelledby="lp-how-title">
      <div className="lp-section-head">
        <h2 id="lp-how-title">From the front door to the doctor in three steps</h2>
        <p>Try the preview above: the highlighted step follows the demo patient.</p>
      </div>
      <ol className="lp-steps" onMouseLeave={() => setHover(null)}>
        <span className="lp-steps-track" aria-hidden="true">
          <span className="lp-steps-fill" style={{ '--p': active / (STEPS.length - 1) }} />
        </span>
        {STEPS.map((s, i) => (
          <li
            key={s.title}
            className={`lp-step${i === active ? ' is-active' : ''}${i < active ? ' is-done' : ''}`}
            tabIndex={0}
            aria-current={i === active ? 'step' : undefined}
            onMouseEnter={() => setHover(i)}
            onFocus={() => setHover(i)}
            onBlur={() => setHover(null)}
          >
            <span className="lp-step-num" aria-hidden="true">
              {i < active ? <CheckCircle2 size={20} /> : i + 1}
            </span>
            <h3><s.icon size={18} aria-hidden="true" /> {s.title}</h3>
            <p>{s.text}</p>
          </li>
        ))}
      </ol>
    </section>
  );
}

function LiveRooms({ feeds }) {
  const board = feeds.items[0];
  const rooms = (board?.servicePoints || []).filter((s) => s.type === 'OPD').slice(0, 6);
  return (
    <section className="lp-section" id="rooms" aria-labelledby="lp-rooms-title">
      <div className="lp-section-head">
        <h2 id="lp-rooms-title">{board ? `${board.branch?.name}, right now` : 'Live OPD rooms'}</h2>
        <p>Six rooms straight from the running system: who is being served, how many are waiting and the predicted wait for someone joining now.</p>
      </div>
      {feeds.state === 'offline' && <p className="lp-offline">The server is offline, so live rooms can’t be shown. Retrying every 15 seconds.</p>}
      {feeds.state === 'loading' && <div className="lp-rooms is-loading">{Array.from({ length: 6 }, (_, i) => <div key={i} className="lp-room skeleton" />)}</div>}
      {rooms.length > 0 && (
        <motion.ul className="lp-rooms" variants={STAGGER} initial="hidden" whileInView="show" viewport={{ once: true, amount: 0.2 }}>
          {rooms.map((r) => (
            <motion.li key={r.id} className={`lp-room${r.nowServing ? ' is-serving' : ''}`} variants={RISE}>
              <div className="lp-room-head">
                <strong>{r.name}</strong>
                <span>{r.departmentName?.replace(/ OPD$/, '')}</span>
              </div>
              <span className="lp-room-doctor">{r.doctorName || 'No doctor today'}</span>
              <div className="lp-room-now">
                {r.nowServing ? <TokenFlap value={r.nowServing.displayNumber} serving quiet /> : <span className="lp-room-idle">Waiting for the next patient</span>}
              </div>
              <div className="lp-room-foot">
                <span>{r.waiting} waiting</span>
                {r.estimatedWaitMinutes != null && (
                  <span className="lp-ai-badge"><Sparkles size={12} aria-hidden="true" /> ~{Math.round(r.estimatedWaitMinutes)} min</span>
                )}
                <Link className="lp-join" to="/login?portal=patient">Join queue</Link>
              </div>
            </motion.li>
          ))}
        </motion.ul>
      )}
    </section>
  );
}

/** Branch routing: real waits per branch plus travel from Model Town; the fastest one glows. */
function BranchRouting({ feeds }) {
  const reduce = useReducedMotion();
  const rows = useMemo(() => {
    if (!feeds.items.length) return [];
    const origin = BRANCHES[0];
    return BRANCHES.map((b, i) => {
      const feed = feeds.items[i];
      const rooms = (feed?.servicePoints || []).filter((s) => s.type === 'OPD' && s.estimatedWaitMinutes != null);
      const waits = rooms.map((s) => s.estimatedWaitMinutes);
      const waiting = (feed?.servicePoints || []).filter((s) => s.type === 'OPD').reduce((n, s) => n + (s.waiting || 0), 0);
      const bestWait = waits.length ? Math.min(...waits) : null;
      const km = i === 0 ? 0 : haversineKm(origin, b);
      const travel = Math.round(km * TRAVEL_MIN_PER_KM);
      return { ...b, waiting, bestWait, km, travel, total: bestWait == null ? null : Math.round(bestWait + travel) };
    });
  }, [feeds.items]);
  const maxWaiting = Math.max(1, ...rows.map((r) => r.waiting));
  const best = rows.filter((r) => r.total != null).sort((a, b) => a.total - b.total)[0];

  return (
    <section className="lp-section lp-split" id="routing" aria-labelledby="lp-routing-title">
      <div>
        <h2 id="lp-routing-title">The fastest branch, not just the nearest</h2>
        <p>
          When a queue gets busy, branches with the same specialty are compared by predicted wait, distance and
          congestion. The patient decides whether to switch; a token never moves on its own.
        </p>
        <ul className="lp-checks">
          <li><CheckCircle2 size={18} aria-hidden="true" /> Haversine distance from the patient’s area</li>
          <li><CheckCircle2 size={18} aria-hidden="true" /> Random Forest wait for each doctor</li>
          <li><CheckCircle2 size={18} aria-hidden="true" /> Live congestion of every department</li>
        </ul>
      </div>
      <div className="lp-route-card">
        <div className="lp-route-head"><Navigation size={16} aria-hidden="true" /> From Model Town, right now</div>
        {rows.length === 0 && <p className="lp-offline">{feeds.state === 'offline' ? 'Server offline — branch data unavailable.' : 'Loading branches…'}</p>}
        {rows.map((r) => {
          const isBest = best && r.id === best.id;
          return (
            <div key={r.id} className={`lp-route-row${isBest ? ' is-best' : ''}`}>
              <div className="lp-route-name">
                <MapPin size={15} aria-hidden="true" />
                <strong>{r.name}</strong>
                <span>{r.km ? `${r.km.toFixed(1)} km` : 'your area'}</span>
                {isBest && <span className="lp-ai-badge"><BrainCircuit size={12} aria-hidden="true" /> AI recommended</span>}
              </div>
              <div className="lp-meter" aria-hidden="true">
                <motion.span
                  initial={reduce ? false : { scaleX: 0 }}
                  whileInView={{ scaleX: r.waiting / maxWaiting || 0.02 }}
                  viewport={{ once: true }}
                  transition={{ type: 'spring', stiffness: 120, damping: 20 }}
                />
              </div>
              <div className="lp-route-meta">
                <span>{r.waiting} waiting</span>
                <span>{r.bestWait == null ? 'no doctor accepting' : `wait ~${Math.round(r.bestWait)} min + ${r.travel} min travel`}</span>
              </div>
            </div>
          );
        })}
        {best && (
          <svg className="lp-route-svg" viewBox="0 0 300 60" aria-hidden="true">
            <path d="M10 45 C 90 5, 210 5, 290 40" className="lp-route-path" />
            <motion.path
              d="M10 45 C 90 5, 210 5, 290 40"
              className="lp-route-glow"
              initial={reduce ? false : { pathLength: 0 }}
              whileInView={{ pathLength: 1 }}
              viewport={{ once: true }}
              transition={{ duration: 1.2, ease: 'easeInOut' }}
            />
            <circle cx="10" cy="45" r="5" className="lp-route-from" />
            <circle cx="290" cy="40" r="6" className="lp-route-to" />
          </svg>
        )}
        {best && <p className="lp-route-note">Fastest overall: <strong>{best.name}</strong>, about {best.total} min including travel (at about 20 km/h).</p>}
      </div>
    </section>
  );
}

const ROLES = {
  patient: { tab: 'Patients', icon: Ticket, title: 'A token in your pocket', points: ['Walk-in token or appointment slot', 'Live position and a predicted wait for your doctor', 'A faster branch suggested when your queue is busy', 'Reminders, visit history and feedback'] },
  doctor: { tab: 'Doctors', icon: Stethoscope, title: 'One button to call the next patient', points: ['Call, start, skip, recall and complete in one place', 'Send to lab or pharmacy with a linked token', 'Live consultation pace against your average', 'Keyboard shortcuts for every action'] },
  staff: { tab: 'Lab & pharmacy', icon: Building2, title: 'Counters that keep up', points: ['Linked tokens arrive straight from the doctor', 'Emergency, senior and differently-abled priority', 'Transfer a token to another counter', 'Every action logged for the audit trail'] },
  admin: { tab: 'Administrators', icon: ShieldCheck, title: 'The whole OPD on one screen', points: ['Live waiting, waits and congestion per branch', 'Hourly forecasts of busy periods with staffing advice', 'Reports with CSV export and patient feedback', 'Model retraining with a scorecard against the baseline'] },
};

function RoleSwitcher() {
  const [role, setRole] = useState('patient');
  const reduce = useReducedMotion();
  const r = ROLES[role];
  return (
    <section className="lp-section" id="roles" aria-labelledby="lp-roles-title">
      <div className="lp-section-head">
        <h2 id="lp-roles-title">One system, a screen for everyone</h2>
        <p>Patients, doctors, lab and pharmacy staff and administrators sign in at the same address and each get their own screen.</p>
      </div>
      <div className="lp-tabs" role="tablist" aria-label="Who uses Smart OPD">
        {Object.entries(ROLES).map(([key, v]) => (
          <button key={key} type="button" role="tab" id={`lp-tab-${key}`} aria-selected={role === key} aria-controls="lp-role-panel" className={`lp-tab${role === key ? ' is-on' : ''}`} onClick={() => setRole(key)}>
            {role === key && <motion.span layoutId="activePill" className="lp-tab-pill" transition={reduce ? { duration: 0 } : { type: 'spring', stiffness: 420, damping: 34 }} />}
            <v.icon size={16} aria-hidden="true" /> {v.tab}
          </button>
        ))}
      </div>
      <motion.div key={role} className="lp-role" id="lp-role-panel" role="tabpanel" aria-labelledby={`lp-tab-${role}`}
          initial={reduce ? false : { opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.2, ease: [0.2, 0, 0, 1] }}>
          <h3>{r.title}</h3>
          <ul>{r.points.map((p) => <li key={p}><CheckCircle2 size={18} aria-hidden="true" /> {p}</li>)}</ul>
          <Link className="lp-btn lp-btn--primary" to={role === 'patient' ? '/login?portal=patient' : role === 'admin' ? '/login?portal=hospital-admin' : `/login?portal=${role === 'doctor' ? 'doctor' : 'staff'}`}>
            Sign in as {r.tab.toLowerCase().replace(/s$/, '')} <ArrowRight size={16} aria-hidden="true" />
          </Link>
        </motion.div>
    </section>
  );
}

export default function LandingPage() {
  const feeds = useBranchFeeds();
  const [demoStep, setDemoStep] = useState(0);
  const heroRef = useRef(null);
  const [pastHero, setPastHero] = useState(false);
  useEffect(() => {
    const el = heroRef.current;
    if (!el || typeof IntersectionObserver === 'undefined') return undefined;
    const io = new IntersectionObserver(([entry]) => setPastHero(!entry.isIntersecting), { threshold: 0.05 });
    io.observe(el);
    return () => io.disconnect();
  }, []);
  useEffect(() => {
    document.title = 'Smart OPD — digital queues for hospital OPDs';
  }, []);

  return (
    <div className="lp">
      <a className="lp-skip" href="#lp-main">Skip to content</a>
      <ScrollProgress />
      <header className="lp-nav">
        <Link to="/welcome" className="lp-nav-brand" aria-label="Smart OPD home"><SmartOpdAnimatedLogo size={40} className="lp-anim-logo" /></Link>
        <nav className="lp-nav-links" aria-label="Page sections">
          <a href="#how">How it works</a>
          <a href="#rooms">Live rooms</a>
          <a href="#routing">Branch routing</a>
          <a href="#roles">Who it’s for</a>
        </nav>
        <div className="lp-nav-actions">
          <MiniStatus feeds={feeds} visible={pastHero} />
          {!pastHero && <NetworkStatus feeds={feeds} />}
          <Link className="lp-btn lp-btn--ghost lp-btn--sm lp-nav-tv" to="/display"><MonitorPlay size={16} aria-hidden="true" /> Lobby TV mode</Link>
          <ThemeToggle className="lp-theme" />
          <Link className="lp-btn lp-btn--quiet lp-btn--sm" to="/login">Sign in</Link>
          <Link className="lp-btn lp-btn--primary lp-btn--sm" to="/login?portal=patient">Get instant token</Link>
        </div>
      </header>

      <main id="lp-main">
        <section className="lp-hero" aria-labelledby="lp-hero-title" ref={heroRef}>
          <motion.div className="lp-hero-copy" variants={STAGGER} initial="hidden" animate="show">
            <motion.span className="lp-pill" variants={RISE}><Sparkles size={14} aria-hidden="true" /> Random Forest wait prediction, live</motion.span>
            <motion.h1 id="lp-hero-title" variants={RISE}>Wait from home, not in the hallway.</motion.h1>
            <motion.p className="lp-hero-lead" variants={RISE}>
              Smart OPD gives every patient a live digital token, predicts the wait for their own doctor and points them
              to the branch with the shortest queue. Doctors call the next patient with one tap.
            </motion.p>
            <motion.div className="lp-hero-actions" variants={RISE}>
              <Link className="lp-btn lp-btn--primary lp-btn--lg" to="/login?portal=patient">Get instant token <ArrowRight size={18} aria-hidden="true" /></Link>
              <Link className="lp-btn lp-btn--ghost lp-btn--lg" to="/login">Staff &amp; doctor sign in</Link>
            </motion.div>
            <motion.p className="lp-hero-note" variants={RISE}>Three Lahore branches, 28 doctors, lab and pharmacy counters — one live system.</motion.p>
          </motion.div>
          <CommandPreview step={demoStep} onCall={() => setDemoStep((s) => s + 1)} onReset={() => setDemoStep(0)} />
        </section>

        <HowItWorks demoStep={demoStep} />
        <LiveRooms feeds={feeds} />
        <BranchRouting feeds={feeds} />
        <RoleSwitcher />

        <section className="lp-cta" aria-labelledby="lp-cta-title">
          <CtaLogo />
          <h2 id="lp-cta-title">See it running</h2>
          <p>Open the lobby TV board, take a token as a patient, then call it from the doctor’s screen.</p>
          <div className="lp-hero-actions">
            <Link className="lp-btn lp-btn--light lp-btn--lg" to="/login?portal=patient">Get instant token</Link>
            <Link className="lp-btn lp-btn--outline lp-btn--lg" to="/display"><MonitorPlay size={18} aria-hidden="true" /> Lobby TV mode</Link>
          </div>
        </section>
      </main>

      <footer className="lp-footer">
        <Logo />
        <p>Smart digital queue management for hospital OPDs, with AI wait prediction and branch recommendation.</p>
        <nav aria-label="Footer">
          <Link to="/login">Sign in</Link>
          <Link to="/display">Lobby TV mode</Link>
        </nav>
      </footer>
      <SmartOPDAssistant placement="public" />
    </div>
  );
}
