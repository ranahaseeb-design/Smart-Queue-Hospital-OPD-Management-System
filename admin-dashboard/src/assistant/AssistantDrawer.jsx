// Smart OPD Care Navigator drawer (380 px panel, expandable; full screen on phones). Every answer is
// streamed from POST /api/ai-assistant/chat/stream: Claude with live tools, or — without a Claude
// key — the offline engine (small talk, FAQ and the same live tools). Cards under each reply are real data with real
// actions: open a token pass, book here, confirm & get token, call 1122, sign in.
import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion';
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  BrainCircuit,
  Building2,
  CalendarClock,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  FileText,
  LogIn,
  MapPin,
  Maximize2,
  Mic,
  MicOff,
  Minimize2,
  Navigation,
  Phone,
  RefreshCw,
  RotateCcw,
  Sparkles,
  Square,
  Stethoscope,
  ThumbsDown,
  ThumbsUp,
  Ticket,
  Trash2,
  Volume2,
  VolumeX,
  X,
  XCircle,
} from 'lucide-react';
import { AREAS } from '../patient/geo.js';
import { assistantApi, storedPatientUser } from './assistantApi.js';
import { QUICK_ACTIONS, UI_TEXT, clockTime, engineLabel, historyForServer, parseReply, plainText, waitLabel } from './format.js';

const CHAT_KEY = 'smartopd.assistant.chat';
const LANG_KEY = 'smartopd.assistant.lang';
let idSeq = 0;
const newId = () => `${Date.now().toString(36)}-${(idSeq += 1)}`;

function loadChat() {
  try {
    const list = JSON.parse(window.sessionStorage.getItem(CHAT_KEY) || '[]');
    return Array.isArray(list) ? list.filter((m) => m && !m.pendingError && !m.streaming) : [];
  } catch {
    return [];
  }
}
function saveChat(messages) {
  try {
    window.sessionStorage.setItem(CHAT_KEY, JSON.stringify(messages.slice(-40)));
  } catch {
    /* storage blocked: the chat still works for this page */
  }
}
function loadLang() {
  try {
    return window.localStorage.getItem(LANG_KEY) === 'ur' ? 'ur' : 'en';
  } catch {
    return 'en';
  }
}

// ---- reply text ---------------------------------------------------------------------------------
function ReplyText({ text }) {
  return parseReply(text).map((b, i) =>
    b.type === 'list' ? (
      <ul key={i} className="sa-list">
        {b.items.map((segs, j) => (
          <li key={j}>{segs.map((s, k) => (s.bold ? <strong key={k}>{s.text}</strong> : <span key={k}>{s.text}</span>))}</li>
        ))}
      </ul>
    ) : (
      <p key={i}>{b.segments.map((s, k) => (s.bold ? <strong key={k}>{s.text}</strong> : <span key={k}>{s.text}</span>))}</p>
    )
  );
}

// ---- cards ----------------------------------------------------------------------------------------
function EmergencyCard({ emergency, lang }) {
  return (
    <div className="sa-emergency" role="alert">
      <div className="sa-emergency-head">
        <span className="sa-emergency-icon" aria-hidden="true"><AlertTriangle size={18} /></span>
        <strong>{lang === 'ur' ? 'Emergency Alert' : 'Emergency Alert'}</strong>
      </div>
      <p>{emergency.message}</p>
      {emergency.redFlags?.length > 0 && (
        <ul className="sa-emergency-flags">
          {emergency.redFlags.map((f) => <li key={f}>{f}</li>)}
        </ul>
      )}
      <div className="sa-emergency-actions">
        {emergency.contacts.map((c) => (
          <a key={c.number} className="sa-btn sa-btn--danger" href={`tel:${c.number}`}>
            <Phone size={15} aria-hidden="true" /> {lang === 'ur' ? `Call karein: ${c.label}` : `Call ${c.label}`}
          </a>
        ))}
      </div>
    </div>
  );
}

function TokensCard({ card, lang, act }) {
  if (!card.items.length) {
    return (
      <div className="sa-card">
        <p className="sa-card-muted">{lang === 'ur' ? 'Aaj koi active token nahi.' : 'No active token today.'}</p>
        <button type="button" className="sa-btn sa-btn--primary" onClick={() => act.intent('book_token', null, lang === 'ur' ? 'Token book karein' : 'Book a token')}>
          <Ticket size={15} aria-hidden="true" /> {lang === 'ur' ? 'Token book karein' : 'Book a token'}
        </button>
      </div>
    );
  }
  return (
    <div className="sa-card sa-card--stack">
      {card.items.map((t) => (
        <div key={t.id} className={`sa-token${t.status === 'CALLED' ? ' is-called' : ''}`}>
          <div className="sa-token-top">
            <span className="sa-token-no">{t.displayNumber}</span>
            <span className={`sa-chip sa-chip--${String(t.status).toLowerCase()}`}>{t.status.replace('_', ' ')}</span>
          </div>
          {t.status === 'WAITING' && (
            <div className="sa-token-stats">
              <span><small>{lang === 'ur' ? 'Number' : 'Position'}</small><b>{t.position ?? '—'}</b></span>
              <span><small>{lang === 'ur' ? 'Pehle' : 'Ahead'}</small><b>{t.patientsAhead ?? '—'}</b></span>
              <span className="is-ai"><small>{lang === 'ur' ? 'AI intezar' : 'AI wait'}</small><b>{waitLabel(t.estimatedWaitMinutes, lang)}</b></span>
            </div>
          )}
          <p className="sa-card-muted">
            {[t.doctor, t.room, t.branch].filter(Boolean).join(' · ')}
            {t.nowServing ? ` · ${lang === 'ur' ? 'abhi' : 'now serving'} ${t.nowServing}` : ''}
          </p>
          <button type="button" className="sa-btn sa-btn--ghost" onClick={() => act.openToken(t.id)}>
            <Ticket size={15} aria-hidden="true" /> {lang === 'ur' ? 'Token pass kholein' : 'Open token pass'}
          </button>
        </div>
      ))}
    </div>
  );
}

