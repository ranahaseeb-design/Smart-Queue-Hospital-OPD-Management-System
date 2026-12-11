'use strict';
/**
 * Live tools of the Smart OPD Care Navigator. Every tool reads the real database / prediction
 * engine and returns { result, card }:
 *   result - compact JSON the language model reads (tool_result content)
 *   card   - structured data the chat drawer renders (token cards, branch ranking, booking ...)
 * The same executors run in offline mode (no Claude API key), so every quick action keeps
 * working on live data.
 */
const time = require('../../utils/time');
const { models, sess } = require('../../db');
const scheduleService = require('../scheduleService');
const predictionService = require('../predictionService');
const queueService = require('../queueService');
const recommendationService = require('../recommendationService');
const { routeSymptoms, DISCLAIMER, EMERGENCY_CONTACTS } = require('./symptomRouter');
const { AREAS } = require('./conversation');

const appointmentService = require('../appointmentService');
const fb = require('../featureBuilder');

const { Branch, Department } = models;

const DEFAULT_SPECIALTY = 'General Medicine';

/** What to bring to an OPD visit (hospital front-desk policy). */
const VISIT_CHECKLIST = [
  { en: 'CNIC (B-Form for children under 18)', ur: 'CNIC (18 saal se kam bachon ke liye B-Form)' },
  { en: 'Your Smart OPD token pass (QR on your phone) or token number', ur: 'Smart OPD token pass (phone par QR) ya token number' },
  { en: 'Previous prescriptions, lab reports and X-rays / scans', ur: 'Purane nuskhe, lab reports aur X-ray / scans' },
  { en: 'A list of medicines you take now', ur: 'Jo dawaiyan aap abhi le rahe hain un ki list' },
  { en: 'Referral letter, if a doctor referred you', ur: 'Referral letter, agar kisi doctor ne refer kiya ho' },
  { en: 'Sehat Card or panel / insurance card, if you have one', ur: 'Sehat Card ya panel / insurance card, agar ho' },
];
const VISIT_TIPS = [
  { en: 'Arrive 10-15 minutes before your estimated turn; the live board in the waiting room shows who is being served.', ur: 'Apni bari se 10-15 minute pehle pohanchein; waiting room ki live screen batati hai kis ki bari chal rahi hai.' },
  { en: 'One attendant per patient, please.', ur: 'Har mareez ke sath sirf aik attendant.' },
];

function specialtyName(available, wanted) {
  if (!wanted) return null;
  const w = String(wanted).trim().toLowerCase();
  return available.find((s) => s.toLowerCase() === w) || available.find((s) => s.toLowerCase().includes(w) || w.includes(s.toLowerCase())) || null;
}

async function availableSpecialties(db) {
  const activeBranchIds = await Branch.distinct('_id', { status: 'ACTIVE' }).session(sess(db));
  const list = await Department.distinct('specialty', { is_active: true, branch_id: { $in: activeBranchIds } }).session(sess(db));
  return list.sort();
}

function requirePatient(ctx, lang) {
  if (ctx.user && ctx.user.role === 'PATIENT') return null;
  return {
    result: { signedIn: false, message: 'The patient is not signed in to the patient portal. Ask them to sign in (button in the card) to use this.' },
    card: {
      type: 'signin',
      text: lang === 'ur' ? 'Is ke liye patient portal mein sign in karein.' : 'Sign in to the patient portal for this.',
    },
  };
}

// ---- 1. Token status ----------------------------------------------------------------------------
async function getMyTokens(db, ctx) {
  const gate = requirePatient(ctx, ctx.lang);
  if (gate) return gate;
  const tokens = await queueService.activeTokensForPatient(db, ctx.user.user_id, ctx.now);
  const items = tokens.map((t) => ({
    id: t.id,
    displayNumber: t.displayNumber,
    status: t.status,
    queueType: t.queueType,
    position: t.position,
    patientsAhead: t.patientsAhead,
    estimatedWaitMinutes: t.estimate ? Math.round(t.estimate.minutes) : null,
    estimateSource: t.estimate ? t.estimate.modelVersion || null : null,
    nowServing: t.nowServing ? t.nowServing.displayNumber || null : null,
    doctor: t.doctor ? t.doctor.fullName : null,
    specialty: t.doctor ? t.doctor.specialty : null,
    room: t.servicePoint ? t.servicePoint.name : null,
    branch: t.branch ? t.branch.name : null,
  }));
  return {
    result: { signedIn: true, date: time.formatDate(ctx.now), activeTokens: items },
    card: { type: 'tokens', items },
  };
}

