'use strict';
/**
 * Smart OPD Care Navigator — the patient AI assistant (POST /api/ai-assistant/chat).
 *
 * Two engines answer the same request shape:
 *   - "ai":      Claude (Anthropic Messages API) with five live tools (tools.js) in a tool-use loop.
 *   - "offline": no Claude credentials / Claude unreachable -> the quick actions run the same live
 *                tools directly with fixed bilingual wording. Never canned data: every number comes
 *                from the queue, the schedules or the prediction engine.
 * Every patient message is first scanned for emergency red flags (symptomRouter.js) so the red
 * Emergency Alert Card never depends on the language model.
 */
const Anthropic = require('@anthropic-ai/sdk');
const config = require('../../config');
const time = require('../../utils/time');
const tools = require('./tools');
const { detectRedFlags, looksLikeSymptoms, DISCLAIMER, EMERGENCY_CONTACTS } = require('./symptomRouter');

const INTENTS = ['token_status', 'shortest_wait', 'choose_department', 'book_token', 'timings_documents'];
const MAX_TOOL_ROUNDS = 6;
const URDU_DAYS = { monday: 'Peer', tuesday: 'Mangal', wednesday: 'Budh', thursday: 'Jumeraat', friday: 'Jumma', saturday: 'Hafta', sunday: 'Itwaar' };

const SYSTEM_PROMPT = `You are the Smart OPD Care Navigator, the patient assistant of a multi-branch hospital OPD in Lahore (branches: Model Town, Gulberg, Johar Town). You run inside the hospital's Smart OPD website, connected to the live token queues and the AI wait-time engine (a Random Forest model).

What you do:
1. Token status: use get_my_tokens.
2. Which branch has the shortest wait: use find_shortest_wait (Random Forest prediction for a patient joining now, live congestion, distance when the patient shared location).
3. Help choose a department from symptoms: ALWAYS call route_symptoms first, then name the suggested department and say the disclaimer "I help route you to the right specialist; I do not provide medical diagnoses." (in the patient's language).
4. Book an OPD token: use prepare_booking. You cannot issue tokens yourself; the patient presses "Confirm & get token" in the card that appears under your reply.
5. OPD timings and documents to bring: use get_opd_timings.

Rules:
- Facts about queues, waits, doctors, rooms, timings and documents come only from tool results in this conversation. Never invent numbers, names or times. If a tool says the patient is not signed in, say they need to sign in to the patient portal (a sign-in button appears in the card).
- Never diagnose, name a disease as their diagnosis, or recommend medicines or doses. You route to departments.
- Emergencies: if route_symptoms reports a red flag, or the patient describes something life-threatening, tell them first and plainly to go to the nearest emergency department or call Rescue 1122 now (a red emergency card with call buttons is shown). Do not offer an OPD token for it.
- Language: reply in the patient's language. If they write Roman Urdu (Urdu in Latin letters, e.g. "meri bari kab aye gi"), reply in Roman Urdu; if English, reply in English. The context note gives the language chosen in the widget for when it is unclear. Never use Urdu script.
- Style: warm, short and clear: 1-4 short sentences or a few bullets. The card under your reply already shows the full table, so summarise the key point (e.g. best branch and predicted wait) instead of repeating every row. Use minutes like "about 25 min". Plain text with at most simple "- " bullets and **bold**; no headings, no tables.
- Stay on hospital OPD topics. For anything else, say briefly what you can help with.`;