function LocationPicker({ lang, onPick, busy }) {
  const [note, setNote] = useState(null);
  const useMine = () => {
    if (!navigator.geolocation) {
      setNote(lang === 'ur' ? 'Is browser mein location dastyab nahi; neeche area chunein.' : 'Location is not available in this browser; pick an area below.');
      return;
    }
    setNote(lang === 'ur' ? 'Location li ja rahi hai…' : 'Getting your location…');
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setNote(null);
        onPick({ lat: pos.coords.latitude, lng: pos.coords.longitude, label: lang === 'ur' ? 'Meri location' : 'My location' });
      },
      () => setNote(lang === 'ur' ? 'Location ki ijazat nahi mili; neeche area chunein.' : 'Location permission was not given; pick an area below.'),
      { timeout: 8000, maximumAge: 300000 }
    );
  };
  return (
    <div className="sa-locpick">
      <span className="sa-card-label"><MapPin size={13} aria-hidden="true" /> {lang === 'ur' ? 'Fasla shamil karein' : 'Add distance from'}</span>
      <div className="sa-chips sa-chips--tight">
        <button type="button" className="sa-chip-btn" disabled={busy} onClick={useMine}><Navigation size={12} aria-hidden="true" /> {lang === 'ur' ? 'Meri location' : 'My location'}</button>
        {AREAS.map((a) => (
          <button key={a.id} type="button" className="sa-chip-btn" disabled={busy} onClick={() => onPick({ lat: a.lat, lng: a.lng, label: a.name })}>{a.name}</button>
        ))}
      </div>
      {note && <p className="sa-card-muted" aria-live="polite">{note}</p>}
    </div>
  );
}

function BranchesCard({ card, lang, act, busy, location }) {
  const [picking, setPicking] = useState(false);
  const label = engineLabel(card.engine);
  return (
    <div className="sa-card">
      <div className="sa-card-head">
        <span className="sa-card-title"><Building2 size={15} aria-hidden="true" /> {lang === 'ur' ? 'Kam intezar' : 'Shortest wait'} · {card.specialty}</span>
        {label && <span className="sa-ai-tag" title="Wait predicted for a patient joining now"><BrainCircuit size={12} aria-hidden="true" /> {label}</span>}
      </div>
      {card.items.length === 0 ? (
        <p className="sa-card-muted">{lang === 'ur' ? 'Is specialty ka koi doctor abhi mareez nahi le raha.' : 'No doctor of this specialty is taking patients right now.'}</p>
      ) : (
        <ol className="sa-rank">
          {card.items.map((b) => (
            <li key={`${b.branchId}-${b.doctorId}`} className={b.rank === 1 ? 'is-best' : ''}>
              <span className="sa-rank-no">{b.rank}</span>
              <span className="sa-rank-main">
                <b>{b.branchName}</b>
                <small>{b.doctorName}{b.distanceKm !== null ? ` · ${b.distanceKm} km` : ''}{b.congestionLevel !== 'NORMAL' ? ` · ${b.congestionLevel.toLowerCase()}` : ''}</small>
              </span>
              <span className="sa-rank-wait">{waitLabel(b.predictedWaitMinutes, lang)}</span>
              <button
                type="button"
                className="sa-btn sa-btn--mini"
                disabled={busy}
                onClick={() => act.intent('book_token', { doctorId: b.doctorId }, lang === 'ur' ? `${b.branchName} mein token book karein` : `Book at ${b.branchName}`)}
              >
                {lang === 'ur' ? 'Book' : 'Book here'}
              </button>
            </li>
          ))}
        </ol>
      )}
      {card.specialties?.length > 1 && (
        <div className="sa-chips sa-chips--tight" aria-label="Compare another specialty">
          {card.specialties.filter((s) => s !== card.specialty).map((s) => (
            <button key={s} type="button" className="sa-chip-btn" disabled={busy} onClick={() => act.intent('shortest_wait', { specialty: s }, lang === 'ur' ? `${s} mein kam intezar` : `Shortest wait for ${s}`)}>{s}</button>
          ))}
        </div>
      )}
      {location ? (
        <p className="sa-card-muted"><MapPin size={12} aria-hidden="true" /> {lang === 'ur' ? `Fasla ${location.label} se` : `Distance from ${location.label}`} · <button type="button" className="sa-linkbtn" onClick={() => setPicking((v) => !v)}>{lang === 'ur' ? 'badlein' : 'change'}</button></p>
      ) : card.fromArea && !picking ? (
        <p className="sa-card-muted"><MapPin size={12} aria-hidden="true" /> {lang === 'ur' ? `Fasla ${card.fromArea} se` : `Distance from ${card.fromArea}`} · <button type="button" className="sa-linkbtn" onClick={() => setPicking(true)}>{lang === 'ur' ? 'badlein' : 'change'}</button></p>
      ) : !picking ? (
        <button type="button" className="sa-linkbtn" onClick={() => setPicking(true)}><MapPin size={12} aria-hidden="true" /> {lang === 'ur' ? 'Fasla bhi dekhein' : 'Add distance (use my location)'}</button>
      ) : null}
      {picking && <LocationPicker lang={lang} busy={busy} onPick={(loc) => { setPicking(false); act.setLocation(loc, card.specialty); }} />}
    </div>
  );
}

function RoutingCard({ card, lang, act, busy }) {
  return (
    <div className="sa-card">
      <div className="sa-card-head">
        <span className="sa-card-title"><Stethoscope size={15} aria-hidden="true" /> {lang === 'ur' ? 'Mashwara shuda department' : 'Suggested department'}</span>
      </div>
      {card.suggestions.map((s, i) => (
        <div key={s.specialty} className={`sa-route${i === 0 ? ' is-first' : ''}`}>
          <div className="sa-route-head">
            <b>{s.specialty}</b>
            {i === 0 && <span className="sa-chip sa-chip--best">{lang === 'ur' ? 'Behtareen' : 'Best match'}</span>}
          </div>
          <small>{s.reason}{s.branches?.length ? ` · ${s.branches.join(', ')}` : ''}</small>
          {!card.emergency && (
            <div className="sa-route-actions">
              <button type="button" className="sa-btn sa-btn--ghost sa-btn--sm" disabled={busy} onClick={() => act.intent('shortest_wait', { specialty: s.specialty }, lang === 'ur' ? `${s.specialty} mein kam intezar` : `Shortest wait for ${s.specialty}`)}>
                <Clock size={14} aria-hidden="true" /> {lang === 'ur' ? 'Kam intezar' : 'Shortest wait'}
              </button>
              <button type="button" className="sa-btn sa-btn--primary sa-btn--sm" disabled={busy} onClick={() => act.intent('book_token', { specialty: s.specialty }, lang === 'ur' ? `${s.specialty} ka token book karein` : `Book ${s.specialty}`)}>
                <Ticket size={14} aria-hidden="true" /> {lang === 'ur' ? 'Token book' : 'Book token'}
              </button>
            </div>
          )}
        </div>
      ))}
      <p className="sa-disclaimer"><Sparkles size={12} aria-hidden="true" /> {card.disclaimer}</p>
    </div>
  );
}