// ---- 2. Shortest wait (Random Forest prediction + haversine + live congestion, Eq. 6.3) -------
async function findShortestWait(db, ctx, input = {}) {
  const specialties = await availableSpecialties(db);
  const specialty = specialtyName(specialties, input.specialty) || DEFAULT_SPECIALTY;
  // A named area (e.g. "DHA") is the starting point when the patient has not shared a location.
  const wantedArea = input.nearArea ? String(input.nearArea).toLowerCase() : null;
  const area = !ctx.location && wantedArea ? AREAS.find((a) => a.name.toLowerCase() === wantedArea || a.words.some((w) => wantedArea.includes(w))) || null : null;
  const origin = ctx.location || area;
  const lat = origin ? origin.lat : null;
  const lng = origin ? origin.lng : null;
  const rec = await recommendationService.recommend(db, { specialty, lat, lng, user: ctx.user || null }, ctx.now);
  const items = rec.items.map((i, idx) => ({
    rank: idx + 1,
    branchId: i.branchId,
    branchName: i.branchName,
    doctorId: i.doctorId,
    doctorName: i.doctorName,
    predictedWaitMinutes: i.predictedWaitMinutes,
    distanceKm: i.distanceKm,
    congestionLevel: i.congestionLevel,
    score: i.score,
    reason: i.reason,
  }));
  const engine = await predictionEngine(db, ctx);
  return {
    result: {
      specialty: rec.specialty,
      usedLocation: lat !== null,
      weights: rec.weights,
      rankedBranches: items,
      predictionEngine: engine,
      fromArea: area ? area.name : null,
      note: items.length ? 'Rank 1 is the recommendation (lowest score).' : 'No doctor of this specialty is accepting patients right now.',
      availableSpecialties: specialties,
    },
    card: { type: 'branches', specialty: rec.specialty, usedLocation: lat !== null, fromArea: area ? area.name : null, items, engine, specialties },
  };
}

/** Which wait-time engine is live (Random Forest version or the Eq. 6.2 baseline). */
async function predictionEngine(db, ctx) {
  if (ctx.engineCache) return ctx.engineCache;
  let version = null;
  try {
    const ai = require('../aiClient');
    const h = await ai.health();
    version = h && h.activeModel ? h.activeModel : null;
  } catch (_) {
    version = null;
  }
  ctx.engineCache = version ? { kind: 'random_forest', version } : { kind: 'baseline', version: null };
  return ctx.engineCache;
}

// ---- 3. Symptom -> department ------------------------------------------------------------------
async function routeSymptomsTool(db, ctx, input = {}) {
  const specialties = await availableSpecialties(db);
  const routed = routeSymptoms(String(input.symptoms || ''), specialties);
  const lang = ctx.lang;
  const branchesBySpecialty = {};
  for (const s of routed.suggestions) branchesBySpecialty[s.specialty] = await branchesOffering(db, s.specialty);
  const suggestions = routed.suggestions.map((s) => ({
    specialty: s.specialty,
    reason: s.reason[lang] || s.reason.en,
    matched: s.matched,
    branches: branchesBySpecialty[s.specialty],
  }));
  return {
    result: {
      emergency: routed.emergency,
      redFlags: routed.redFlags.map((f) => f.en),
      suggestedDepartments: suggestions,
      isChild: routed.isChild,
      disclaimer: DISCLAIMER.en,
      instruction: routed.emergency
        ? 'RED FLAG: tell the patient to go to the nearest emergency department or call Rescue 1122 now. Do not suggest booking an OPD token.'
        : 'Suggest the first department; mention the disclaimer. Offer to check the shortest wait or book a token there.',
    },
    card: {
      type: 'routing',
      emergency: routed.emergency,
      suggestions,
      disclaimer: DISCLAIMER[lang] || DISCLAIMER.en,
    },
  };
}

