'use strict';
/**
 * Smart OPD Care Navigator routes (public, optional patient sign-in):
 *   GET  /api/ai-assistant/status  engine state (ai / offline) for the widget badge
 *   POST /api/ai-assistant/chat    { messages, intent?, params?, lang?, location? }
 *
 * The landing / sign-in page uses it signed out (symptom routing, shortest wait, timings);
 * a patient JWT unlocks token status and booking. The location is used in memory only (NFR-05).
 */
const config = require('../config');
const { createRouter, badRequest, tooManyRequests } = require('../utils/errors');
const { getDb } = require('../db');
const { userFromToken } = require('../middleware/auth');
const assistant = require('../services/assistant/assistantService');

const router = createRouter();

/** Optional auth: a valid Bearer token sets req.user; a missing one leaves the request signed out. */
async function optionalUser(req) {
  const match = /^Bearer\s+(.+)$/i.exec(req.headers.authorization || '');
  if (!match) return null;
  const token = match[1].trim();
  if (!token || token === 'null' || token === 'undefined') return null;
  try {
    return await userFromToken(getDb(), token);
  } catch (_) {
    return null; // expired session: answer as signed out (the widget shows a sign-in button)
  }
}

// ---- simple fixed-window rate limit (per user id, else per IP) ----
const hits = new Map();
function rateLimit(key) {
  const now = Date.now();
  const entry = hits.get(key);
  if (!entry || now - entry.start >= config.assistant.rateWindowMs) {
    hits.set(key, { start: now, count: 1 });
    if (hits.size > 5000) {
      for (const [k, v] of hits) if (now - v.start >= config.assistant.rateWindowMs) hits.delete(k);
    }
    return;
  }
  entry.count += 1;
  if (entry.count > config.assistant.rateLimit) {
    throw tooManyRequests('You are sending messages too quickly. Please wait a few minutes and try again.');
  }
}
function resetRateLimit() {
  hits.clear();
}

function parseBody(body) {
  const b = body || {};
  if (!Array.isArray(b.messages) || !b.messages.length) throw badRequest('messages must be a non-empty array');
  const messages = b.messages.slice(-20).map((m, i) => {
    if (!m || (m.role !== 'user' && m.role !== 'assistant')) throw badRequest(`messages[${i}].role must be "user" or "assistant"`);
    if (typeof m.content !== 'string' || !m.content.trim()) throw badRequest(`messages[${i}].content must be a non-empty string`);
    if (m.content.length > 2000) throw badRequest(`messages[${i}].content is too long (max 2000 characters)`);
    return { role: m.role, content: m.content.trim() };
  });
  // The API needs the conversation to start with the patient and end with the patient.
  while (messages.length && messages[0].role !== 'user') messages.shift();
  if (!messages.length || messages[messages.length - 1].role !== 'user') throw badRequest('The last message must be from the user');
  // Merge consecutive same-role turns (a failed request can leave two user turns in a row).
  const merged = [];
  for (const m of messages) {
    const last = merged[merged.length - 1];
    if (last && last.role === m.role) last.content = `${last.content}\n${m.content}`;
    else merged.push({ ...m });
  }

  let intent = null;
  if (b.intent !== undefined && b.intent !== null) {
    if (!assistant.INTENTS.includes(b.intent)) throw badRequest(`intent must be one of ${assistant.INTENTS.join(', ')}`);
    intent = b.intent;
  }
  const params = {};
  const p = b.params && typeof b.params === 'object' ? b.params : {};
  if (p.specialty !== undefined) {
    if (typeof p.specialty !== 'string' || p.specialty.length > 80) throw badRequest('params.specialty must be a short string');
    params.specialty = p.specialty;
  }
  if (p.branchName !== undefined) {
    if (typeof p.branchName !== 'string' || p.branchName.length > 80) throw badRequest('params.branchName must be a short string');
    params.branchName = p.branchName;
  }
  if (p.day !== undefined) {
    if (typeof p.day !== 'string' || p.day.length > 20) throw badRequest('params.day must be a short string');
    params.day = p.day;
  }
  if (p.doctorId !== undefined) {
    if (!Number.isSafeInteger(p.doctorId) || p.doctorId < 1) throw badRequest('params.doctorId must be a positive integer');
    params.doctorId = p.doctorId;
  }

  let location = null;
  if (b.location) {
    const lat = Number(b.location.lat);
    const lng = Number(b.location.lng);
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat < -90 || lat > 90 || lng < -180 || lng > 180) {
      throw badRequest('location must be { lat, lng } in degrees');
    }
    location = { lat, lng };
  }
  const lang = b.lang === 'ur' ? 'ur' : 'en';
  return { messages: merged, intent, params, location, lang };
}

router.get('/status', async (req, res) => {
  res.json(assistant.status());
});

router.post('/chat', async (req, res) => {
  const parsed = parseBody(req.body);
  const user = await optionalUser(req);
  rateLimit(user ? `u:${user.user_id}` : `ip:${req.ip}`);
  // Only patients get personal tools; staff/admin sessions chat as signed-out visitors.
  const patient = user && user.role === 'PATIENT' ? user : null;
  res.json(await assistant.chat(getDb(), { ...parsed, user: patient }));
});

module.exports = router;
module.exports.resetRateLimit = resetRateLimit;
module.exports.parseBody = parseBody;