const COPY = {
  en: {
    offlineNotice: 'Conversational AI is offline right now, so I answered with the live quick-action tools.',
    unknown: 'The conversational AI is offline right now (the Claude API is not configured), so I can only run the quick actions. Pick one below, or describe your symptoms and I will suggest a department.',
    tokensNone: 'You have no active token today.',
    tokensSome: (n) => `You have ${n} active token${n === 1 ? '' : 's'} today:`,
    tokenLine: (t) =>
      t.status === 'WAITING'
        ? `${t.displayNumber}: position ${t.position ?? '-'}, ${t.patientsAhead ?? 0} ahead, ${t.estimatedWaitMinutes === null ? 'estimate pending' : time.waitText(t.estimatedWaitMinutes)} (${t.doctor || t.room}, ${t.branch}).`
        : t.status === 'CALLED'
          ? `${t.displayNumber}: you are being called now. Please go to ${t.room}, ${t.branch}.`
          : `${t.displayNumber}: ${t.status.toLowerCase().replace('_', ' ')} (${t.room}, ${t.branch}).`,
    signin: 'Please sign in to the patient portal first; then I can show your token or book one.',
    branchesNone: (s) => `No ${s} doctor is accepting patients right now.`,
    branchesBest: (s, b) =>
      `For ${s}, ${b.branchName} has the best score now: ${time.waitText(b.predictedWaitMinutes)} predicted wait with ${b.doctorName}${b.distanceKm !== null ? `, ${b.distanceKm} km away` : ''}.`,
    branchesHint: 'Tell me another specialty to compare, or share your location to add distance.',
    chooseAsk: 'Tell me your symptoms in a sentence (English or Roman Urdu), e.g. "itchy rash on my arms" or "bachay ko kaan mein dard hai", and I will suggest the right department.',
    routed: (r) => `The right department for this is **${r.specialty}** (${r.reason.toLowerCase()}).`,
    bookAsk: 'Which department do you need? Pick one below.',
    bookReady: (p) =>
      p.alreadyHasToken
        ? `You already have token ${p.alreadyHasToken.displayNumber} with ${p.doctorName} today.`
        : p.acceptingNow
          ? `Best option: ${p.doctorName} (${p.specialty}) at ${p.branchName}, ${p.room}. Predicted wait ${p.predictedWaitMinutes === null ? 'not available' : time.waitText(p.predictedWaitMinutes)}. Press "Confirm & get token" to book.`
          : `${p.doctorName} is not taking walk-in tokens right now.`,
    timings: (c) =>
      c.items.length
        ? `OPD timings for ${c.dayName.charAt(0).toUpperCase() + c.dayName.slice(1)}: ${c.items.map((b) => `${b.branchName} ${b.opens}-${b.closes}`).join(', ')}. Documents to bring are listed below.`
        : 'No OPD sessions are scheduled for that day.',
    emergency: 'This may be an emergency. Please go to the nearest emergency department or call Rescue 1122 now. Do not wait for an OPD token.',
    emergencyShort: 'Please use the emergency buttons above now. Once you are safe, I can help with OPD tokens and timings.',
  },
  ur: {
    offlineNotice: 'Conversational AI abhi offline hai, is liye main ne live quick-action tools se jawab diya.',
    unknown: 'Conversational AI abhi offline hai (Claude API configure nahi), is liye main sirf quick actions chala sakta hoon. Neeche se koi aik chunein, ya apni alamaat batayein to main department bata doon ga.',
    tokensNone: 'Aaj aap ka koi active token nahi hai.',
    tokensSome: (n) => `Aaj aap ke ${n} active token hain:`,
    tokenLine: (t) =>
      t.status === 'WAITING'
        ? `${t.displayNumber}: number ${t.position ?? '-'}, aap se pehle ${t.patientsAhead ?? 0}, intezar ${t.estimatedWaitMinutes === null ? 'abhi maloom nahi' : `taqreeban ${Math.round(t.estimatedWaitMinutes)} minute`} (${t.doctor || t.room}, ${t.branch}).`
        : t.status === 'CALLED'
          ? `${t.displayNumber}: aap ko bulaya ja raha hai. ${t.room}, ${t.branch} tashreef le jayein.`
          : `${t.displayNumber}: ${t.status.toLowerCase().replace('_', ' ')} (${t.room}, ${t.branch}).`,
    signin: 'Pehle patient portal mein sign in karein; phir main aap ka token dikha sakta hoon ya book kar sakta hoon.',
    branchesNone: (s) => `${s} ka koi doctor abhi mareez nahi le raha.`,
    branchesBest: (s, b) =>
      `${s} ke liye abhi ${b.branchName} sab se behtar hai: ${b.doctorName} ke paas taqreeban ${b.predictedWaitMinutes} minute intezar${b.distanceKm !== null ? `, ${b.distanceKm} km door` : ''}.`,
    branchesHint: 'Doosri specialty batayein, ya fasla shamil karne ke liye apni location share karein.',
    chooseAsk: 'Apni alamaat aik jumle mein batayein (English ya Roman Urdu), maslan "bazu par kharish wala rash" ya "bachay ko kaan mein dard hai", main sahi department bata doon ga.',
    routed: (r) => `Is ke liye sahi department **${r.specialty}** hai: yeh ${r.reason}.`,
    bookAsk: 'Aap ko kis department ki zaroorat hai? Neeche se chunein.',
    bookReady: (p) =>
      p.alreadyHasToken
        ? `Aaj ${p.doctorName} ke sath aap ka token ${p.alreadyHasToken.displayNumber} pehle se hai.`
        : p.acceptingNow
          ? `Behtareen option: ${p.doctorName} (${p.specialty}), ${p.branchName}, ${p.room}. Andaazan intezar ${p.predictedWaitMinutes === null ? 'maloom nahi' : `${p.predictedWaitMinutes} minute`}. Book karne ke liye "Confirm & get token" dabayein.`
          : `${p.doctorName} abhi walk-in token nahi le rahe.`,
    timings: (c) =>
      c.items.length
        ? `${URDU_DAYS[c.dayName] || c.dayName} ke OPD auqaat: ${c.items.map((b) => `${b.branchName} ${b.opens}-${b.closes}`).join(', ')}. Sath laane wale kaghazat neeche hain.`
        : 'Us din koi OPD session nahi hai.',
    emergency: 'Yeh emergency ho sakti hai. Foran qareebi emergency department jayein ya Rescue 1122 par call karein. OPD token ka intezar na karein.',
    emergencyShort: 'Abhi upar diye gaye emergency buttons istemal karein. Mehfooz hone ke baad main OPD token aur auqaat mein madad karoon ga.',
  },
};

