'use strict';
/**
 * Local-time helpers. MongoDB stores datetimes as BSON Date (an absolute instant, UTC on the
 * wire) with whole-second precision (dbDate); conversion to hospital local time (TZ, default
 * Asia/Karachi) happens only at the API edge: toApi() serialises "YYYY-MM-DDTHH:mm:ss" without a
 * zone suffix. Calendar values (token_date, visit_date) are hospital-local "YYYY-MM-DD" strings.
 */

// Overridable clock so tests (and the seed) can run at a fixed point in time.
let fixedNow = null;
const clock = {
  now() {
    return fixedNow ? new Date(fixedNow.getTime()) : new Date();
  },
  set(date) {
    fixedNow = date ? new Date(date.getTime()) : null;
  },
  advance(ms) {
    if (!fixedNow) fixedNow = new Date();
    fixedNow = new Date(fixedNow.getTime() + ms);
  },
  reset() {
    fixedNow = null;
  },
};

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const pad = (n) => String(n).padStart(2, '0');

function formatDate(d) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function formatTime(d) {
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function formatDateTime(d) {
  return `${formatDate(d)} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const DT_RE = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?$/;
const TIME_RE = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/;

/** Parse "YYYY-MM-DD" into a local Date at midnight (null if invalid). */
function parseDate(str) {
  if (typeof str !== 'string') return null;
  const m = DATE_RE.exec(str.trim());
  if (!m) return null;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  if (formatDate(d) !== str.trim()) return null; // rejects 2026-02-31 etc.
  return d;
}

/**
 * Parse a local datetime ("YYYY-MM-DD HH:mm:ss" or "YYYY-MM-DDTHH:mm[:ss]").
 * Strings with an explicit zone (Z / +05:00) are honoured and converted to local time.
 */
function parseDateTime(str) {
  if (str instanceof Date) return new Date(str.getTime());
  if (typeof str !== 'string' || !str) return null;
  const s = str.trim();
  const m = DT_RE.exec(s);
  if (m) {
    const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6] || 0));
    return Number.isNaN(d.getTime()) ? null : d;
  }
  if (/[zZ]$|[+-]\d{2}:?\d{2}$/.test(s)) {
    const d = new Date(s);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  return null;
}

/** Normalise "8:00", "08:00" or "08:00:00" to "HH:mm:ss" (null if invalid). */
function normalizeTime(str) {
  if (typeof str !== 'string') return null;
  const m = TIME_RE.exec(str.trim());
  if (!m) return null;
  const h = Number(m[1]);
  const mi = Number(m[2]);
  const s = Number(m[3] || 0);
  if (h > 23 || mi > 59 || s > 59) return null;
  return `${pad(h)}:${pad(mi)}:${pad(s)}`;
}

/** "HH:mm:ss" -> "HH:mm" */
function shortTime(t) {
  return t ? String(t).slice(0, 5) : null;
}

/** Combine a "YYYY-MM-DD" date and "HH:mm[:ss]" time into a local Date. */
function combine(dateStr, timeStr) {
  const d = parseDate(dateStr);
  const t = normalizeTime(String(timeStr));
  const [h, mi, s] = t.split(':').map(Number);
  d.setHours(h, mi, s, 0);
  return d;
}

/** DB datetime string -> API string ("YYYY-MM-DDTHH:mm:ss"). */
function toApi(value) {
  if (value === null || value === undefined || value === '') return null;
  if (value instanceof Date) return formatDateTime(value).replace(' ', 'T');
  const s = String(value);
  return s.length >= 19 ? `${s.slice(0, 10)}T${s.slice(11, 19)}` : s.replace(' ', 'T');
}

/** DB date (string or Date) -> "YYYY-MM-DD" */
function toApiDate(value) {
  if (!value) return null;
  if (value instanceof Date) return formatDate(value);
  return String(value).slice(0, 10);
}

/** ISO weekday: 1 = Monday ... 7 = Sunday. */
function isoDow(d) {
  return ((d.getDay() + 6) % 7) + 1;
}

function addDays(date, n) {
  const d = typeof date === 'string' ? parseDate(date) : new Date(date.getTime());
  d.setDate(d.getDate() + n);
  return d;
}

function addDaysStr(dateStr, n) {
  return formatDate(addDays(dateStr, n));
}

function startOfDay(d) {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}

function startOfHour(d) {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate(), d.getHours());
}

function minutesBetween(a, b) {
  return (b.getTime() - a.getTime()) / MINUTE;
}

function today() {
  return formatDate(clock.now());
}

/** Hospital time zone (IANA name) for server-side date grouping in aggregation pipelines. */
function tzName() {
  return process.env.TZ || 'Asia/Karachi';
}

/** A Date truncated to whole seconds: the precision every stored datetime has. */
function dbDate(d) {
  if (d === null || d === undefined) return null;
  const ms = d instanceof Date ? d.getTime() : new Date(d).getTime();
  return new Date(Math.floor(ms / 1000) * 1000);
}

/** "Now" as stored in the database (clock time, whole seconds). */
function nowDb() {
  return dbDate(clock.now());
}

/** Local midnight Date of a "YYYY-MM-DD" day (for range queries on Date fields). */
function dayStart(dateStr) {
  return parseDate(dateStr);
}

/** [start, end) Dates of a local calendar day. */
function dayRange(dateStr) {
  const start = parseDate(dateStr);
  return { $gte: start, $lt: addDays(start, 1) };
}

const DAY_NAMES = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
function dayName(d) {
  return DAY_NAMES[isoDow(d) - 1];
}

function round(value, decimals = 0) {
  if (value === null || value === undefined || Number.isNaN(value)) return null;
  const f = 10 ** decimals;
  return Math.round(value * f) / f;
}

/**
 * Mean of durations given in minutes, rounded to 2 decimals. Durations come from second-precision
 * timestamps, so they are summed as whole seconds: the integer sum is exact and the result does
 * not depend on summation order (adding fractional minutes newest-first vs oldest-first can round
 * a mean of exactly x.xx5 differently).
 */
function meanMinutes(minutes) {
  if (!minutes.length) return null;
  const seconds = minutes.reduce((s, m) => s + Math.round(m * 60), 0);
  return round(seconds / minutes.length / 60, 2);
}

/** Patient-facing wait wording: "less than 5 min" under 5 minutes, otherwise a range such as "8–18 min". */
function waitText(minutes) {
  const m = Math.max(0, Math.round(Number(minutes) || 0));
  if (m < 5) return 'less than 5 min';
  // Same range rule as the estimate shown in the apps (FR-06): ±20 %, at least ±5 min.
  const low = Math.max(0, Math.min(Math.round(m * 0.8), m - 5));
  const high = Math.max(Math.round(m * 1.2), m + 5);
  return `${low}–${high} min`;
}

module.exports = {
  clock,
  meanMinutes,
  waitText,
  MINUTE,
  HOUR,
  DAY,
  formatDate,
  formatTime,
  formatDateTime,
  parseDate,
  parseDateTime,
  normalizeTime,
  shortTime,
  combine,
  toApi,
  toApiDate,
  isoDow,
  addDays,
  addDaysStr,
  startOfDay,
  startOfHour,
  minutesBetween,
  today,
  nowDb,
  tzName,
  dbDate,
  dayStart,
  dayRange,
  dayName,
  round,
};