const UNAVAILABLE = {
  en: { SESSION_ENDED: "The doctor's session has ended for today.", SESSION_FULL: 'This session is full.', NOT_SCHEDULED: 'Not scheduled today.', INACTIVE: 'Not taking patients.' },
  ur: { SESSION_ENDED: 'Doctor ka aaj ka session khatam ho gaya.', SESSION_FULL: 'Yeh session bhar chuka hai.', NOT_SCHEDULED: 'Aaj schedule nahi.', INACTIVE: 'Mareez nahi le rahe.' },
};

function BookingCard({ card, lang, act, busy, confirming }) {
  const p = card.proposal;
  return (
    <div className="sa-card sa-booking">
      <div className="sa-card-head">
        <span className="sa-card-title"><Ticket size={15} aria-hidden="true" /> {lang === 'ur' ? 'Token booking' : 'Token booking'}</span>
        {p.estimateSource && <span className="sa-ai-tag"><BrainCircuit size={12} aria-hidden="true" /> {p.estimateSource === 'baseline' ? 'Baseline' : p.estimateSource}</span>}
      </div>
      <div className="sa-booking-doc">
        <b>{p.doctorName}</b>
        <small>{p.specialty} · {p.branchName}{p.room ? ` · ${p.room}` : ''}{p.session ? ` · ${p.session}` : ''}</small>
      </div>
      <div className="sa-token-stats">
        <span><small>{lang === 'ur' ? 'Line mein' : 'In queue'}</small><b>{p.queueLength}</b></span>
        <span className="is-ai"><small>{lang === 'ur' ? 'AI intezar' : 'AI wait'}</small><b>{waitLabel(p.predictedWaitMinutes, lang)}</b></span>
      </div>
      {p.reason && <p className="sa-card-muted">{p.reason}</p>}
      {p.alreadyHasToken ? (
        <button type="button" className="sa-btn sa-btn--ghost" onClick={() => act.openToken(p.alreadyHasToken.id)}>
          <Ticket size={15} aria-hidden="true" /> {lang === 'ur' ? `Token ${p.alreadyHasToken.displayNumber} kholein` : `Open token ${p.alreadyHasToken.displayNumber}`}
        </button>
      ) : p.acceptingNow ? (
        <button type="button" className="sa-btn sa-btn--primary sa-btn--block" disabled={busy || confirming} onClick={() => act.confirm(p)}>
          {confirming ? <span className="sa-spinner" aria-hidden="true" /> : <CheckCircle2 size={16} aria-hidden="true" />}
          {confirming ? (lang === 'ur' ? 'Token ban raha hai…' : 'Issuing token…') : 'Confirm & get token'}
        </button>
      ) : (
        <>
          <p className="sa-card-muted">{(UNAVAILABLE[lang] || UNAVAILABLE.en)[p.unavailableReason] || ''}</p>
          <button type="button" className="sa-btn sa-btn--ghost" disabled={busy} onClick={() => act.intent('shortest_wait', { specialty: p.specialty }, lang === 'ur' ? 'Doosri branches dekhein' : 'See other branches')}>
            <Building2 size={15} aria-hidden="true" /> {lang === 'ur' ? 'Doosri branches' : 'See other branches'}
          </button>
        </>
      )}
    </div>
  );
}

function SpecialtiesCard({ card, lang, act, busy }) {
  return (
    <div className="sa-card">
      <span className="sa-card-label">{lang === 'ur' ? 'Department chunein' : 'Choose a department'}</span>
      <div className="sa-chips">
        {card.items.map((s) => (
          <button key={s} type="button" className="sa-chip-btn" disabled={busy} onClick={() => act.intent('book_token', { specialty: s }, lang === 'ur' ? `${s} ka token` : `Book ${s}`)}>{s}</button>
        ))}
      </div>
      <button type="button" className="sa-linkbtn" disabled={busy} onClick={() => act.intent('choose_department', null, lang === 'ur' ? 'Mujhe department nahi pata' : "I'm not sure which department")}>
        {lang === 'ur' ? 'Pata nahi? Alamaat batayein' : 'Not sure? Describe your symptoms'}
      </button>
    </div>
  );
}

function TimingsCard({ card, lang }) {
  const day = card.dayName ? card.dayName.charAt(0).toUpperCase() + card.dayName.slice(1) : '';
  return (
    <div className="sa-card">
      <div className="sa-card-head">
        <span className="sa-card-title"><CalendarClock size={15} aria-hidden="true" /> {lang === 'ur' ? 'OPD auqaat' : 'OPD timings'} · {day}{card.specialty ? ` · ${card.specialty}` : ''}</span>
      </div>
      {card.items.length === 0 ? (
        <p className="sa-card-muted">{lang === 'ur' ? 'Is din koi session nahi.' : 'No sessions that day.'}</p>
      ) : (
        <div className="sa-timings">
          {card.items.map((b) => (
            <details key={b.branchName} className="sa-timing">
              <summary>
                <b>{b.branchName}</b>
                <span className="sa-timing-hours">{b.opens}–{b.closes}</span>
              </summary>
              <ul>
                {b.sessions.map((s, i) => (
                  <li key={i}>
                    <span>{s.specialty}</span>
                    <small>{s.doctorName}{s.room ? ` · ${s.room}` : ''}</small>
                    <span className="sa-mono">{s.start}–{s.end}</span>
                  </li>
                ))}
              </ul>
            </details>
          ))}
        </div>
      )}
      <span className="sa-card-label"><FileText size={13} aria-hidden="true" /> {lang === 'ur' ? 'Sath laayein' : 'Bring with you'}</span>
      <ul className="sa-checklist">
        {card.checklist.map((c) => <li key={c}><CheckCircle2 size={14} aria-hidden="true" /> {c}</li>)}
      </ul>
      {card.tips?.map((t) => <p key={t} className="sa-card-muted">{t}</p>)}
    </div>
  );
}