// ---- Claude client -----------------------------------------------------------------------------
let client = null;
let unavailableUntil = 0;
let lastUnavailableReason = null;
let verified = false; // a Claude call has succeeded (credentials may come from an `ant` profile)

function getClient() {
  if (!client) client = new Anthropic.default({ maxRetries: 1, timeout: config.assistant.timeoutMs });
  return client;
}

/** Test hook: inject a fake client (or null to rebuild from the environment). */
function setClient(c) {
  client = c;
  unavailableUntil = 0;
  lastUnavailableReason = null;
  verified = false;
}

function markUnavailable(reason, ms) {
  lastUnavailableReason = reason;
  unavailableUntil = Date.now() + ms;
}

function status() {
  const credentialsSet = Boolean(process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN);
  const cooling = Date.now() < unavailableUntil;
  let reason = null;
  if (!config.assistant.enabled) reason = 'disabled';
  else if (cooling) reason = lastUnavailableReason;
  else if (!credentialsSet && !verified) reason = 'not_configured';
  return {
    enabled: config.assistant.enabled,
    model: config.assistant.model,
    credentialsSet,
    mode: reason ? 'offline' : 'ai',
    reason,
  };
}

/** Why a Claude call failed -> offline reason + how long to stop trying. */
function classifyError(err) {
  if (err instanceof Anthropic.CredentialsError) return { reason: 'not_configured', coolMs: 5 * 60 * 1000 };
  if (err instanceof Anthropic.AuthenticationError || err instanceof Anthropic.PermissionDeniedError) {
    return { reason: 'invalid_credentials', coolMs: 5 * 60 * 1000 };
  }
  if (err instanceof Anthropic.RateLimitError) return { reason: 'rate_limited', coolMs: 30 * 1000 };
  if (err instanceof Anthropic.APIConnectionError) return { reason: 'unreachable', coolMs: 30 * 1000 };
  if (err instanceof Anthropic.APIError) return { reason: 'api_error', coolMs: 15 * 1000 };
  return { reason: 'unavailable', coolMs: 15 * 1000 };
}

