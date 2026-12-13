'use strict';
/**
 * Accounts (FR-01): registration, login, profile and the User shape from the contract.
 * Passwords are stored as salted bcrypt hashes; password_hash is never serialised.
 */
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const config = require('../config');
const time = require('../utils/time');
const v = require('../utils/validate');
const { badRequest, conflict, unauthorized, forbidden } = require('../utils/errors');
const { models, sess, asRow, insertOne, byIds } = require('../db');

const { User, Doctor, StaffAssignment, ServicePoint, Branch } = models;

const PRIORITY_CATEGORIES = ['NONE', 'ELDERLY', 'DIFFERENTLY_ABLED'];

async function hashPassword(password) {
  return bcrypt.hash(password, config.bcryptRounds);
}

/** Contract User shape (with doctorId and service point assignments). */
async function serializeUser(db, row) {
  const doctor = await Doctor.findOne({ user_id: row.user_id }, { _id: 1 }).session(sess(db)).lean();
  const assignments = await assignmentRows(db, [row.user_id]);
  return {
    id: row.user_id,
    fullName: row.full_name,
    email: row.email,
    phone: row.phone,
    role: row.role,
    dateOfBirth: time.toApiDate(row.date_of_birth),
    priorityCategory: row.priority_category,
    adminBranchId: row.admin_branch_id || null,
    isActive: Boolean(row.is_active),
    doctorId: doctor ? doctor._id : null,
    assignments: assignments.map((a) => ({
      servicePointId: a.service_point_id,
      servicePointName: a.name,
      type: a.type,
      branchId: a.branch_id,
      branchName: a.branch_name,
    })),
    createdAt: time.toApi(row.created_at),
  };
}

/**
 * Service-point assignments of users with service point and branch names, ordered by assignment
 * id: [{ user_id, service_point_id, name, type, branch_id, branch_name }].
 */
async function assignmentRows(db, userIds) {
  const list = await StaffAssignment.find({ user_id: { $in: userIds } }).sort({ _id: 1 }).session(sess(db)).lean();
  const sps = await byIds(db, ServicePoint, list.map((a) => a.service_point_id));
  const branches = await byIds(db, Branch, [...sps.values()].map((s) => s.branch_id));
  return list
    .filter((a) => sps.has(a.service_point_id))
    .map((a) => {
      const sp = sps.get(a.service_point_id);
      const b = branches.get(sp.branch_id);
      return {
        assignment_id: a._id,
        user_id: a.user_id,
        service_point_id: a.service_point_id,
        name: sp.name,
        type: sp.type,
        branch_id: sp.branch_id,
        branch_name: b ? b.name : null,
      };
    });
}

async function getUserRow(db, userId) {
  return asRow(User, await User.findById(userId).session(sess(db)).lean());
}

async function assertUnique(db, { email, phone }, excludeUserId = 0) {
  if (email) {
    const e = await User.exists({ email, _id: { $ne: excludeUserId } }).session(sess(db));
    if (e) throw conflict('An account with this e-mail already exists');
  }
  if (phone) {
    const p = await User.exists({ phone, _id: { $ne: excludeUserId } }).session(sess(db));
    if (p) throw conflict('An account with this phone number already exists');
  }
}

function validateDob(dob) {
  if (dob && dob > time.today()) throw badRequest('dateOfBirth cannot be in the future');
  return dob;
}

/**
 * Priority categories (FR-13). ELDERLY is derived from date_of_birth (age >= ELDERLY_MIN_AGE): it
 * cannot be self-declared without a qualifying date of birth, and a qualifying date of birth
 * sets it automatically. DIFFERENTLY_ABLED is self-declared; it pre-sets priority 1 on new tokens
 * and staff confirm or override it (QueueToken.priorityDeclared, POST /tokens/:id/priority).
 */
const ELDERLY_MIN_AGE = 60;

/** Completed years between a 'YYYY-MM-DD' date of birth and dateStr; null without a DOB. */
function ageOn(dob, dateStr = time.today()) {
  const d = dob ? time.toApiDate(dob) : null;
  if (!d) return null;
  const [y, m, day] = d.split('-').map(Number);
  const [Y, M, D] = String(dateStr).slice(0, 10).split('-').map(Number);
  return Y - y - (M < m || (M === m && D < day) ? 1 : 0);
}