function SignInCard({ card, lang, act }) {
  return (
    <div className="sa-card sa-card--row">
      <p className="sa-card-muted">{card.text}</p>
      <button type="button" className="sa-btn sa-btn--primary sa-btn--sm" onClick={act.signIn}>
        <LogIn size={14} aria-hidden="true" /> {lang === 'ur' ? 'Sign in' : 'Sign in'}
      </button>
    </div>
  );
}

function NoticeCard({ card, act }) {
  return (
    <div className={`sa-card sa-notice sa-notice--${card.tone || 'info'}`}>
      <p>{card.text}</p>
      {card.link && (
        <button type="button" className="sa-btn sa-btn--ghost sa-btn--sm" onClick={() => act.go(card.link.to)}>{card.link.label}</button>
      )}
    </div>
  );
}

function BranchListCard({ card, lang, act, busy }) {
  return (
    <div className="sa-card sa-card--stack">
      {card.items.map((b) => (
        <div key={b.branchId} className="sa-branch">
          <div className="sa-route-head">
            <b><Building2 size={14} aria-hidden="true" /> {b.name}</b>
            <span className="sa-chip">{b.waitingNow} {lang === 'ur' ? 'intezar mein' : 'waiting'}</span>
          </div>
          <small>{b.address}{b.distanceKm !== null && b.distanceKm !== undefined ? ` · ${b.distanceKm} km` : ''}</small>
          <div className="sa-chips sa-chips--tight">
            {b.specialties.map((s) => (
              <button key={s} type="button" className="sa-chip-btn" disabled={busy} onClick={() => act.intent('book_token', { specialty: s, branchName: b.name }, lang === 'ur' ? `${b.name} mein ${s} ka token` : `Book ${s} at ${b.name}`)}>{s}</button>
            ))}
          </div>
          <a className="sa-linkbtn" href={b.mapUrl} target="_blank" rel="noopener noreferrer"><MapPin size={12} aria-hidden="true" /> {lang === 'ur' ? 'Naqsha kholein' : 'Open in Maps'}</a>
        </div>
      ))}
    </div>
  );
}