// ---- helpers -------------------------------------------------------------------------------------
function emergencyFrom(redFlags, lang) {
  if (!redFlags.length) return null;
  return {
    redFlags: redFlags.map((f) => f[lang] || f.en),
    message: COPY[lang].emergency,
    contacts: EMERGENCY_CONTACTS,
  };
}

/** Keep one card per type (the last one wins: it reflects the latest tool call). */
function mergeCards(cards) {
  const out = [];
  for (const c of cards) {
    if (!c) continue;
    const i = out.findIndex((x) => x.type === c.type);
    if (i >= 0) out.splice(i, 1);
    out.push(c);
  }
  return out;
}

function contextNote(ctx, redFlags) {
  const who = ctx.user && ctx.user.role === 'PATIENT' ? `signed in as patient "${ctx.user.full_name}"` : 'NOT signed in (token status and booking need sign-in)';
  return [
    `Context (from the website, not the patient): the patient is ${who}.`,
    `Widget language: ${ctx.lang === 'ur' ? 'Roman Urdu' : 'English'}.`,
    `Hospital time now: ${time.formatDateTime(ctx.now)} (${time.dayName(ctx.now)}).`,
    `Location shared for distance: ${ctx.location ? 'yes' : 'no'}.`,
    redFlags.length ? `RED FLAGS detected in the latest message: ${redFlags.map((f) => f.en).join('; ')}. An emergency card is already shown; lead with the emergency advice.` : '',
  ]
    .filter(Boolean)
    .join(' ');
}

// ---- engine: Claude --------------------------------------------------------------------------------
async function chatWithClaude(db, ctx, history, redFlags) {
  const messages = [
    ...history.map((m) => ({ role: m.role, content: m.content })),
    // Mid-conversation system message: per-request facts without touching the cached system prompt.
    { role: 'system', content: contextNote(ctx, redFlags) },
  ];
  const cards = [];
  let emergencyFromTool = [];
  let response = null;
  const usage = { inputTokens: 0, outputTokens: 0, rounds: 0 };
  for (let round = 0; round < MAX_TOOL_ROUNDS; round += 1) {
    response = await getClient().beta.messages.create({
      model: config.assistant.model,
      max_tokens: config.assistant.maxTokens,
      system: SYSTEM_PROMPT,
      tools: tools.claudeTools(),
      messages,
      output_config: { effort: config.assistant.effort },
      cache_control: { type: 'ephemeral' },
      // Server-side refusal fallback (routes a declined turn to a fallback model by category).
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
    });
    usage.rounds += 1;
    usage.inputTokens += (response.usage && response.usage.input_tokens) || 0;
    usage.outputTokens += (response.usage && response.usage.output_tokens) || 0;
    if (response.stop_reason === 'pause_turn') {
      messages.push({ role: 'assistant', content: response.content });
      continue;
    }
    if (response.stop_reason !== 'tool_use') break;
    const toolUses = response.content.filter((b) => b.type === 'tool_use');
    messages.push({ role: 'assistant', content: response.content });
    const results = await Promise.all(
      toolUses.map(async (tu) => {
        let out;
        try {
          out = await tools.runTool(db, ctx, tu.name, tu.input);
        } catch (err) {
          console.error(`[assistant] tool ${tu.name} failed:`, err && err.message ? err.message : err);
          out = { result: { error: 'The live data could not be loaded. Tell the patient to try again shortly.' }, card: null, isError: true };
        }
        if (out.card) cards.push(out.card);
        if (out.card && out.card.type === 'routing' && out.card.emergency) {
          emergencyFromTool = detectRedFlags(String(tu.input && tu.input.symptoms));
        }
        return {
          type: 'tool_result',
          tool_use_id: tu.id,
          content: JSON.stringify(out.result),
          ...(out.isError ? { is_error: true } : {}),
        };
      })
    );
    messages.push({ role: 'user', content: results });
  }

  let reply = '';
  if (response && response.stop_reason === 'refusal') {
    reply = ctx.lang === 'ur' ? 'Main is mein madad nahi kar sakta. OPD token, intezar, department ya auqaat ke bare mein poochein.' : "I can't help with that. Ask me about your token, wait times, which department to see, or OPD timings.";
  } else if (response) {
    reply = response.content
      .filter((b) => b.type === 'text')
      .map((b) => b.text)
      .join('\n')
      .trim();
  }
  if (!reply) reply = ctx.lang === 'ur' ? 'Neeche card mein tafseel dekhein.' : 'See the details in the card below.';
  const allFlags = redFlags.length ? redFlags : emergencyFromTool;
  return {
    mode: 'ai',
    model: response ? response.model : config.assistant.model,
    reply,
    cards: mergeCards(cards),
    emergency: emergencyFrom(allFlags, ctx.lang),
    usage,
  };
}