async function branchesOffering(db, specialty) {
  const depts = await Department.find({ is_active: true, specialty }).session(sess(db)).lean();
  const branches = await Branch.find({ _id: { $in: depts.map((d) => d.branch_id) }, status: 'ACTIVE' }, { name: 1 })
    .sort({ _id: 1 })
    .session(sess(db))
    .lean();
  return branches.map((b) => b.name);
}

// ---- 4. Book a token (proposal only; the patient confirms in the card) --------------------------
async function prepareBooking(db, ctx, input = {}) {
  const gate = requirePatient(ctx, ctx.lang);
  if (gate) return gate;
  let doctorId = Number.isSafeInteger(Number(input.doctorId)) && Number(input.doctorId) > 0 ? Number(input.doctorId) : null;
  let reason = null;
  let specialty = null;
  if (!doctorId) {
    const specialties = await availableSpecialties(db);
    specialty = specialtyName(specialties, input.specialty);
    if (!specialty) {
      return {
        result: { needsSpecialty: true, availableSpecialties: specialties, message: 'Ask which department (or describe symptoms to route them).' },
        card: { type: 'specialties', items: specialties },
      };
    }
    const lat = ctx.location ? ctx.location.lat : null;
    const lng = ctx.location ? ctx.location.lng : null;
    const rec = await recommendationService.recommend(db, { specialty, lat, lng, user: ctx.user }, ctx.now);
    const wantedBranch = input.branchName ? String(input.branchName).toLowerCase() : null;
    const pick = (wantedBranch && rec.items.find((i) => i.branchName.toLowerCase().includes(wantedBranch))) || rec.items[0];
    if (!pick) {
      return {
        result: { available: false, specialty, message: `No ${specialty} doctor is accepting walk-in tokens right now. Offer an appointment from the portal instead.` },
        card: { type: 'notice', tone: 'warn', text: ctx.lang === 'ur' ? `${specialty} mein abhi koi doctor token nahi le raha. Appointments page se waqt book karein.` : `No ${specialty} doctor is taking walk-in tokens right now. You can book an appointment instead.`, link: { label: ctx.lang === 'ur' ? 'Appointment book karein' : 'Book an appointment', to: '/patient/appointments' } },
      };
    }
    doctorId = pick.doctorId;
    reason = pick.reason;
  }
  const doctor = await scheduleService.getDoctor(db, doctorId);
  if (!doctor || !scheduleService.isDoctorBookable(doctor)) {
    return { result: { available: false, message: 'That doctor was not found or is not active.' }, card: null };
  }
  const date = time.formatDate(ctx.now);
  const avail = await scheduleService.availability(db, doctor, date, ctx.now);
  const prediction = avail.session
    ? (await predictionService.predictHypothetical(db, [{ ...doctor, session: avail.session }], {
        priorityLevel: queueService.priorityFromCategory(ctx.user.priority_category, ctx.user.date_of_birth),
        now: ctx.now,
      })).get(doctor.doctor_id)
    : null;
  const existing = (await queueService.activeTokensForPatient(db, ctx.user.user_id, ctx.now)).find(
    (t) => t.doctor && t.doctor.id === doctor.doctor_id
  );
  const proposal = {
    doctorId: doctor.doctor_id,
    doctorName: doctor.full_name,
    specialty: doctor.specialty,
    branchName: doctor.branch_name,
    room: avail.session ? avail.session.servicePointName : null,
    session: avail.session ? `${avail.session.startTime}-${avail.session.endTime}` : null,
    acceptingNow: avail.acceptingNow,
    unavailableReason: avail.unavailableReason,
    queueLength: avail.queueLength,
    predictedWaitMinutes: prediction ? Math.round(prediction.minutes) : null,
    estimateSource: prediction ? prediction.modelVersion : null,
    reason,
    alreadyHasToken: existing ? { id: existing.id, displayNumber: existing.displayNumber } : null,
  };
  return {
    result: {
      ...proposal,
      instruction: proposal.alreadyHasToken
        ? 'The patient already has a token with this doctor today; point them to it instead of booking.'
        : proposal.acceptingNow
          ? 'Summarise the proposal. The patient books by pressing "Confirm & get token" in the card; you cannot issue tokens yourself.'
          : 'The doctor is not taking walk-in tokens now; explain why and offer another branch or an appointment.',
    },
    card: { type: 'booking', proposal },
  };
}