function isElderly(dob, dateStr = time.today()) {
  const age = ageOn(dob, dateStr);
  return age !== null && age >= ELDERLY_MIN_AGE;
}

/** Category to store for a patient-requested category + date of birth (400 on unqualified ELDERLY). */
function resolvePriorityCategory(requested, dob) {
  if (requested === 'DIFFERENTLY_ABLED') return requested;
  const elderly = isElderly(dob);
  if (requested === 'ELDERLY' && !elderly) {
    throw badRequest(`priorityCategory ELDERLY requires a dateOfBirth showing an age of ${ELDERLY_MIN_AGE} or over`);
  }
  return elderly ? 'ELDERLY' : 'NONE';
}

/** POST /auth/register — always creates a PATIENT. */
async function register(db, body) {
  const fullName = v.str(body.fullName, 'fullName', { required: true, min: 2, max: 100 });
  const email = v.email(body.email);
  const phone = v.phone(body.phone);
  if (!email && !phone) throw badRequest('Provide at least an e-mail address or a phone number');
  const password = v.password(body.password, 'password', { required: true });
  const dateOfBirth = validateDob(v.date(body.dateOfBirth, 'dateOfBirth'));
  const priorityCategory = resolvePriorityCategory(
    v.oneOf(body.priorityCategory, 'priorityCategory', PRIORITY_CATEGORIES) || 'NONE',
    dateOfBirth
  );
  await assertUnique(db, { email, phone });
  const hash = await hashPassword(password);
  const insertId = await insertOne(db, User, {
    full_name: fullName,
    email,
    phone,
    password_hash: hash,
    role: 'PATIENT',
    date_of_birth: dateOfBirth,
    priority_category: priorityCategory,
    admin_branch_id: null,
    is_active: true,
    created_at: time.nowDb(),
  });
  return getUserRow(db, insertId);
}

/** POST /auth/login — identifier is an e-mail address or a phone number. */
/**
 * Login portals of the dashboards' four-card sign-in screen. Doctors and other staff share the
 * STAFF role; a doctor is a STAFF account with a doctor profile (as `doctorId` in the User shape).
 */
const LOGIN_PORTALS = ['DOCTOR', 'STAFF', 'BRANCH_ADMIN', 'HOSPITAL_ADMIN', 'PATIENT'];
const PORTAL_LABELS = {
  DOCTOR: 'Doctor Login',
  STAFF: 'Staff Login',
  BRANCH_ADMIN: 'Branch Administrator',
  HOSPITAL_ADMIN: 'Hospital Administrator',
  PATIENT: 'Patient Portal',
};

/** The login portal an account belongs to. */
async function portalOf(db, row) {
  if (row.role === 'BRANCH_ADMIN' || row.role === 'HOSPITAL_ADMIN' || row.role === 'PATIENT') return row.role;
  if (row.role !== 'STAFF') return null;
  const doctor = await Doctor.findOne({ user_id: row.user_id }, { _id: 1 }).session(sess(db)).lean();
  return doctor ? 'DOCTOR' : 'STAFF';
}

async function login(db, body) {
  const identifier = v.str(body.identifier, 'identifier', { required: true, max: 120 });
  const password = v.str(body.password, 'password', { required: true, trim: false, max: 128 });
  const portal = v.oneOf(body.portal, 'portal', LOGIN_PORTALS);
  let row;
  if (identifier.includes('@')) {
    row = asRow(User, await User.findOne({ email: identifier.toLowerCase() }).session(sess(db)).lean());
  } else {
    row = asRow(User, await User.findOne({ phone: identifier.replace(/[\s-]/g, '') }).session(sess(db)).lean());
  }
  if (!row || !(await bcrypt.compare(password, row.password_hash))) {
    throw unauthorized('Invalid credentials');
  }
  if (!row.is_active) throw forbidden('This account has been deactivated');
  // Portal check after the password, so a wrong password never reveals the account's role.
  if (portal) {
    const actual = await portalOf(db, row);
    if (actual !== portal) {
      throw forbidden(
        actual
          ? `This account can't sign in with ${PORTAL_LABELS[portal]}. Go back and choose “${PORTAL_LABELS[actual]}”.`
          : `Patient accounts sign in with the “Patient Portal” card.`
      );
    }
  }
  return row;
}