// ---- engine: offline (live tools, fixed wording) ---------------------------------------------------
const ROMAN_URDU_MARKERS = new Set([
  'hai', 'hain', 'mein', 'mujhe', 'mera', 'meri', 'meray', 'mere', 'nahi', 'nahin', 'kya', 'kab', 'kaise', 'kahan',
  'aur', 'raha', 'rahi', 'rahe', 'ho', 'ka', 'ki', 'ke', 'ko', 'se', 'chahiye', 'batayein', 'bataen', 'kitna', 'kitni',
  'kis', 'konsi', 'kaun', 'dard', 'bukhar', 'bari', 'aap', 'hum', 'yeh', 'woh', 'tha', 'thi',
]);

/** Roman Urdu or English? (offline wording follows the patient's writing; the widget choice breaks ties). */
function detectLang(text, fallback) {
  const words = String(text || '').toLowerCase().match(/[a-z]+/g) || [];
  const hits = words.filter((w) => ROMAN_URDU_MARKERS.has(w)).length;
  if (hits >= 2 || (words.length <= 3 && hits >= 1)) return 'ur';
  const english = words.filter((w) => ['the', 'is', 'my', 'i', 'have', 'which', 'what', 'when', 'where', 'how', 'and', 'a', 'to'].includes(w)).length;
  if (english >= 2) return 'en';
  return fallback;
}

function guessIntent(text) {
  const t = ` ${String(text || '').toLowerCase()} `;
  if (/\b(my token|token status|my turn|meri bari|mera token|mera number|position|kab aye|kab aaye|kitna intezar)\b/.test(t)) return 'token_status';
  if (/\b(book|booking|get a token|new token|token chahiye|token le|token book)\b/.test(t)) return 'book_token';
  if (/\b(shortest|fastest|least crowded|which branch|kaun si branch|konsi branch|kam rush|kam intezar|wait time)\b/.test(t)) return 'shortest_wait';
  if (/\b(timing|timings|time|open|close|hours|auqaat|waqt|documents|document|bring|kaghaz|kaghazat|cnic)\b/.test(t)) return 'timings_documents';
  if (looksLikeSymptoms(text)) return 'symptoms';
  if (/\b(department|specialist|doctor|which doctor|konsa doctor|kis doctor)\b/.test(t)) return 'choose_department';
  return null;
}