// ---- 5. OPD timings (real doctor schedules) + documents to bring --------------------------------
const DAY_NAMES = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'];
const DAY_NAMES_UR = { peer: 1, pir: 1, mangal: 2, budh: 3, jumerat: 4, jumairat: 4, jumma: 5, juma: 5, hafta: 6, itwar: 7, itwaar: 7 };

function resolveDay(day, now) {
  const today = time.parseDate(time.formatDate(now));
  const d = String(day || 'today').trim().toLowerCase();
  if (d === 'tomorrow' || d === 'kal') return time.addDays(today, 1);
  const idx = DAY_NAMES.indexOf(d);
  const dow = idx >= 0 ? idx + 1 : DAY_NAMES_UR[d] || null;
  if (dow) {
    const diff = (dow - time.isoDow(today) + 7) % 7;
    return time.addDays(today, diff);
  }
  return today;
}

async function getOpdTimings(db, ctx, input = {}) {
  const specialties = await availableSpecialties(db);
  const specialty = specialtyName(specialties, input.specialty);
  const dateObj = resolveDay(input.day, ctx.now);
  const date = time.formatDate(dateObj);
  const dow = time.isoDow(dateObj);
  const rows = await scheduleService.activeSchedules(db, dow, {}, { activeDepartmentsOnly: true });
  const doctors = await scheduleService.getDoctors(db, [...new Set(rows.map((r) => r.doctor_id))]);
  const { ServicePoint } = models;
  const sps = new Map(
    (await ServicePoint.find({ _id: { $in: [...new Set(rows.map((r) => r.service_point_id))] } }, { name: 1 }).session(sess(db)).lean()).map(
      (s) => [s._id, s.name]
    )
  );
  const wantedBranch = input.branchName ? String(input.branchName).toLowerCase() : null;
  const branches = new Map();
  for (const r of rows) {
    const doc = doctors.get(r.doctor_id);
    if (!doc || !scheduleService.isDoctorBookable(doc)) continue;
    if (specialty && doc.specialty !== specialty) continue;
    if (wantedBranch && !doc.branch_name.toLowerCase().includes(wantedBranch)) continue;
    if (!branches.has(doc.branch_id)) branches.set(doc.branch_id, { branchName: doc.branch_name, address: doc.branch_address, sessions: [] });
    branches.get(doc.branch_id).sessions.push({
      specialty: doc.specialty,
      doctorName: doc.full_name,
      room: sps.get(r.service_point_id) || null,
      start: time.shortTime(r.start_time),
      end: time.shortTime(r.end_time),
    });
  }
  const items = [...branches.values()]
    .sort((a, b) => a.branchName.localeCompare(b.branchName))
    .map((b) => {
      b.sessions.sort((x, y) => x.specialty.localeCompare(y.specialty) || x.start.localeCompare(y.start));
      const starts = b.sessions.map((s) => s.start).sort();
      const ends = b.sessions.map((s) => s.end).sort();
      return { ...b, opens: starts[0] || null, closes: ends[ends.length - 1] || null };
    });
  const checklist = VISIT_CHECKLIST.map((c) => c[ctx.lang] || c.en);
  const tips = VISIT_TIPS.map((c) => c[ctx.lang] || c.en);
  return {
    result: {
      date,
      day: time.dayName ? time.dayName(dateObj) : DAY_NAMES[dow - 1],
      specialty: specialty || 'all',
      branches: items.map((b) => ({ branch: b.branchName, opens: b.opens, closes: b.closes, sessions: b.sessions })),
      documentsToBring: VISIT_CHECKLIST.map((c) => c.en),
      tips: VISIT_TIPS.map((c) => c.en),
      note: items.length ? null : 'No OPD sessions are scheduled for that day/filter.',
    },
    card: { type: 'timings', date, dayName: DAY_NAMES[dow - 1], specialty: specialty || null, items, checklist, tips },
  };
}


