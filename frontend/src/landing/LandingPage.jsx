// Public product page (/ when signed out, and /welcome), laid out like a hospital site rather than a
// software brochure: an emergency utility bar, a "live wait right now" panel in the hero, quick
// links, departments, branches with addresses and directions, the visit journey with the
// interactive call demo, "before you come", staff roles and a dense footer.
// Every number comes from the public waiting-room feed (GET /api/display, all branches); the call
// demo is clearly marked as a demo.
import AppLogo from '@staff/components/AppLogo.jsx';
import SmartOpdAnimatedLogo from '@staff/components/SmartOpdAnimatedLogo.jsx';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { AnimatePresence, motion, useInView, useReducedMotion } from 'framer-motion';
import {
  Accessibility,
  ArrowRight,
  Baby,
  BellRing,
  Bone,
  BrainCircuit,
  Building2,
  CalendarDays,
  CheckCircle2,
  ChevronDown,
  Ear,
  ExternalLink,
  FileCheck2,
  HeartPulse,
  MapPin,
  MessageCircleQuestion,
  MonitorPlay,
  Phone,
  RotateCcw,
  ScanFace,
  ShieldCheck,
  Siren,
  Sparkles,
  Stethoscope,
  Ticket,
} from 'lucide-react';
import TokenFlap from '@staff/components/TokenFlap.jsx';
import ThemeToggle from '../components/ThemeToggle.jsx';
import ProgressRing from '../components/ProgressRing.jsx';
import { API_URL } from '../api/client.js';
import SmartOPDAssistant, { openAssistant } from '../assistant/SmartOPDAssistant.jsx';
import './landing.css';

const DEMO = { room: 'Room 1', doctor: 'Dr. Example (General Medicine)', first: 13, mine: 17, consult: 4 };
const STAGGER = { hidden: {}, show: { transition: { staggerChildren: 0.05 } } };
const RISE = { hidden: { opacity: 0, y: 14 }, show: { opacity: 1, y: 0, transition: { type: 'spring', stiffness: 260, damping: 26 } } };
const QUICK = { duration: 0.24, ease: [0.2, 0, 0, 1] };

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

// ---- live data ---------------------------------------------------------------------------------------
const BRANCH_IDS = [1, 2, 3];