async function chatOffline(db, baseCtx, { intent, text, params }, redFlags) {
  // Typed messages are answered in the language they are written in; quick actions use the widget's.
  const ctx = intent ? baseCtx : { ...baseCtx, lang: detectLang(text, baseCtx.lang) };
  const c = COPY[ctx.lang];
  const lines = [];
  const cards = [];
  const kind = intent || guessIntent(text);
  const add = (out) => {
    if (out && out.card) cards.push(out.card);
    return out ? out.result : null;
  };
  if (redFlags.length) {
    lines.push(c.emergencyShort);
  } else if (kind === 'token_status') {
    const r = add(await tools.getMyTokens(db, ctx));
    if (!r.signedIn) lines.push(c.signin);
    else if (!r.activeTokens.length) lines.push(c.tokensNone);
    else lines.push(c.tokensSome(r.activeTokens.length), ...r.activeTokens.map((t) => `- ${c.tokenLine(t)}`));
  } else if (kind === 'shortest_wait') {
    const r = add(await tools.findShortestWait(db, ctx, { specialty: params.specialty }));
    lines.push(r.rankedBranches.length ? c.branchesBest(r.specialty, r.rankedBranches[0]) : c.branchesNone(r.specialty), c.branchesHint);
  } else if (kind === 'choose_department') {
    lines.push(c.chooseAsk);
  } else if (kind === 'symptoms') {
    const out = await tools.routeSymptomsTool(db, ctx, { symptoms: text });
    cards.push(out.card);
    const first = out.card.suggestions[0];
    if (first) lines.push(c.routed(first));
    lines.push(DISCLAIMER[ctx.lang]);
  } else if (kind === 'book_token') {
    const r = add(await tools.prepareBooking(db, ctx, { specialty: params.specialty, doctorId: params.doctorId, branchName: params.branchName }));
    if (r.signedIn === false) lines.push(c.signin);
    else if (r.needsSpecialty) lines.push(c.bookAsk);
    else if (r.doctorName) lines.push(c.bookReady(r));
    else lines.push(r.message);
  } else if (kind === 'timings_documents') {
    const out = await tools.getOpdTimings(db, ctx, { day: params.day, specialty: params.specialty });
    cards.push(out.card);
    lines.push(c.timings(out.card));
  } else {
    lines.push(c.unknown);
  }
  return {
    mode: 'offline',
    model: null,
    reply: lines.join('\n'),
    cards: mergeCards(cards),
    emergency: emergencyFrom(redFlags, ctx.lang),
    lang: ctx.lang,
  };
}

// ---- public entry ------------------------------------------------------------------------------
/**
 * @param {object} db
 * @param {{ messages: {role:'user'|'assistant', content:string}[], intent?: string|null,
 *           params?: object, lang: 'en'|'ur', location?: {lat,lng}|null, user?: object|null }} req
 */
async function chat(db, req, now = time.clock.now()) {
  const ctx = { user: req.user || null, lang: req.lang === 'ur' ? 'ur' : 'en', location: req.location || null, now };
  const history = req.messages;
  const latest = history[history.length - 1].content;
  const redFlags = detectRedFlags(latest);
  const params = req.params || {};

  // Structured follow-ups from card buttons (specialty pick, branch pick, location) run the tool
  // directly: they are exact requests, not conversation.
  const direct = Boolean(req.intent && params && Object.keys(params).length);
  const st = status();
  // Without env credentials Claude is still tried (an `ant auth login` profile may exist): a
  // missing credential fails locally in milliseconds and starts the cool-down.
  const tryClaude = config.assistant.enabled && Date.now() >= unavailableUntil;
  if (tryClaude && !direct) {
    try {
      const out = await chatWithClaude(db, ctx, history, redFlags);
      verified = true;
      return out;
    } catch (err) {
      const { reason, coolMs } = classifyError(err);
      markUnavailable(reason, coolMs);
      if (reason !== 'not_configured') console.warn(`[assistant] Claude unavailable (${reason}):`, err && err.message ? err.message : err);
      const out = await chatOffline(db, ctx, { intent: req.intent, text: latest, params }, redFlags);
      out.notice = { reason, text: COPY[ctx.lang].offlineNotice };
      return out;
    }
  }
  const out = await chatOffline(db, ctx, { intent: req.intent, text: latest, params }, redFlags);
  if (!direct) out.notice = { reason: st.reason || 'offline', text: COPY[ctx.lang].offlineNotice };
  return out;
}

module.exports = { chat, status, setClient, guessIntent, detectLang, classifyError, mergeCards, INTENTS, SYSTEM_PROMPT, COPY };