// ---- 6. Branches (addresses, departments, live load, distance) -----------------------------------
async function listBranches(db, ctx) {
  const branches = await Branch.find({ status: 'ACTIVE' }).sort({ _id: 1 }).session(sess(db)).lean();
  const items = [];
  for (const b of branches) {
    const depts = await Department.find({ branch_id: b._id, is_active: true }).sort({ specialty: 1 }).session(sess(db)).lean();
    let waiting = 0;
    for (const d of depts) waiting += (await queueService.departmentCongestion(db, d._id, ctx.now)).waiting;
    items.push({
      branchId: b._id,
      name: b.name,
      address: b.address,
      specialties: depts.map((d) => d.specialty),
      waitingNow: waiting,
      distanceKm: ctx.location ? time.round(fb.haversineKm(ctx.location.lat, ctx.location.lng, Number(b.latitude), Number(b.longitude)), 1) : null,
      mapUrl: `https://www.google.com/maps/search/?api=1&query=${Number(b.latitude)},${Number(b.longitude)}`,
    });
  }
  return { result: { branches: items.map(({ mapUrl, ...rest }) => rest) }, card: { type: 'branchlist', items } };
}

// ---- 7. Doctors (by specialty / branch) with today's availability and predicted wait -------------
async function listDoctors(db, ctx, input = {}) {
  const specialties = await availableSpecialties(db);
  const specialty = specialtyName(specialties, input.specialty);
  const wantedBranch = input.branchName ? String(input.branchName).toLowerCase() : null;
  const activeBranches = await Branch.find({ status: 'ACTIVE' }, { name: 1 }).session(sess(db)).lean();
  const branchIds = activeBranches.filter((b) => !wantedBranch || b.name.toLowerCase().includes(wantedBranch)).map((b) => b._id);
  const filter = { is_active: true, branch_id: { $in: branchIds } };
  if (specialty) filter.specialty = specialty;
  const depts = await Department.find(filter).sort({ branch_id: 1, specialty: 1 }).session(sess(db)).lean();
  const date = time.formatDate(ctx.now);
  const rows = [];
  for (const d of depts) {
    for (const id of await recommendationService.activeDoctorIds(db, d._id)) {
      const doctor = await scheduleService.getDoctor(db, id);
      if (!doctor) continue;
      const avail = await scheduleService.availability(db, doctor, date, ctx.now);
      rows.push({ doctor, avail });
    }
  }
  const limited = rows.slice(0, 18);
  const predictions = await predictionService.predictHypothetical(
    db,
    limited.filter((r) => r.avail.session).map((r) => ({ ...r.doctor, session: r.avail.session })),
    { priorityLevel: ctx.user ? queueService.priorityFromCategory(ctx.user.priority_category, ctx.user.date_of_birth) : 0, now: ctx.now }
  );
  const items = limited.map(({ doctor, avail }) => {
    const p = predictions.get(doctor.doctor_id);
    return {
      doctorId: doctor.doctor_id,
      name: doctor.full_name,
      specialty: doctor.specialty,
      branchName: doctor.branch_name,
      room: avail.session ? avail.session.servicePointName : null,
      session: avail.session ? `${avail.session.startTime}-${avail.session.endTime}` : null,
      acceptingNow: avail.acceptingNow,
      unavailableReason: avail.unavailableReason,
      queueLength: avail.queueLength,
      predictedWaitMinutes: p ? Math.round(p.minutes) : null,
    };
  });
  return {
    result: { specialty: specialty || 'all', branch: input.branchName || 'all', doctors: items, truncated: rows.length > limited.length },
    card: { type: 'doctors', specialty: specialty || null, branchName: input.branchName || null, items },
  };
}