// ---- Forgot password (UC-01, alternative flow A2) ----
const RESET_MINUTES = 30;
const sha256 = (text) => crypto.createHash('sha256').update(text).digest('hex');

/**
 * POST /auth/forgot-password { email }. Creates a one-time reset code valid for 30 minutes and
 * e-mails the reset link. The answer is the same whether or not the address exists, so the form
 * cannot be used to discover accounts. Without SMTP (development) the link is returned instead,
 * so the flow can be demonstrated; in production it is only ever e-mailed.
 */
async function requestPasswordReset(db, body, notificationService) {
  const email = v.email(body.email, 'email', { required: true });
  const row = await User.findOne({ email, is_active: true }, { _id: 1, email: 1 }).session(sess(db)).lean();
  if (!row) return { ok: true };
  const code = crypto.randomBytes(24).toString('hex');
  await User.updateOne(
    { _id: row._id },
    { $set: { reset_token_hash: sha256(code), reset_expires_at: new Date(time.clock.now().getTime() + RESET_MINUTES * 60000) } },
    { session: sess(db) }
  );
  const link = `${config.webAppUrl}/reset-password?code=${code}`;
  const sent = await notificationService
    .sendEmail(row.email, 'Reset your Smart OPD password', `Open this link within ${RESET_MINUTES} minutes to choose a new password:\n\n${link}\n\nIf you did not ask for this, ignore this e-mail.`)
    .catch(() => false);
  if (!sent && config.env !== 'production') return { ok: true, resetLink: link };
  return { ok: true };
}

/** POST /auth/reset-password { code, password }: sets the new password and uses up the code. */
async function resetPassword(db, body) {
  const code = v.str(body.code, 'code', { required: true, max: 100 });
  const password = v.password(body.password, 'password', { required: true });
  const row = await User.findOne({ reset_token_hash: sha256(code) }, { _id: 1, reset_expires_at: 1 }).session(sess(db)).lean();
  if (!row || !row.reset_expires_at || row.reset_expires_at < time.clock.now()) {
    throw badRequest('This reset link is invalid or has expired. Please ask for a new one.');
  }
  await User.updateOne(
    { _id: row._id },
    { $set: { password_hash: await hashPassword(password), reset_token_hash: null, reset_expires_at: null } },
    { session: sess(db) }
  );
  return { ok: true };
}

// ---- Walk-in kiosk and demo patients (config.demoTools) ----
const GUEST_EMAIL_DOMAIN = 'walkin.opd.local';
const DEMO_EMAIL_DOMAIN = 'demo.opd.local';

function randomTag() {
  return `${Date.now().toString(36)}${crypto.randomBytes(4).toString('hex')}`;
}

/**
 * Create a PATIENT account with a generated identity (walk-in guest or demo patient). The
 * random password is never returned, so the account is only usable through the JWT issued now.
 */
async function createGeneratedPatient(db, { fullName, domain, phone = null, dateOfBirth = null, priorityCategory = 'NONE' }) {
  const tag = randomTag();
  const insertId = await insertOne(db, User, {
    full_name: fullName,
    email: `${domain === DEMO_EMAIL_DOMAIN ? 'demo' : 'walkin'}-${tag}@${domain}`,
    phone,
    password_hash: await hashPassword(crypto.randomBytes(24).toString('hex')),
    role: 'PATIENT',
    date_of_birth: dateOfBirth,
    priority_category: priorityCategory,
    admin_branch_id: null,
    is_active: true,
    created_at: time.nowDb(),
  });
  return getUserRow(db, insertId);
}

/**
 * POST /auth/guest — 1-click walk-in check-in at the kiosk. Optional name and phone, and
 * `priority`: NORMAL (default) or URGENT_SENIOR. Senior priority (FR-13, ELDERLY) needs the year
 * of birth (age >= ELDERLY_MIN_AGE this year; stored as 1 January of that year — the kiosk only
 * asks the year). Emergency priority is never self-declared: staff set it at the desk.
 */