function DoctorsCard({ card, lang, act, busy }) {
  const reasons = UNAVAILABLE[lang] || UNAVAILABLE.en;
  return (
    <div className="sa-card">
      <div className="sa-card-head">
        <span className="sa-card-title"><Stethoscope size={15} aria-hidden="true" /> {lang === 'ur' ? 'Doctors' : 'Doctors'}{card.specialty ? ` · ${card.specialty}` : ''}{card.branchName ? ` · ${card.branchName}` : ''}</span>
      </div>
      {card.items.length === 0 ? (
        <p className="sa-card-muted">{lang === 'ur' ? 'Koi doctor nahi mila.' : 'No doctor found.'}</p>
      ) : (
        <ul className="sa-doctors">
          {card.items.map((d) => (
            <li key={d.doctorId}>
              <span className="sa-rank-main">
                <b>{d.name}</b>
                <small>{[d.specialty, d.branchName, d.room, d.session].filter(Boolean).join(' · ')}</small>
                {!d.acceptingNow && <small className="sa-muted-line">{reasons[d.unavailableReason] || (lang === 'ur' ? 'Abhi token nahi' : 'Not taking tokens now')}</small>}
              </span>
              {d.acceptingNow ? (
                <>
                  <span className="sa-rank-wait" title={lang === 'ur' ? `${d.queueLength} line mein` : `${d.queueLength} in queue`}>{waitLabel(d.predictedWaitMinutes, lang)}</span>
                  <button type="button" className="sa-btn sa-btn--mini" disabled={busy} onClick={() => act.intent('book_token', { doctorId: d.doctorId }, lang === 'ur' ? `${d.name} ka token` : `Book with ${d.name}`)}>
                    {lang === 'ur' ? 'Book' : 'Book'}
                  </button>
                </>
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function AppointmentsCard({ card, lang, act }) {
  return (
    <div className="sa-card sa-card--stack">
      {card.items.length === 0 ? (
        <p className="sa-card-muted">{lang === 'ur' ? 'Koi aane wali appointment nahi.' : 'No upcoming appointments.'}</p>
      ) : (
        card.items.map((a) => (
          <div key={a.id} className="sa-branch">
            <div className="sa-route-head">
              <b><CalendarClock size={14} aria-hidden="true" /> {a.slotStart.replace('T', ' ').slice(0, 16)}</b>
              <span className="sa-chip">{a.status.replace('_', ' ')}</span>
            </div>
            <small>{a.doctor} · {a.specialty} · {a.branch}</small>
          </div>
        ))
      )}
      <button type="button" className="sa-btn sa-btn--ghost sa-btn--sm" onClick={() => act.go('/patient/appointments')}>
        <CalendarClock size={14} aria-hidden="true" /> {lang === 'ur' ? 'Appointments page kholein' : 'Open Appointments'}
      </button>
    </div>
  );
}

function CancelCard({ card, lang, act }) {
  const [asking, setAsking] = useState(null);
  const [state, setState] = useState({}); // id -> 'working' | 'done' | error text
  const cancel = async (tk) => {
    setAsking(null);
    setState((s) => ({ ...s, [tk.id]: 'working' }));
    const result = await act.cancelToken(tk);
    setState((s) => ({ ...s, [tk.id]: result === true ? 'done' : result }));
  };
  if (!card.items.length) {
    return <div className="sa-card"><p className="sa-card-muted">{lang === 'ur' ? 'Koi waiting token nahi.' : 'No waiting token to cancel.'}</p></div>;
  }
  return (
    <div className="sa-card sa-card--stack">
      {card.items.map((tk) => {
        const st = state[tk.id];
        return (
          <div key={tk.id} className="sa-token">
            <div className="sa-token-top">
              <span className="sa-token-no">{tk.displayNumber}</span>
              {st === 'done' && <span className="sa-chip sa-chip--cancelled">{lang === 'ur' ? 'Cancel ho gaya' : 'Cancelled'}</span>}
            </div>
            <p className="sa-card-muted">{[tk.doctor, tk.room, tk.branch].filter(Boolean).join(' · ')}{tk.position ? ` · #${tk.position}` : ''}</p>
            {st && st !== 'working' && st !== 'done' && <p className="sa-card-error" role="alert">{st}</p>}
            {st !== 'done' && (asking === tk.id ? (
              <div className="sa-confirm">
                <span>{lang === 'ur' ? `${tk.displayNumber} cancel karein? Yeh wapas nahi hoga.` : `Cancel ${tk.displayNumber}? This cannot be undone.`}</span>
                <button type="button" className="sa-btn sa-btn--danger sa-btn--sm" onClick={() => cancel(tk)}>{lang === 'ur' ? 'Haan, cancel' : 'Yes, cancel'}</button>
                <button type="button" className="sa-btn sa-btn--ghost sa-btn--sm" onClick={() => setAsking(null)}>{lang === 'ur' ? 'Nahi' : 'Keep it'}</button>
              </div>
            ) : (
              <button type="button" className="sa-btn sa-btn--ghost sa-btn--sm" disabled={st === 'working'} onClick={() => setAsking(tk.id)}>
                {st === 'working' ? <span className="sa-spinner" aria-hidden="true" /> : <XCircle size={14} aria-hidden="true" />} {lang === 'ur' ? 'Token cancel karein' : 'Cancel token'}
              </button>
            ))}
          </div>
        );
      })}
    </div>
  );
}

function Card(props) {
  switch (props.card.type) {
    case 'tokens': return <TokensCard {...props} />;
    case 'branches': return <BranchesCard {...props} />;
    case 'routing': return <RoutingCard {...props} />;
    case 'booking': return <BookingCard {...props} />;
    case 'specialties': return <SpecialtiesCard {...props} />;
    case 'timings': return <TimingsCard {...props} />;
    case 'signin': return <SignInCard {...props} />;
    case 'notice': return <NoticeCard {...props} />;
    case 'branchlist': return <BranchListCard {...props} />;
    case 'doctors': return <DoctorsCard {...props} />;
    case 'appointments': return <AppointmentsCard {...props} />;
    case 'cancel': return <CancelCard {...props} />;
    default: return null;
  }
}

// ---- message toolbar -------------------------------------------------------------------------------
function MessageTools({ m, t, lang, canRegenerate, busy, onRegenerate, onFeedback, speakingId, onSpeak }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(plainText(m.text));
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      /* clipboard blocked */
    }
  };
  const canSpeak = typeof window !== 'undefined' && 'speechSynthesis' in window;
  const speaking = speakingId === m.id;
  return (
    <div className="sa-tools" role="group" aria-label={lang === 'ur' ? 'Jawab ke options' : 'Answer options'}>
      <span className="sa-time">{clockTime(m.at)}</span>
      <button type="button" className="sa-tool" onClick={copy} aria-label={copied ? t.copied : t.copy} title={copied ? t.copied : t.copy}>
        {copied ? <Check size={14} /> : <Copy size={14} />}
      </button>
      {canSpeak && (
        <button type="button" className={`sa-tool${speaking ? ' is-on' : ''}`} onClick={() => onSpeak(m)} aria-label={speaking ? t.stopSpeaking : t.speak} title={speaking ? t.stopSpeaking : t.speak} aria-pressed={speaking}>
          {speaking ? <VolumeX size={14} /> : <Volume2 size={14} />}
        </button>
      )}
      {!m.local && (
        <>
          <button type="button" className={`sa-tool${m.feedback === 'up' ? ' is-on' : ''}`} onClick={() => onFeedback(m, 'up')} disabled={Boolean(m.feedback)} aria-label={t.good} title={m.feedback ? t.thanksFeedback : t.good} aria-pressed={m.feedback === 'up'}>
            <ThumbsUp size={14} />
          </button>
          <button type="button" className={`sa-tool${m.feedback === 'down' ? ' is-on' : ''}`} onClick={() => onFeedback(m, 'down')} disabled={Boolean(m.feedback)} aria-label={t.bad} title={m.feedback ? t.thanksFeedback : t.bad} aria-pressed={m.feedback === 'down'}>
            <ThumbsDown size={14} />
          </button>
        </>
      )}
      {canRegenerate && (
        <button type="button" className="sa-tool" onClick={onRegenerate} disabled={busy} aria-label={t.regenerate} title={t.regenerate}>
          <RefreshCw size={14} />
        </button>
      )}
    </div>
  );
}

const SpeechRecognitionImpl = typeof window !== 'undefined' ? window.SpeechRecognition || window.webkitSpeechRecognition : null;

// ---- drawer -----------------------------------------------------------------------------------------
export default function AssistantDrawer({ open, onClose, placement, pending, onPendingDone }) {
  const navigate = useNavigate();
  const reduce = useReducedMotion();
  const [lang, setLang] = useState(loadLang);
  const [messages, setMessages] = useState(loadChat);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [toolLabel, setToolLabel] = useState(null);
  const [confirming, setConfirming] = useState(null);
  const [engine, setEngine] = useState(null); // 'ai' | 'offline' | null (unknown)
  const [location, setLocationState] = useState(null); // in memory only (NFR-05)
  const [wide, setWide] = useState(false);
  const [atBottom, setAtBottom] = useState(true);
  const [listening, setListening] = useState(false);
  const [speakingId, setSpeakingId] = useState(null);
  const listRef = useRef(null);
  const inputRef = useRef(null);
  const abortRef = useRef(null);
  const recogRef = useRef(null);
  const user = storedPatientUser();
  const t = UI_TEXT[lang];

  useEffect(() => saveChat(messages), [messages]);
  useEffect(() => {
    try {
      window.localStorage.setItem(LANG_KEY, lang);
    } catch {
      /* ignore */
    }
  }, [lang]);

  useEffect(() => {
    if (!open) return;
    assistantApi.status().then((s) => setEngine(s.mode)).catch(() => setEngine(null));
    const id = window.setTimeout(() => inputRef.current?.focus(), 180);
    const onKey = (e) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.clearTimeout(id);
      window.removeEventListener('keydown', onKey);
    };
  }, [open, onClose]);

  // Closing the drawer stops an answer in progress, the microphone and read-aloud.
  useEffect(() => {
    if (open) return undefined;
    abortRef.current?.abort();
    recogRef.current?.abort?.();
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) window.speechSynthesis.cancel();
    return undefined;
  }, [open]);
  useEffect(() => () => {
    abortRef.current?.abort();
    recogRef.current?.abort?.();
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) window.speechSynthesis.cancel();
  }, []);

  const scrollToBottom = useCallback(
    (smooth = true) => {
      const el = listRef.current;
      if (el && typeof el.scrollTo === 'function') el.scrollTo({ top: el.scrollHeight, behavior: smooth && !reduce ? 'smooth' : 'auto' });
    },
    [reduce]
  );
  // Follow the conversation only while the reader is at the bottom (reading older answers is not interrupted).
  useEffect(() => {
    if (atBottom) scrollToBottom(!busy);
  }, [messages, busy, toolLabel, atBottom, scrollToBottom]);
  // Only the reader scrolling up stops the auto-follow; content growing under a streaming answer
  // (or a smooth scroll still running) does not.
  const lastTopRef = useRef(0);
  const onScroll = () => {
    const el = listRef.current;
    if (!el) return;
    const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
    if (nearBottom) setAtBottom(true);
    else if (el.scrollTop < lastTopRef.current - 4) setAtBottom(false);
    lastTopRef.current = el.scrollTop;
  };

  /** Send the conversation (already holding the new user turn) and stream the answer into it. */
  const request = useCallback(
    async (conversation, { intent = null, params = null, loc = location } = {}) => {
      setBusy(true);
      setToolLabel(null);
      setAtBottom(true);
      const controller = new AbortController();
      abortRef.current = controller;
      const botId = newId();
      const question = [...conversation].reverse().find((m) => m.role === 'user')?.text || '';
      let started = false;
      // State updaters stay pure (React may run them twice): the placeholder is added once, then patched.
      const placeholder = { id: botId, role: 'assistant', text: '', cards: [], streaming: true, at: Date.now(), question };
      const patchBot = (fn) => {
        if (!started) {
          started = true;
          setMessages((prev) => (prev.some((m) => m.id === botId) ? prev : [...prev, placeholder]));
        }
        setMessages((prev) => prev.map((m) => (m.id === botId ? fn(m) : m)));
      };
      setMessages(conversation);
      try {
        const res = await assistantApi.chatStream(
          {
            messages: historyForServer(conversation),
            intent: intent || undefined,
            params: params || undefined,
            lang,
            location: loc ? { lat: loc.lat, lng: loc.lng } : undefined,
          },
          {
            signal: controller.signal,
            onDelta: (text) => patchBot((m) => ({ ...m, text: m.text + text })),
            onTool: (name) => setToolLabel(t.tools[name] || t.thinking),
            onReset: () => started && patchBot((m) => ({ ...m, text: '' })),
          }
        );
        if (res.mode === 'ai') setEngine('ai');
        else if (res.notice) setEngine('offline');
        patchBot((m) => ({
          ...m,
          text: res.reply,
          cards: res.cards || [],
          emergency: res.emergency || null,
          notice: res.notice || null,
          mode: res.mode,
          topic: res.topic || null,
          streaming: false,
        }));
      } catch (err) {
        if (controller.signal.aborted) {
          // Stopped by the patient: keep what was written so far.
          setMessages((prev) => {
            const bot = prev.find((m) => m.id === botId);
            if (bot && bot.text.trim()) return prev.map((m) => (m.id === botId ? { ...m, text: `${m.text.trim()} …`, streaming: false, stopped: true, local: true } : m));
            return [...prev.filter((m) => m.id !== botId), { id: botId, role: 'assistant', local: true, text: t.stopped, at: Date.now() }];
          });
        } else {
          setMessages((prev) => [
            ...prev.filter((m) => m.id !== botId),
            { id: botId, role: 'assistant', local: true, pendingError: true, text: err.message, retry: { intent, params }, at: Date.now() },
          ]);
        }
      } finally {
        if (abortRef.current === controller) abortRef.current = null;
        setBusy(false);
        setToolLabel(null);
      }
    },
    [lang, location, t]
  );

  const send = useCallback(
    ({ text, intent = null, params = null, loc } = {}) => {
      const body = String(text || '').trim();
      if (!body || busy) return;
      const next = [...messages.filter((m) => !m.pendingError), { id: newId(), role: 'user', text: body, at: Date.now(), intent, params }];
      request(next, { intent, params, loc });
    },
    [busy, messages, request]
  );

  const stop = () => abortRef.current?.abort();

  const retry = (msg) => {
    const conversation = messages.filter((m) => m.id !== msg.id);
    request(conversation, msg.retry || {});
  };

  /** Ask the last question again (drops the last answer). */
  const regenerate = () => {
    let i = messages.length - 1;
    while (i >= 0 && messages[i].role !== 'user') i -= 1;
    if (i < 0 || busy) return;
    const lastUser = messages[i];
    request(messages.slice(0, i + 1), { intent: lastUser.intent || null, params: lastUser.params || null });
  };

  const feedback = (m, rating) => {
    setMessages((prev) => prev.map((x) => (x.id === m.id ? { ...x, feedback: rating } : x)));
    assistantApi
      .feedback({ rating, question: (m.question || '').slice(0, 2000), reply: plainText(m.text).slice(0, 6000), mode: m.mode === 'ai' ? 'ai' : 'offline', topic: m.topic || undefined, lang })
      .catch(() => {
        /* feedback is best effort */
      });
  };

  const speak = (m) => {
    if (!('speechSynthesis' in window)) return;
    const synth = window.speechSynthesis;
    synth.cancel();
    if (speakingId === m.id) {
      setSpeakingId(null);
      return;
    }
    const u = new window.SpeechSynthesisUtterance(plainText(m.text).replace(/^- /gm, ''));
    u.lang = lang === 'ur' ? 'ur-PK' : 'en-US';
    u.rate = 1;
    u.onend = () => setSpeakingId((id) => (id === m.id ? null : id));
    u.onerror = u.onend;
    setSpeakingId(m.id);
    synth.speak(u);
  };

  const toggleVoice = () => {
    if (!SpeechRecognitionImpl) return;
    if (listening) {
      recogRef.current?.stop();
      return;
    }
    const r = new SpeechRecognitionImpl();
    r.lang = lang === 'ur' ? 'ur-PK' : 'en-US';
    r.interimResults = true;
    r.maxAlternatives = 1;
    const base = input ? `${input.trim()} ` : '';
    r.onresult = (e) => {
      let text = '';
      for (let i = 0; i < e.results.length; i += 1) text += e.results[i][0].transcript;
      setInput((base + text).slice(0, 2000));
    };
    r.onend = () => {
      setListening(false);
      recogRef.current = null;
      inputRef.current?.focus();
    };
    r.onerror = r.onend;
    recogRef.current = r;
    setListening(true);
    r.start();
  };

  const runQuick = useCallback(
    (intent) => {
      const qa = QUICK_ACTIONS.find((q) => q.intent === intent);
      if (qa) send({ text: qa[lang], intent });
    },
    [lang, send]
  );

  // Opened from another screen with an action (e.g. the portal's "Ask AI" link).
  useEffect(() => {
    if (!open || !pending || busy) return;
    if (pending.intent) runQuick(pending.intent);
    else if (pending.text) send({ text: pending.text });
    onPendingDone();
  }, [open, pending, busy, runQuick, send, onPendingDone]);

  const go = (to) => {
    if (placement === 'patient') {
      navigate(to.replace(/^\/patient/, '') || '/');
    } else {
      const path = to.replace(/^\/patient/, '') || '/';
      window.location.assign(`${path}${path.includes('?') ? '&' : '?'}session=patient`);
    }
  };

  const localReply = (text, cards = []) => setMessages((prev) => [...prev, { id: newId(), role: 'assistant', local: true, text, cards, at: Date.now() }]);

  const act = {
    intent: (intent, params, label) => send({ text: label, intent, params }),
    openToken: (id) => go(`/token/${id}`),
    go,
    signIn: () => {
      onClose();
      if (placement === 'patient') window.location.assign('/login?portal=patient');
      else navigate('/login?portal=patient');
    },
    setLocation: (loc, specialty) => {
      setLocationState(loc);
      send({
        text: lang === 'ur' ? `${loc.label} se fasla ke sath ${specialty}` : `${specialty} with distance from ${loc.label}`,
        intent: 'shortest_wait',
        params: { specialty },
        loc,
      });
    },
    /** Cancel a waiting token after the patient confirmed it in the card. Returns true or an error text. */
    cancelToken: async (tk) => {
      try {
        await assistantApi.cancelToken(tk.id);
        localReply(lang === 'ur' ? `Token **${tk.displayNumber}** cancel ho gaya.` : `Token **${tk.displayNumber}** has been cancelled.`);
        return true;
      } catch (err) {
        if (err.status === 401 || err.status === 403) return lang === 'ur' ? 'Sign in karein, phir dobara koshish karein.' : 'Please sign in, then try again.';
        return err.message;
      }
    },
    confirm: async (p) => {
      setConfirming(p.doctorId);
      try {
        const token = await assistantApi.confirmToken(p.doctorId);
        const wait = token.estimate ? Math.round(token.estimate.minutes) : null;
        const text =
          lang === 'ur'
            ? `Token **${token.displayNumber}** ban gaya: ${token.doctor?.fullName || p.doctorName}, ${token.servicePoint?.name || p.room}, ${token.branch?.name || p.branchName}. Number ${token.position ?? '-'}, andaazan intezar ${waitLabel(wait, 'ur')}.`
            : `Token **${token.displayNumber}** issued with ${token.doctor?.fullName || p.doctorName}, ${token.servicePoint?.name || p.room}, ${token.branch?.name || p.branchName}. Position ${token.position ?? '-'}, predicted wait ${waitLabel(wait, 'en')}.`;
        localReply(text, [
          {
            type: 'tokens',
            items: [
              {
                id: token.id,
                displayNumber: token.displayNumber,
                status: token.status,
                position: token.position,
                patientsAhead: token.patientsAhead,
                estimatedWaitMinutes: wait,
                doctor: token.doctor?.fullName || null,
                room: token.servicePoint?.name || null,
                branch: token.branch?.name || null,
                nowServing: token.nowServing?.displayNumber || null,
              },
            ],
          },
        ]);
      } catch (err) {
        if (err.status === 401 || err.status === 403) {
          localReply(lang === 'ur' ? 'Token ke liye patient portal mein sign in karein.' : 'Please sign in to the patient portal to get a token.', [
            { type: 'signin', text: lang === 'ur' ? 'Sign in karein, phir dobara book karein.' : 'Sign in, then book again.' },
          ]);
        } else {
          localReply(err.message);
        }
      } finally {
        setConfirming(null);
      }
    },
  };

  const clear = () => {
    if ('speechSynthesis' in window) window.speechSynthesis.cancel();
    setSpeakingId(null);
    setMessages([]);
    setInput('');
    inputRef.current?.focus();
  };

  const submit = (e) => {
    e.preventDefault();
    const text = input.trim();
    if (!text || busy) return;
    if (listening) recogRef.current?.stop();
    setInput('');
    send({ text });
  };

  const onKeyDown = (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      submit(e);
    }
  };

  const panelMotion = reduce
    ? { initial: { opacity: 0 }, animate: { opacity: 1 }, exit: { opacity: 0 } }
    : {
        initial: { opacity: 0, y: 24, scale: 0.96 },
        animate: { opacity: 1, y: 0, scale: 1 },
        exit: { opacity: 0, y: 24, scale: 0.96 },
      };

  const lastBotIdx = (() => {
    for (let i = messages.length - 1; i >= 0; i -= 1) if (messages[i].role === 'assistant') return i;
    return -1;
  })();
  const streamingNow = messages.some((m) => m.streaming);

  return (
    <AnimatePresence>
      {open && (
        <motion.section
          key="drawer"
          className={`sa-drawer${wide ? ' is-wide' : ''}`}
          role="dialog"
          aria-modal="false"
          aria-label={t.title}
          {...panelMotion}
          transition={{ type: 'spring', stiffness: 340, damping: 30 }}
        >
          <header className="sa-head">
            <div className="sa-head-row">
              <span className="sa-avatar" aria-hidden="true"><Sparkles size={18} /></span>
              <div className="sa-head-text">
                <h2>{t.title}</h2>
                <span className={`sa-badge${engine === 'offline' ? ' is-offline' : ''}`}>
                  <span className="sa-badge-dot" aria-hidden="true" />
                  {engine === 'offline' ? t.badgeOffline : t.badgeAi}
                </span>
              </div>
              <button type="button" className="sa-icon-btn sa-hide-phone" onClick={() => setWide((v) => !v)} aria-label={wide ? t.collapse : t.expand} title={wide ? t.collapse : t.expand}>
                {wide ? <Minimize2 size={16} /> : <Maximize2 size={16} />}
              </button>
              <button type="button" className="sa-icon-btn" onClick={onClose} aria-label={t.close}>
                <X size={18} />
              </button>
            </div>
            <div className="sa-head-tools">
              <div className="sa-lang" role="radiogroup" aria-label={t.lang}>
                {[['en', 'English'], ['ur', 'Roman Urdu']].map(([code, label]) => (
                  <button key={code} type="button" role="radio" aria-checked={lang === code} className={lang === code ? 'is-on' : ''} onClick={() => setLang(code)}>
                    {lang === code && <motion.span layoutId="saLangPill" className="sa-lang-pill" aria-hidden="true" transition={{ type: 'spring', stiffness: 420, damping: 34 }} />}
                    <span>{label}</span>
                  </button>
                ))}
              </div>
              <button type="button" className="sa-clear" onClick={clear} disabled={!messages.length || busy}>
                <Trash2 size={14} aria-hidden="true" /> {t.clear}
              </button>
            </div>
          </header>

          <div className="sa-body" ref={listRef} onScroll={onScroll} aria-live="polite" aria-busy={busy}>
            <div className="sa-msg sa-msg--bot">
              <div className="sa-bubble"><p>{t.greeting(user?.fullName?.split(' ')[0])}</p></div>
            </div>
            {!messages.length && (
              <div className="sa-quick" role="group" aria-label="Quick actions">
                {QUICK_ACTIONS.map((q, i) => (
                  <motion.button
                    key={q.intent}
                    type="button"
                    className="sa-quick-btn"
                    onClick={() => runQuick(q.intent)}
                    disabled={busy}
                    initial={reduce ? false : { opacity: 0, y: 8 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ delay: reduce ? 0 : 0.05 * i, type: 'spring', stiffness: 360, damping: 28 }}
                  >
                    {q[lang]}
                  </motion.button>
                ))}
              </div>
            )}
            {messages.map((m, idx) => (
              <motion.div
                key={m.id}
                className={`sa-msg sa-msg--${m.role === 'user' ? 'user' : 'bot'}`}
                initial={reduce ? false : { opacity: 0, y: 10 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ type: 'spring', stiffness: 380, damping: 30 }}
              >
                {m.role === 'assistant' && m.emergency && <EmergencyCard emergency={m.emergency} lang={lang} />}
                {m.pendingError ? (
                  <div className="sa-bubble sa-bubble--error" role="alert">
                    <p>{m.text}</p>
                    <button type="button" className="sa-btn sa-btn--ghost sa-btn--sm" onClick={() => retry(m)} disabled={busy}>
                      <RotateCcw size={14} aria-hidden="true" /> {t.retry}
                    </button>
                  </div>
                ) : (
                  <div className={`sa-bubble${m.streaming ? ' is-streaming' : ''}`}>
                    <ReplyText text={m.text} />
                    {m.streaming && <span className="sa-caret" aria-hidden="true" />}
                  </div>
                )}
                {m.role === 'user' && m.at && <span className="sa-time sa-time--user">{clockTime(m.at)}</span>}
                {m.notice && !messages.slice(0, idx).some((x) => x.notice) && <p className="sa-notice-line">{m.notice.text}</p>}
                {m.cards?.map((c, i) => (
                  <Card key={`${c.type}-${i}`} card={c} lang={lang} act={act} busy={busy} location={location} confirming={confirming === c.proposal?.doctorId} />
                ))}
                {m.role === 'assistant' && !m.pendingError && !m.streaming && m.text && (
                  <MessageTools
                    m={m}
                    t={t}
                    lang={lang}
                    busy={busy}
                    canRegenerate={idx === lastBotIdx && !m.local && !busy}
                    onRegenerate={regenerate}
                    onFeedback={feedback}
                    speakingId={speakingId}
                    onSpeak={speak}
                  />
                )}
              </motion.div>
            ))}
            {busy && !streamingNow && (
              <div className="sa-msg sa-msg--bot" aria-label={toolLabel || t.thinking}>
                <div className="sa-bubble sa-typing">
                  <span /><span /><span />
                  <em>{toolLabel || t.thinking}</em>
                </div>
              </div>
            )}
            {messages.length > 0 && !busy && (
              <div className="sa-quick sa-quick--inline" role="group" aria-label="More quick actions">
                {QUICK_ACTIONS.map((q) => (
                  <button key={q.intent} type="button" className="sa-chip-btn" onClick={() => runQuick(q.intent)}>{q[lang]}</button>
                ))}
              </div>
            )}
          </div>

          <AnimatePresence>
            {!atBottom && (
              <motion.button
                key="down"
                type="button"
                className="sa-jump"
                onClick={() => {
                  setAtBottom(true);
                  scrollToBottom();
                }}
                aria-label={t.scrollDown}
                title={t.scrollDown}
                initial={reduce ? { opacity: 0 } : { opacity: 0, y: 8 }}
                animate={{ opacity: 1, y: 0 }}
                exit={reduce ? { opacity: 0 } : { opacity: 0, y: 8 }}
              >
                <ArrowDown size={16} />
              </motion.button>
            )}
          </AnimatePresence>

          <form className="sa-input" onSubmit={submit}>
            <textarea
              ref={inputRef}
              rows={1}
              value={input}
              maxLength={2000}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={onKeyDown}
              placeholder={listening ? t.listening : t.placeholder}
              aria-label={t.placeholder}
            />
            {input.length > 1500 && <span className="sa-count" aria-live="polite">{input.length}/2000</span>}
            {SpeechRecognitionImpl && (
              <button type="button" className={`sa-mic${listening ? ' is-on' : ''}`} onClick={toggleVoice} disabled={busy} aria-label={listening ? t.listening : t.voice} title={listening ? t.listening : t.voice} aria-pressed={listening}>
                {listening ? <MicOff size={17} /> : <Mic size={17} />}
              </button>
            )}
            {busy ? (
              <button type="button" className="sa-send sa-send--stop" onClick={stop} aria-label={t.stop} title={t.stop}>
                <Square size={14} fill="currentColor" />
              </button>
            ) : (
              <button type="submit" className="sa-send" disabled={!input.trim()} aria-label={t.send}>
                <ArrowUp size={18} />
              </button>
            )}
          </form>
          <p className="sa-foot">{t.disclaimer}</p>
        </motion.section>
      )}
    </AnimatePresence>
  );
}