// ---- 7b. Wait at one branch: live load + the shortest predicted wait per specialty ---------------
async function branchWait(db, ctx, input = {}) {
  const branches = await Branch.find({ status: 'ACTIVE' }, { name: 1 }).sort({ _id: 1 }).session(sess(db)).lean();
  const wanted = String(input.branchName || '').toLowerCase();
  const branch = branches.find((b) => b.name.toLowerCase() === wanted) || branches.find((b) => wanted && (b.name.toLowerCase().includes(wanted) || wanted.includes(b.name.toLowerCase())));
  if (!branch) {
    return {
      result: { found: false, branches: branches.map((b) => b.name), message: `There is no branch called "${input.branchName || ''}". Branches: ${branches.map((b) => b.name).join(', ')}.` },
      card: null,
    };
  }
  const depts = await Department.find({ branch_id: branch._id, is_active: true }, { _id: 1 }).session(sess(db)).lean();
  let waitingNow = 0;
  for (const d of depts) waitingNow += (await queueService.departmentCongestion(db, d._id, ctx.now)).waiting;
  const { result, card } = await listDoctors(db, ctx, { branchName: branch.name, specialty: input.specialty });
  const best = new Map();
  for (const d of result.doctors) {
    if (!d.acceptingNow || d.predictedWaitMinutes === null) continue;
    const cur = best.get(d.specialty);
    if (!cur || d.predictedWaitMinutes < cur.predictedWaitMinutes) best.set(d.specialty, d);
  }
  const bySpecialty = [...best.values()]
    .sort((a, b) => a.specialty.localeCompare(b.specialty))
    .map((d) => ({ specialty: d.specialty, doctor: d.name, predictedWaitMinutes: d.predictedWaitMinutes, queueLength: d.queueLength }));
  return {
    result: { found: true, branch: branch.name, waitingNow, bySpecialty, note: 'predictedWaitMinutes = Random Forest wait for a patient joining that doctor now.' },
    card: { ...card, branchName: branch.name, waitingNow },
  };
}

// ---- 8. The patient's appointments ------------------------------------------------------------------
async function getMyAppointments(db, ctx) {
  const gate = requirePatient(ctx, ctx.lang);
  if (gate) return gate;
  const today = time.formatDate(ctx.now);
  const all = await appointmentService.listForPatient(db, ctx.user.user_id);
  const items = all
    .filter((a) => a.status === 'BOOKED' || (a.status === 'CHECKED_IN' && String(a.slotStart).slice(0, 10) === today))
    .sort((a, b) => String(a.slotStart).localeCompare(String(b.slotStart)))
    .slice(0, 6)
    .map((a) => ({
      id: a.id,
      doctor: a.doctor.fullName,
      specialty: a.doctor.specialty,
      branch: a.branch.name,
      slotStart: a.slotStart,
      status: a.status,
      tokenId: a.tokenId,
      canCheckIn: a.status === 'BOOKED' && String(a.slotStart).slice(0, 10) === today,
    }));
  return { result: { appointments: items }, card: { type: 'appointments', items } };
}

// ---- 9. Cancel a waiting token (proposal; the patient confirms in the card) -------------------------
async function prepareCancel(db, ctx) {
  const gate = requirePatient(ctx, ctx.lang);
  if (gate) return gate;
  const tokens = await queueService.activeTokensForPatient(db, ctx.user.user_id, ctx.now);
  const items = tokens
    .filter((t) => t.status === 'WAITING' && t.queueType === 'OPD')
    .map((t) => ({
      id: t.id,
      displayNumber: t.displayNumber,
      doctor: t.doctor ? t.doctor.fullName : null,
      room: t.servicePoint ? t.servicePoint.name : null,
      branch: t.branch ? t.branch.name : null,
      position: t.position,
    }));
  return {
    result: { cancellableTokens: items, instruction: 'The patient cancels by pressing "Cancel token" in the card (you cannot cancel yourself).' },
    card: { type: 'cancel', items },
  };
}