async function guestCheckIn(db, body = {}) {
  const name = v.str(body.fullName, 'fullName', { min: 2, max: 100 });
  const fullName = name || `Walk-in Guest ${crypto.randomInt(1000, 10000)}`;
  const phone = v.phone(body.phone);
  if (phone) await assertUnique(db, { email: null, phone });
  const priority = v.oneOf(body.priority, 'priority', ['NORMAL', 'URGENT_SENIOR']) || 'NORMAL';
  let dateOfBirth = null;
  let priorityCategory = 'NONE';
  if (priority === 'URGENT_SENIOR') {
    const thisYear = Number(time.today().slice(0, 4));
    const birthYear = v.int(body.birthYear, 'birthYear', { min: 1900, max: thisYear });
    if (!birthYear || thisYear - birthYear < ELDERLY_MIN_AGE) {
      throw badRequest(
        `Senior priority is for patients aged ${ELDERLY_MIN_AGE} or over (enter the year of birth). `
        + 'For an urgent medical need, please tell the reception desk — staff set emergency priority.'
      );
    }
    dateOfBirth = `${birthYear}-01-01`;
    priorityCategory = 'ELDERLY';
  }
  return createGeneratedPatient(db, { fullName, domain: GUEST_EMAIL_DOMAIN, phone, dateOfBirth, priorityCategory });
}

/** Demo patients for the queue load simulator ("Demo Patient 1" …). */
async function createDemoPatients(db, count) {
  const rows = [];
  for (let i = 1; i <= count; i += 1) {
    rows.push(await createGeneratedPatient(db, { fullName: `Demo Patient ${crypto.randomInt(100, 1000)}`, domain: DEMO_EMAIL_DOMAIN }));
  }
  return rows;
}

/** PUT /auth/me */
async function updateMe(db, user, body) {
  const fields = [];
  const params = [];
  if (body.fullName !== undefined) {
    fields.push('full_name = ?');
    params.push(v.str(body.fullName, 'fullName', { required: true, min: 2, max: 100 }));
  }
  let email = user.email;
  let phone = user.phone;
  if (body.email !== undefined) {
    email = v.email(body.email);
    fields.push('email = ?');
    params.push(email);
  }
  if (body.phone !== undefined) {
    phone = v.phone(body.phone);
    fields.push('phone = ?');
    params.push(phone);
  }
  if (!email && !phone) throw badRequest('An account needs an e-mail address or a phone number');
  await assertUnique(db, { email: body.email !== undefined ? email : null, phone: body.phone !== undefined ? phone : null }, user.user_id);
  let dob = user.date_of_birth;
  if (body.dateOfBirth !== undefined) {
    dob = validateDob(v.date(body.dateOfBirth, 'dateOfBirth'));
    fields.push('date_of_birth = ?');
    params.push(dob);
  }
  if (body.priorityCategory !== undefined || body.dateOfBirth !== undefined) {
    // Re-derive: an explicit category is validated against the (new) date of birth; a DOB change
    // alone re-derives ELDERLY (kept DIFFERENTLY_ABLED stays).
    const requested =
      body.priorityCategory !== undefined
        ? v.oneOf(body.priorityCategory, 'priorityCategory', PRIORITY_CATEGORIES, { required: true })
        : user.priority_category === 'DIFFERENTLY_ABLED'
          ? 'DIFFERENTLY_ABLED'
          : 'NONE';
    fields.push('priority_category = ?');
    params.push(resolvePriorityCategory(requested, dob));
  }
  if (body.password !== undefined) {
    fields.push('password_hash = ?');
    params.push(await hashPassword(v.password(body.password, 'password', { required: true })));
  }
  if (fields.length) {
    const set = {};
    fields.forEach((f, i) => {
      set[f.replace(' = ?', '')] = params[i];
    });
    await User.updateOne({ _id: user.user_id }, { $set: set }, { session: sess(db) });
  }
  return getUserRow(db, user.user_id);
}

module.exports = {
  requestPasswordReset,
  resetPassword,
  PRIORITY_CATEGORIES,
  ELDERLY_MIN_AGE,
  ageOn,
  isElderly,
  resolvePriorityCategory,
  hashPassword,
  serializeUser,
  assignmentRows,
  getUserRow,
  assertUnique,
  register,
  guestCheckIn,
  createDemoPatients,
  GUEST_EMAIL_DOMAIN,
  DEMO_EMAIL_DOMAIN,
  login,
  updateMe,
};