/** Public waiting-room feeds of every branch (token numbers only, no patient data). */
function useBranchFeeds() {
  const [feeds, setFeeds] = useState({ state: 'loading', items: [] });
  useEffect(() => {
    let alive = true;
    async function load() {
      try {
        const items = await Promise.all(
          BRANCH_IDS.map((id) => fetch(`${API_URL}/api/display?branchId=${id}`).then((r) => (r.ok ? r.json() : Promise.reject()))),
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

const specialtyOf = (name) => String(name || '').replace(/ OPD$/, '');

/** Per-branch live summary from the public feeds. */
export function summariseFeeds(items) {
  const branches = (items || []).filter(Boolean).map((feed) => {
    const rooms = (feed.servicePoints || []).filter((s) => s.type === 'OPD');
    const depts = new Map();
    for (const d of feed.departments || []) {
      depts.set(d.specialty || specialtyOf(d.name), { waiting: d.waiting, wait: d.estimatedWaitMinutes, level: d.congestionLevel });
    }
    const waits = [...depts.values()].map((d) => d.wait).filter((w) => w != null);
    return {
      id: feed.branch?.id,
      name: feed.branch?.name,
      address: feed.branch?.address || null,
      lat: feed.branch?.latitude ?? null,
      lng: feed.branch?.longitude ?? null,
      waiting: rooms.reduce((n, r) => n + (r.waiting || 0), 0),
      doctorsToday: rooms.filter((r) => r.doctorName).length,
      serving: rooms.filter((r) => r.nowServing).length,
      bestWait: waits.length ? Math.min(...waits) : null,
      depts,
    };
  });
  const specialties = [...new Set(branches.flatMap((b) => [...b.depts.keys()]))].sort();
  const versions = (items || []).flatMap((f) => (f?.servicePoints || []).map((s) => s.estimateModelVersion)).filter(Boolean);
  return { branches, specialties, modelVersion: versions[0] || null, generatedAt: items?.[0]?.generatedAt || null };
}

/** Branch options for one specialty, fastest predicted wait first (branches without it last). */
export function waitOptions(summary, specialty) {
  const rows = summary.branches.map((b) => {
    const d = b.depts.get(specialty);
    return { id: b.id, name: b.name, offered: Boolean(d), waiting: d ? d.waiting : 0, wait: d ? d.wait : null, level: d ? d.level : null };
  });
  rows.sort((a, b) => (a.wait == null) - (b.wait == null) || (a.wait ?? 0) - (b.wait ?? 0) || b.offered - a.offered);
  const best = rows.find((r) => r.wait != null);
  return rows.map((r) => ({ ...r, best: Boolean(best) && r.id === best.id }));
}

export const waitText = (m) => (m == null ? '—' : m < 5 ? 'under 5 min' : `~${Math.round(m)} min`);
const mapsUrl = (b) => (b.lat != null && b.lng != null ? `https://www.google.com/maps/search/?api=1&query=${b.lat},${b.lng}` : null);

const DEPARTMENTS = [
  { name: 'General Medicine', icon: Stethoscope, sees: 'Fever, cough, stomach complaints, diabetes and general check-ups.' },
  { name: 'Cardiology', icon: HeartPulse, sees: 'Heart and blood pressure: palpitations, chest discomfort, follow-ups.' },
  { name: 'Pediatrics', icon: Baby, sees: 'Children under 14, for any complaint.' },
  { name: 'ENT', icon: Ear, sees: 'Ear, nose and throat: ear pain, sinus, tonsils, hearing.' },
  { name: 'Orthopedics', icon: Bone, sees: 'Bones and joints: back pain, fractures, sports injuries.' },
  { name: 'Dermatology', icon: ScanFace, sees: 'Skin, hair and nails: rashes, itching, acne, allergies.' },
];

// ---- header ------------------------------------------------------------------------------------------
function UtilityBar({ summary, state }) {
  const live = state === 'ok';
  return (
    <div className="lp-util">
      <div className="lp-util-in">
        <a className="lp-util-emergency" href="tel:1122">
          <Siren size={14} aria-hidden="true" /> Emergency? Call <strong>Rescue 1122</strong>
        </a>
        <a className="lp-util-link lp-hide-sm" href="tel:115"><Phone size={13} aria-hidden="true" /> Edhi ambulance 115</a>
        <span className={`lp-util-status lp-hide-sm${live ? ' is-on' : ''}`} role="status">
          <span className="lp-util-dot" aria-hidden="true" />
          {state === 'loading' ? 'Connecting to the live queue…' : live ? `OPD live at ${summary.branches.length} branches` : 'Live queue offline'}
        </span>
        <span className="lp-util-spacer" />
        <Link className="lp-util-link lp-hide-sm" to="/display"><MonitorPlay size={13} aria-hidden="true" /> Lobby board</Link>
        <Link className="lp-util-link" to="/login">Staff sign in</Link>
      </div>
    </div>
  );
}

// ---- hero: live wait panel ---------------------------------------------------------------------------
function LiveWaitPanel({ summary, state }) {
  const reduce = useReducedMotion();
  const [pick, setPick] = useState('General Medicine');
  const options = summary.specialties.length ? summary.specialties : DEPARTMENTS.map((d) => d.name).sort();
  const specialty = options.includes(pick) ? pick : options[0];
  const rows = waitOptions(summary, specialty);
  const maxWait = Math.max(5, ...rows.map((r) => r.wait || 0));
  const updated = summary.generatedAt ? summary.generatedAt.slice(11, 16) : null;
  return (
    <section className="lp-wait" aria-labelledby="lp-wait-title">
      <header className="lp-wait-head">
        <h2 id="lp-wait-title"><span className="lp-live-dot" aria-hidden="true" /> Live wait right now</h2>
        {updated && <span className="lp-wait-time">Updated {updated}</span>}
      </header>
      <div className="lp-wait-chips" role="radiogroup" aria-label="Department">
        {options.map((s) => (
          <button key={s} type="button" role="radio" aria-checked={s === specialty} className={s === specialty ? 'is-on' : ''} onClick={() => setPick(s)}>
            {s}
          </button>
        ))}
      </div>
      {state === 'loading' && <div className="lp-wait-rows">{[0, 1, 2].map((i) => <div key={i} className="lp-wait-row is-skeleton skeleton" />)}</div>}
      {state === 'offline' && <p className="lp-offline">The live queue is offline right now. Retrying every 15 seconds.</p>}
      {rows.length > 0 && (
        <ol className="lp-wait-rows" aria-label={`Predicted wait for ${specialty} at each branch`}>
          {rows.map((r) => (
            <li key={r.id} className={`lp-wait-row${r.best ? ' is-best' : ''}${r.offered ? '' : ' is-off'}`}>
              <div className="lp-wait-branch">
                <strong>{r.name}</strong>
                <small>{r.offered ? `${r.waiting} waiting` : `No ${specialty} here`}</small>
              </div>
              <div className="lp-wait-bar" aria-hidden="true">
                <motion.span
                  initial={reduce ? false : { scaleX: 0 }}
                  animate={{ scaleX: r.wait == null ? 0 : Math.max(0.06, r.wait / maxWait) }}
                  transition={reduce ? { duration: 0 } : { type: 'spring', stiffness: 140, damping: 22 }}
                />
              </div>
              <span className="lp-wait-min">{r.offered ? waitText(r.wait) : '—'}</span>
              <span className="lp-wait-best" aria-hidden={!r.best}>{r.best ? 'Shortest' : ''}</span>
            </li>
          ))}
        </ol>
      )}
      <footer className="lp-wait-foot">
        <span><BrainCircuit size={13} aria-hidden="true" /> For a patient joining now · {summary.modelVersion ? `Random Forest ${summary.modelVersion}` : 'formula estimate'}</span>
        <Link className="lp-btn lp-btn--primary lp-btn--sm" to="/login?portal=patient">Get a token <ArrowRight size={15} aria-hidden="true" /></Link>
      </footer>
    </section>
  );
}

// ---- quick links -------------------------------------------------------------------------------------
function QuickLinks() {
  const items = [
    { icon: Ticket, title: 'Walk-in token', text: 'Join a doctor’s queue now', to: '/login?portal=patient' },
    { icon: CalendarDays, title: 'Book an appointment', text: 'Pick a time slot for later', to: '/login?portal=patient' },
    { icon: MessageCircleQuestion, title: 'Not sure where to go?', text: 'Ask the Care Navigator', onClick: () => openAssistant({ intent: 'choose_department' }) },
    { icon: MonitorPlay, title: 'Lobby board', text: 'Now serving, every room', to: '/display' },
  ];
  return (
    <nav className="lp-quick" aria-label="Quick links">
      {items.map((q) => {
        const inner = (
          <>
            <span className="lp-quick-icon" aria-hidden="true"><q.icon size={20} /></span>
            <span className="lp-quick-text"><strong>{q.title}</strong><small>{q.text}</small></span>
            <ArrowRight className="lp-quick-arrow" size={16} aria-hidden="true" />
          </>
        );
        return q.to ? (
          <Link key={q.title} className="lp-quick-item" to={q.to}>{inner}</Link>
        ) : (
          <button key={q.title} type="button" className="lp-quick-item" onClick={q.onClick}>{inner}</button>
        );
      })}
    </nav>
  );
}

// ---- departments -------------------------------------------------------------------------------------
function Departments({ summary }) {
  return (
    <section className="lp-section" id="departments" aria-labelledby="lp-dept-title">
      <div className="lp-section-head lp-section-head--row">
        <div>
          <span className="lp-kicker">Departments</span>
          <h2 id="lp-dept-title">Six outpatient departments, one queue system</h2>
        </div>
        <button type="button" className="lp-btn lp-btn--ghost" onClick={() => openAssistant({ intent: 'choose_department' })}>
          <Sparkles size={16} aria-hidden="true" /> Help me choose
        </button>
      </div>
      <ul className="lp-depts">
        {DEPARTMENTS.map((d) => {
          const at = summary.branches.filter((b) => b.depts.has(d.name));
          const waits = at.map((b) => b.depts.get(d.name).wait).filter((w) => w != null);
          return (
            <li key={d.name} className="lp-dept">
              <span className="lp-dept-icon" aria-hidden="true"><d.icon size={22} /></span>
              <h3>{d.name}</h3>
              <p>{d.sees}</p>
              <div className="lp-dept-foot">
                <span>{at.length ? `At ${at.length} of ${summary.branches.length} branches` : summary.branches.length ? 'Not open today' : ' '}</span>
                {waits.length > 0 && <span className="lp-ai-badge">Wait {waitText(Math.min(...waits))}</span>}
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

// ---- branches ----------------------------------------------------------------------------------------
function Branches({ summary, state }) {
  const quiet = summary.branches.length > 1 ? [...summary.branches].sort((a, b) => a.waiting - b.waiting)[0] : null;
  return (
    <section className="lp-section" id="branches" aria-labelledby="lp-branch-title">
      <div className="lp-section-head">
        <span className="lp-kicker">Branches</span>
        <h2 id="lp-branch-title">Three branches in Lahore, compared live</h2>
        <p>When your queue is busy, your token pass suggests a branch with the same specialty that is faster once distance is counted. You decide; a token never moves on its own.</p>
      </div>
      <div className="lp-branches">
        {state === 'loading' && [0, 1, 2].map((i) => <div key={i} className="lp-branch is-skeleton skeleton" />)}
        {summary.branches.map((b, i) => (
          <article key={b.id} className="lp-branch">
            <header>
              <span className="lp-branch-no" aria-hidden="true">0{i + 1}</span>
              <h3>{b.name}</h3>
              {quiet && quiet.id === b.id && <span className="lp-ai-badge">Least crowded now</span>}
            </header>
            {b.address && <p className="lp-branch-addr"><MapPin size={14} aria-hidden="true" /> {b.address}</p>}
            <dl className="lp-branch-stats">
              <div><dt>Waiting</dt><dd>{b.waiting}</dd></div>
              <div><dt>Doctors today</dt><dd>{b.doctorsToday}</dd></div>
              <div><dt>Shortest wait</dt><dd className="is-ai">{waitText(b.bestWait)}</dd></div>
            </dl>
            <p className="lp-branch-depts">{[...b.depts.keys()].sort().join(' · ')}</p>
            <div className="lp-branch-actions">
              {mapsUrl(b) && (
                <a className="lp-btn lp-btn--ghost lp-btn--sm" href={mapsUrl(b)} target="_blank" rel="noopener noreferrer">
                  Directions <ExternalLink size={14} aria-hidden="true" />
                </a>
              )}
              <Link className="lp-btn lp-btn--quiet lp-btn--sm" to={`/display?branchId=${b.id}`}><MonitorPlay size={14} aria-hidden="true" /> Lobby board</Link>
            </div>
          </article>
        ))}
      </div>
    </section>
  );
}

// ---- the call demo -------------------------------------------------------------------------------------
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

/** Interactive demo of one call: board, boarding-pass ticket and the notification (nothing is sent). */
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
    <div className="lp-preview" aria-label="How a call works (demo)">
      <div className="lp-preview-head">
        <span className="lp-preview-title"><MonitorPlay size={16} aria-hidden="true" /> How a call works</span>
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

const STEPS = [
  { title: 'Get a token', text: 'Choose the department and doctor on your phone or at the kiosk. You see each queue and its predicted wait before you pick.' },
  { title: 'Follow your place', text: 'Your token pass updates live: patients ahead, the doctor’s pace and a fresh AI estimate each time the queue moves.' },
  { title: 'Walk in when called', text: 'Your phone and the lobby board show “Now serving”. Lab and pharmacy tokens for the same visit follow automatically.' },
];

/** The visit journey; the active step follows the call demo next to it (token → waiting → called). */
function Journey({ demoStep, setDemoStep }) {
  const [hover, setHover] = useState(null);
  const f = heroFrame(demoStep);
  const fromDemo = f.called ? 2 : demoStep > 0 ? 1 : 0;
  const active = hover ?? fromDemo;
  return (
    <section className="lp-section lp-journey" id="how" aria-labelledby="lp-how-title">
      <div>
        <span className="lp-kicker">Your visit</span>
        <h2 id="lp-how-title">Wait at home or in the café, not in the corridor</h2>
        <p>Press the button in the demo to call the next patient; the steps follow the demo patient.</p>
        <ol className="lp-steps" onMouseLeave={() => setHover(null)}>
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
              <span className="lp-step-num" aria-hidden="true">{i < active ? <CheckCircle2 size={18} /> : i + 1}</span>
              <div>
                <h3>{s.title}</h3>
                <p>{s.text}</p>
              </div>
            </li>
          ))}
        </ol>
      </div>
      <CommandPreview step={demoStep} onCall={() => setDemoStep((s) => s + 1)} onReset={() => setDemoStep(0)} />
    </section>
  );
}

// ---- before you come -----------------------------------------------------------------------------------
const CHECKLIST = [
  'CNIC (B-Form for children under 18)',
  'Your token pass (QR on your phone) or token number',
  'Previous prescriptions, lab reports and X-rays',
  'A list of the medicines you take now',
  'Referral letter, if a doctor referred you',
  'Sehat Card or panel / insurance card, if you have one',
];
const FAQ = [
  { q: 'How is my waiting time predicted?', a: 'A Random Forest model trained on past OPD visits looks at the patients ahead of you, your doctor’s recent pace, priority patients, the time of day and the session hours. It is recalculated whenever the queue moves; if the AI service is unavailable the system falls back to patients ahead × the doctor’s average consultation time.' },
  { q: 'Who gets priority?', a: 'Senior citizens (60 and above) and differently-abled patients. Age comes from the date of birth on your profile; a differently-abled status is confirmed by staff at the counter.' },
  { q: 'What if I miss my turn?', a: 'Staff can mark the token as skipped and you get a notification. Go to the room or counter and ask to be recalled: a skipped token can be put back in the queue.' },
  { q: 'Can I move to a faster branch?', a: 'Yes. When your queue is busy your token pass offers “Compare & switch”. The new token is issued first and only then is the old one cancelled, so you never lose your place by accident.' },
  { q: 'Is my location stored?', a: 'No. It is used only to measure the distance to each branch for that request and is never saved.' },
];

function BeforeYouCome() {
  return (
    <section className="lp-section lp-visit" id="visit" aria-labelledby="lp-visit-title">
      <div className="lp-visit-card">
        <span className="lp-kicker">Patients &amp; visitors</span>
        <h2 id="lp-visit-title">Before you come</h2>
        <ul className="lp-checklist">
          {CHECKLIST.map((c) => <li key={c}><FileCheck2 size={17} aria-hidden="true" /> {c}</li>)}
        </ul>
        <div className="lp-visit-notes">
          <p><Accessibility size={16} aria-hidden="true" /> Seniors (60+) and differently-abled patients are seen with priority.</p>
          <p className="is-signal"><Siren size={16} aria-hidden="true" /> Chest pain, difficulty breathing or heavy bleeding? Go to the Emergency department or call 1122. Don’t wait for an OPD token.</p>
        </div>
      </div>
      <div className="lp-faq">
        <h3>Common questions</h3>
        {FAQ.map((f) => (
          <details key={f.q} className="lp-faq-item">
            <summary>{f.q}<ChevronDown size={18} aria-hidden="true" /></summary>
            <p>{f.a}</p>
          </details>
        ))}
        <button type="button" className="lp-linkbtn" onClick={() => openAssistant({ text: 'What can you do?' })}>
          <MessageCircleQuestion size={16} aria-hidden="true" /> Ask the Care Navigator something else
        </button>
      </div>
    </section>
  );
}

// ---- roles ---------------------------------------------------------------------------------------------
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
        <span className="lp-kicker">For the OPD team</span>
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

// ---- page ----------------------------------------------------------------------------------------------
export default function LandingPage() {
  const feeds = useBranchFeeds();
  const summary = useMemo(() => summariseFeeds(feeds.items), [feeds.items]);
  const [demoStep, setDemoStep] = useState(0);
  useEffect(() => {
    document.title = 'Smart OPD — live OPD tokens and waiting times, Lahore';
  }, []);
  const doctors = summary.branches.reduce((n, b) => n + b.doctorsToday, 0);
  const waitingNow = summary.branches.reduce((n, b) => n + b.waiting, 0);

  return (
    <div className="lp">
      <a className="lp-skip" href="#lp-main">Skip to content</a>
      <UtilityBar summary={summary} state={feeds.state} />
      <header className="lp-nav">
        <Link to="/welcome" className="lp-nav-brand" aria-label="Smart OPD home"><SmartOpdAnimatedLogo size={40} className="lp-anim-logo" /></Link>
        <nav className="lp-nav-links" aria-label="Page sections">
          <a href="#departments">Departments</a>
          <a href="#branches">Branches</a>
          <a href="#how">Your visit</a>
          <a href="#visit">Before you come</a>
        </nav>
        <div className="lp-nav-actions">
          <ThemeToggle className="lp-theme" />
          <Link className="lp-btn lp-btn--quiet lp-btn--sm lp-hide-sm" to="/login?portal=patient">Patient sign in</Link>
          <Link className="lp-btn lp-btn--primary lp-btn--sm" to="/login?portal=patient">Get a token</Link>
        </div>
      </header>

      <main id="lp-main">
        <div className="lp-hero-band">
          <section className="lp-hero" aria-labelledby="lp-hero-title">
            <motion.div className="lp-hero-copy" variants={STAGGER} initial="hidden" animate="show">
              <motion.p className="lp-eyebrow" variants={RISE}>Outpatient department · Lahore</motion.p>
              <motion.h1 id="lp-hero-title" variants={RISE}>See the queue <em>before</em> you leave home.</motion.h1>
              <motion.p className="lp-hero-lead" variants={RISE}>
                Take an OPD token online, follow your place live and walk in when it is nearly your turn. The wait you see is
                predicted for your own doctor and updated every time the queue moves.
              </motion.p>
              <motion.div className="lp-hero-actions" variants={RISE}>
                <Link className="lp-btn lp-btn--primary lp-btn--lg" to="/login?portal=patient">Get a token <ArrowRight size={18} aria-hidden="true" /></Link>
                <Link className="lp-btn lp-btn--ghost lp-btn--lg" to="/login?portal=patient"><CalendarDays size={18} aria-hidden="true" /> Book an appointment</Link>
              </motion.div>
              <motion.dl className="lp-facts" variants={RISE} aria-live="polite">
                <div><dt>Branches live</dt><dd>{summary.branches.length || '—'}</dd></div>
                <div><dt>Doctors on duty today</dt><dd>{summary.branches.length ? doctors : '—'}</dd></div>
                <div><dt>Patients waiting now</dt><dd>{summary.branches.length ? waitingNow : '—'}</dd></div>
              </motion.dl>
            </motion.div>
            <LiveWaitPanel summary={summary} state={feeds.state} />
          </section>
          <QuickLinks />
        </div>

        <Departments summary={summary} />
        <Branches summary={summary} state={feeds.state} />
        <Journey demoStep={demoStep} setDemoStep={setDemoStep} />
        <BeforeYouCome />
        <RoleSwitcher />

        <section className="lp-cta" aria-labelledby="lp-cta-title">
          <CtaLogo />
          <h2 id="lp-cta-title">See it running</h2>
          <p>Open the lobby board, take a token as a patient, then call it from the doctor’s screen.</p>
          <div className="lp-hero-actions">
            <Link className="lp-btn lp-btn--light lp-btn--lg" to="/login?portal=patient">Get a token</Link>
            <Link className="lp-btn lp-btn--outline lp-btn--lg" to="/display"><MonitorPlay size={18} aria-hidden="true" /> Lobby board</Link>
          </div>
        </section>
      </main>

      <footer className="lp-footer">
        <div className="lp-footer-grid">
          <div className="lp-footer-brand">
            <span className="lp-logo"><span className="lp-logo-mark" aria-hidden="true"><AppLogo /></span>Smart OPD</span>
            <p>Digital queue management for hospital OPDs, with AI waiting-time prediction and branch recommendation.</p>
          </div>
          <div>
            <h4>Branches</h4>
            <ul>
              {summary.branches.map((b) => <li key={b.id}><strong>{b.name}</strong>{b.address && <span>{b.address}</span>}</li>)}
              {!summary.branches.length && <li><span>Model Town · Gulberg · Johar Town</span></li>}
            </ul>
          </div>
          <div>
            <h4>Patients</h4>
            <ul>
              <li><Link to="/login?portal=patient">Get a token</Link></li>
              <li><Link to="/login?portal=patient">Appointments</Link></li>
              <li><Link to="/display">Lobby board</Link></li>
              <li><a href="#visit">Before you come</a></li>
            </ul>
          </div>
          <div>
            <h4>Emergency</h4>
            <ul>
              <li><a className="lp-footer-tel" href="tel:1122"><Phone size={14} aria-hidden="true" /> Rescue 1122</a></li>
              <li><a className="lp-footer-tel" href="tel:115"><Phone size={14} aria-hidden="true" /> Edhi ambulance 115</a></li>
              <li><span>The OPD is for non-emergency visits.</span></li>
            </ul>
          </div>
        </div>
        <div className="lp-footer-base">
          <span>Smart Digital Queue Management System for Hospital OPD · Final Year Project</span>
          <Link to="/login">Staff &amp; admin sign in</Link>
        </div>
      </footer>
      <SmartOPDAssistant placement="public" />
    </div>
  );
}