// ---- Tool registry (Claude tool definitions + executors) -----------------------------------------
const TOOL_DEFS = [
  {
    name: 'get_my_tokens',
    description:
      "Live status of the signed-in patient's active OPD/lab/pharmacy tokens today: token number, status, position in queue, patients ahead, AI-predicted wait in minutes, who is being served now, doctor, room and branch. Use for any question about 'my token', 'my turn', 'meri bari'. Returns signedIn:false when the patient is not signed in.",
    input_schema: { type: 'object', properties: {}, additionalProperties: false },
    run: (db, ctx) => getMyTokens(db, ctx),
  },
  {
    name: 'find_shortest_wait',
    description:
      'Ranks the hospital branches (Model Town, Gulberg, Johar Town) for one specialty using the live queue, the Random Forest wait-time prediction for a patient joining now, live congestion and, when the patient shared location, haversine distance (Eq. 6.3, lower score = better). Use when the patient asks which branch is fastest/closest/least crowded. If no specialty is given it uses General Medicine; say so and offer another specialty.',
    input_schema: {
      type: 'object',
      properties: {
        specialty: { type: 'string', description: 'Specialty name, e.g. "General Medicine", "Cardiology", "Dermatology", "Pediatrics", "ENT", "Orthopedics".' },
        nearArea: { type: 'string', description: 'Optional Lahore area the patient is in, used for distance when no location was shared: "DHA Phase 5", "Allama Iqbal Town", "Model Town", "Gulberg" or "Johar Town". DHA is an area, not a branch.' },
      },
      additionalProperties: false,
    },
    run: (db, ctx, input) => findShortestWait(db, ctx, input),
  },
  {
    name: 'get_branch_wait',
    description:
      'Live wait at ONE branch: patients waiting there now and, per specialty, the shortest Random Forest predicted wait for a patient joining now (with the doctor). Use for "how long is the wait in Model Town", "Gulberg mein kitna rush hai". Returns found:false for a name that is not a branch (e.g. DHA is an area, not a branch).',
    input_schema: {
      type: 'object',
      properties: {
        branchName: { type: 'string', description: 'Branch name: "Model Town", "Gulberg" or "Johar Town".' },
        specialty: { type: 'string', description: 'Optional specialty filter.' },
      },
      required: ['branchName'],
      additionalProperties: false,
    },
    run: (db, ctx, input) => branchWait(db, ctx, input),
  },
  {
    name: 'route_symptoms',
    description:
      "Routes a patient's described symptoms (English or Roman Urdu) to the OPD department that sees them and checks emergency red flags (chest pain spreading to arm/jaw, breathing difficulty, stroke signs, unconsciousness, seizures, heavy bleeding, severe allergy, poisoning, self-harm, etc.). Always call this before naming a department for symptoms. It is routing, not a diagnosis.",
    input_schema: {
      type: 'object',
      properties: { symptoms: { type: 'string', description: "The patient's symptoms in their own words, including age if a child." } },
      required: ['symptoms'],
      additionalProperties: false,
    },
    run: (db, ctx, input) => routeSymptomsTool(db, ctx, input),
  },
  {
    name: 'prepare_booking',
    description:
      "Prepares a walk-in OPD token for the signed-in patient: picks the best doctor for a specialty (same live ranking as find_shortest_wait, optionally at a named branch) or uses a given doctorId, and returns the doctor, room, session, queue length and predicted wait. It does NOT issue the token: the patient presses 'Confirm & get token' in the card. Returns signedIn:false when not signed in, or needsSpecialty when the specialty is missing.",
    input_schema: {
      type: 'object',
      properties: {
        specialty: { type: 'string', description: 'Specialty to book, e.g. "Dermatology".' },
        branchName: { type: 'string', description: 'Optional preferred branch: "Model Town", "Gulberg" or "Johar Town".' },
        doctorId: { type: 'integer', description: 'Optional doctor id from an earlier find_shortest_wait result.' },
      },
      additionalProperties: false,
    },
    run: (db, ctx, input) => prepareBooking(db, ctx, input),
  },
  {
    name: 'get_opd_timings',
    description:
      'OPD timings from the real doctor schedules for a day (default today): per branch the opening/closing time and every session (specialty, doctor, room, start-end), plus the documents to bring and visit tips. Filter by specialty and/or branch when the patient asks about one.',
    input_schema: {
      type: 'object',
      properties: {
        day: { type: 'string', description: '"today", "tomorrow" or a weekday name, e.g. "friday".' },
        specialty: { type: 'string', description: 'Optional specialty filter.' },
        branchName: { type: 'string', description: 'Optional branch filter.' },
      },
      additionalProperties: false,
    },
    run: (db, ctx, input) => getOpdTimings(db, ctx, input),
  },
  {
    name: 'list_branches',
    description:
      'All active hospital branches with address, the specialties each offers, how many patients are waiting there right now and, if the patient shared location, the distance. Use for "where are you located", "which branches", "address of Gulberg branch", "does Johar Town have dermatology".',
    input_schema: { type: 'object', properties: {}, additionalProperties: false },
    run: (db, ctx) => listBranches(db, ctx),
  },
  {
    name: 'list_doctors',
    description:
      "Doctors filtered by specialty and/or branch with today's room, session hours, whether they take walk-in tokens now, queue length and AI-predicted wait for a patient joining now. Use for 'which doctors', 'is there a dermatologist in Gulberg', 'who is the cardiologist'.",
    input_schema: {
      type: 'object',
      properties: {
        specialty: { type: 'string', description: 'Optional specialty filter.' },
        branchName: { type: 'string', description: 'Optional branch filter.' },
      },
      additionalProperties: false,
    },
    run: (db, ctx, input) => listDoctors(db, ctx, input),
  },
  {
    name: 'get_my_appointments',
    description:
      "The signed-in patient's upcoming booked appointments (and today's checked-in ones): doctor, specialty, branch, slot time, and whether they can check in now. Returns signedIn:false when not signed in.",
    input_schema: { type: 'object', properties: {}, additionalProperties: false },
    run: (db, ctx) => getMyAppointments(db, ctx),
  },
  {
    name: 'prepare_cancel',
    description:
      "Lists the signed-in patient's waiting OPD tokens that can be cancelled; the card under your reply has a 'Cancel token' button the patient presses (you cannot cancel yourself). Use when they want to cancel a token.",
    input_schema: { type: 'object', properties: {}, additionalProperties: false },
    run: (db, ctx) => prepareCancel(db, ctx),
  },
];

