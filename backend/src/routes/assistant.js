'use strict';
/**
 * Smart OPD Care Navigator routes (public, optional patient sign-in):
 *   GET  /api/ai-assistant/status  engine state (ai / offline) for the widget badge
 *   POST /api/ai-assistant/chat         { messages, intent?, params?, lang?, location? } -> JSON reply
 *   POST /api/ai-assistant/chat/stream  same body -> Server-Sent Events (delta, tool, card, reset, done, error)
 *   POST /api/ai-assistant/feedback     { rating: 'up'|'down', question?, reply?, comment?, mode?, topic?, lang? }
 *   GET  /api/ai-assistant/feedback/summary  (hospital / branch admin) thumbs counts + recent thumbs-down
 *
 * The landing / sign-in page uses it signed out (symptom routing, shortest wait, timings);
 * a patient JWT unlocks token status and booking. The location is used in memory only (NFR-05).
 */
const config = require('../config');
const { createRouter, badRequest, tooManyRequests, unauthorized, forbidden } = require('../utils/errors');
const { getDb, models, sess } = require('../db');
const { nextId } = require('../db/counters');
const time = require('../utils/time');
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

/** Write one Server-Sent Event. */
function sse(res, event, data) {
  res.write(`event: ${event}
data: ${JSON.stringify(data)}

`);
}

const pause = (ms) => new Promise((r) => setTimeout(r, ms));

router.post('/chat/stream', async (req, res) => {
  const parsed = parseBody(req.body);
  const user = await optionalUser(req);
  rateLimit(user ? `u:${user.user_id}` : `ip:${req.ip}`);
  const patient = user && user.role === 'PATIENT' ? user : null;

  res.status(200);
  res.set({ 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
  res.flushHeaders();
  const controller = new AbortController();
  res.on('close', () => {
    if (!res.writableEnded) controller.abort();
  });
  let streamedText = false;
  const hooks = {
    signal: controller.signal,
    onText: (text) => {
      streamedText = true;
      sse(res, 'delta', { text });
    },
    onTool: (name) => sse(res, 'tool', { name }),
    onCard: (card) => sse(res, 'card', card),
    onReset: () => {
      if (streamedText) sse(res, 'reset', {});
      streamedText = false;
    },
  };
  try {
    const out = await assistant.chat(getDb(), { ...parsed, user: patient }, time.clock.now(), hooks);
    if (!streamedText) {
      // Offline replies are complete at once; send them in small pieces so the drawer renders
      // them the same way as AI replies.
      const pieces = out.reply.match(/\S+\s*/g) || [out.reply];
      for (let i = 0; i < pieces.length && !controller.signal.aborted; i += 3) {
        sse(res, 'delta', { text: pieces.slice(i, i + 3).join('') });
        await pause(14);
      }
    }
    if (!controller.signal.aborted) sse(res, 'done', out);
  } catch (err) {
    if (!controller.signal.aborted) {
      console.error('[assistant] stream failed:', err && err.message ? err.message : err);
      sse(res, 'error', { message: 'The assistant could not answer right now. Please try again.' });
    }
  } finally {
    if (!res.writableEnded) res.end();
  }
});

router.post('/feedback', async (req, res) => {
  const b = req.body || {};
  if (b.rating !== 'up' && b.rating !== 'down') throw badRequest('rating must be "up" or "down"');
  const text = (v, max, name) => {
    if (v === undefined || v === null || v === '') return null;
    if (typeof v !== 'string' || v.length > max) throw badRequest(`${name} must be a string of at most ${max} characters`);
    return v.trim();
  };
  const user = await optionalUser(req);
  rateLimit(user ? `fb:u:${user.user_id}` : `fb:ip:${req.ip}`);
  const db = getDb();
  const doc = new models.AssistantFeedback({
    _id: await nextId('assistant_feedback', sess(db)),
    user_id: user ? user.user_id : null,
    rating: b.rating === 'up' ? 'UP' : 'DOWN',
    question: text(b.question, 2000, 'question'),
    reply: text(b.reply, 6000, 'reply'),
    comment: text(b.comment, 500, 'comment'),
    mode: b.mode === 'ai' ? 'ai' : 'offline',
    topic: text(b.topic, 40, 'topic'),
    lang: b.lang === 'ur' ? 'ur' : 'en',
    created_at: time.clock.now(),
  });
  await doc.save({ session: sess(db) });
  res.status(201).json({ id: doc._id, rating: b.rating });
});

router.get('/feedback/summary', async (req, res) => {
  const user = await optionalUser(req);
  if (!user) throw unauthorized('Sign in required');
  if (user.role !== 'HOSPITAL_ADMIN' && user.role !== 'BRANCH_ADMIN') throw forbidden('Admins only');
  const db = getDb();
  const F = models.AssistantFeedback;
  const [up, down, recent] = await Promise.all([
    F.countDocuments({ rating: 'UP' }).session(sess(db)),
    F.countDocuments({ rating: 'DOWN' }).session(sess(db)),
    F.find({ rating: 'DOWN' }, { question: 1, reply: 1, comment: 1, mode: 1, topic: 1, lang: 1, created_at: 1 }).sort({ created_at: -1 }).limit(10).session(sess(db)).lean(),
  ]);
  res.json({
    up,
    down,
    recentDown: recent.map((r) => ({ id: r._id, question: r.question, reply: r.reply, comment: r.comment, mode: r.mode, topic: r.topic, lang: r.lang, createdAt: time.toApi(r.created_at) })),
  });
});

module.exports = router;
module.exports.resetRateLimit = resetRateLimit;
module.exports.parseBody = parseBody;