const TOOLS_BY_NAME = new Map(TOOL_DEFS.map((t) => [t.name, t]));

/** Claude tool definitions (no executors). */
function claudeTools() {
  return TOOL_DEFS.map(({ name, description, input_schema }) => ({ name, description, input_schema }));
}

/** Validate a tool input against its (flat) schema: known keys, right primitive types. */
function validateInput(def, input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return 'input must be an object';
  const props = def.input_schema.properties || {};
  for (const key of Object.keys(input)) {
    if (!props[key]) return `unknown field ${key}`;
    const want = props[key].type;
    const val = input[key];
    if (want === 'string' && typeof val !== 'string') return `${key} must be a string`;
    if (want === 'integer' && !Number.isInteger(val)) return `${key} must be an integer`;
    if (want === 'string' && val.length > 500) return `${key} is too long`;
  }
  for (const key of def.input_schema.required || []) if (input[key] === undefined) return `${key} is required`;
  return null;
}

async function runTool(db, ctx, name, input) {
  const def = TOOLS_BY_NAME.get(name);
  if (!def) return { result: { error: `Unknown tool ${name}` }, card: null, isError: true };
  const problem = validateInput(def, input || {});
  if (problem) return { result: { error: `Invalid input: ${problem}` }, card: null, isError: true };
  return def.run(db, ctx, input || {});
}

module.exports = {
  TOOL_DEFS,
  claudeTools,
  runTool,
  validateInput,
  availableSpecialties,
  getMyTokens,
  findShortestWait,
  routeSymptomsTool,
  prepareBooking,
  getOpdTimings,
  listBranches,
  listDoctors,
  branchWait,
  getMyAppointments,
  prepareCancel,
  resolveDay,
  VISIT_CHECKLIST,
  EMERGENCY_CONTACTS,
  DEFAULT_SPECIALTY,
};
