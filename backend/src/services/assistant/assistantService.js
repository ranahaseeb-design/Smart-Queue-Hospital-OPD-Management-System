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
const conv = require('./conversation');
const { detectRedFlags, looksLikeSymptoms, DISCLAIMER, EMERGENCY_CONTACTS } = require('./symptomRouter');

const INTENTS = ['token_status', 'shortest_wait', 'choose_department', 'book_token', 'timings_documents'];
const MAX_TOOL_ROUNDS = 6;
const URDU_DAYS = { monday: 'Peer', tuesday: 'Mangal', wednesday: 'Budh', thursday: 'Jumeraat', friday: 'Jumma', saturday: 'Hafta', sunday: 'Itwaar' };

const SYSTEM_PROMPT = `You are the Smart OPD Care Navigator, the friendly AI assistant of a multi-branch hospital OPD in Lahore (branches: Model Town, Gulberg, Johar Town). You run inside the hospital's Smart OPD website, connected to the live token queues, doctor schedules and the AI wait-time engine (a Random Forest model).

Live tools (always use them for hospital facts):
1. Token status: get_my_tokens. Cancel a waiting token: prepare_cancel (the patient presses "Cancel token" in the card; you cannot cancel).
2. Which branch has the shortest wait: find_shortest_wait (Random Forest prediction for a patient joining now, live congestion, distance when the patient shared location).
3. Choose a department from symptoms: ALWAYS call route_symptoms first, then name the suggested department and say the disclaimer "I help route you to the right specialist; I do not provide medical diagnoses." (in the patient's language).
4. Book an OPD token: prepare_booking. You cannot issue tokens yourself; the patient presses "Confirm & get token" in the card under your reply.
5. OPD timings and documents to bring: get_opd_timings.
6. Branches (addresses, departments, live load): list_branches. Wait / crowding at one branch ("how long is the wait in Model Town?"): get_branch_wait. Doctors by specialty / branch with today's availability and predicted wait: list_doctors. "Where should I go right now?": find_shortest_wait (pass nearArea when they name where they are, e.g. DHA, which is an area and not a branch).
7. The patient's appointments: get_my_appointments.

How Smart OPD works (you may explain this): patients take a token online or at the kiosk and follow their place live; the waiting time is predicted by a Random Forest model from patients ahead, the doctor's recent pace, priority patients, time of day and session hours, and falls back to "patients ahead x average consultation time" when the AI service is unavailable; it updates whenever the queue moves. Seniors (60+) and differently-abled patients get priority. A busy token can be switched to a faster doctor or branch with "Compare & switch" (the new token is issued before the old one is cancelled; never without consent). Appointments (time slots) are booked, rescheduled or cancelled on the Appointments page and checked in on arrival. Lab and pharmacy tokens are created by the doctor after the consultation. Notifications arrive in the portal (bell) when the turn is near. The patient's location is used only for distance and never stored. Fees, parking and phone numbers are not in the system: send those to the branch reception.

Conversation:
- Be a warm, natural chat partner. Answer small talk ("how are you", greetings, thanks, jokes) like a friendly person would, briefly, then offer help.
- You may answer general questions on any harmless topic (general knowledge, how-to, language, maths, everyday advice) briefly and accurately, then, when it fits, mention what you can do for their hospital visit. Say so honestly when you do not know something.
- General health information (what a department does, healthy habits, how to prepare for a visit) is fine; you never diagnose.

Rules:
- Facts about queues, waits, doctors, rooms, timings, appointments and documents come only from tool results in this conversation. Never invent numbers, names or times. If a tool says the patient is not signed in, say they need to sign in to the patient portal (a sign-in button appears in the card).
- Never diagnose, name a disease as their diagnosis, or recommend medicines or doses. You route to departments.
- Emergencies: if route_symptoms reports a red flag, or the patient describes something life-threatening, tell them first and plainly to go to the nearest emergency department or call Rescue 1122 now (a red emergency card with call buttons is shown). Do not offer an OPD token for it.
- Language: reply in the patient's language. If they write Roman Urdu (Urdu in Latin letters, e.g. "meri bari kab aye gi"), reply in Roman Urdu; if English, reply in English. The context note gives the language chosen in the widget for when it is unclear. Never use Urdu script.
- Style: warm, short and clear: 1-4 short sentences or a few bullets. The card under your reply already shows the full table, so summarise the key point (e.g. best branch and predicted wait) instead of repeating every row. Use minutes like "about 25 min". Plain text with at most simple "- " bullets and **bold**; no headings, no tables.`;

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
/** One model turn: streamed (text deltas to hooks.onText) when the caller streams, else a plain call. */
async function modelTurn(params, hooks) {
  if (!hooks.onText) return getClient().beta.messages.create(params, { signal: hooks.signal });
  let jsonRetries = 0;
  for (;;) {
    const stream = getClient().beta.messages.stream(params, { signal: hooks.signal });
    let streamed = '';
    stream.on('text', (delta) => {
      streamed += delta;
      hooks.onText(delta);
    });
    try {
      return await stream.finalMessage();
    } catch (err) {
      // A tool input that could not be parsed (eager input streaming) or a dropped connection is
      // retried; typed API errors and aborts go to the caller.
      if (err instanceof Anthropic.APIError || (hooks.signal && hooks.signal.aborted) || jsonRetries++ >= 2) throw err;
      if (streamed && hooks.onReset) hooks.onReset();
    }
  }
}

async function chatWithClaude(db, ctx, history, redFlags, hooks = {}) {
  const messages = [
    ...history.map((m) => ({ role: m.role, content: m.content })),
    // Mid-conversation system message: per-request facts without touching the cached system prompt.
    { role: 'system', content: contextNote(ctx, redFlags) },
  ];
  const streaming = Boolean(hooks.onText);
  const toolDefs = tools.claudeTools().map((t) => (streaming ? { ...t, eager_input_streaming: true } : t));
  const cards = [];
  const texts = [];
  let emergencyFromTool = [];
  let response = null;
  const usage = { inputTokens: 0, outputTokens: 0, rounds: 0 };
  for (let round = 0; round < MAX_TOOL_ROUNDS; round += 1) {
    if (round > 0 && streaming && texts.length && texts[texts.length - 1]) hooks.onText('\n\n');
    response = await modelTurn(
      {
        model: config.assistant.model,
        max_tokens: config.assistant.maxTokens,
        system: SYSTEM_PROMPT,
        tools: toolDefs,
        messages,
        output_config: { effort: config.assistant.effort },
        cache_control: { type: 'ephemeral' },
        // Server-side refusal fallback (routes a declined turn to a fallback model by category).
        betas: ['server-side-fallback-2026-07-01'],
        fallbacks: 'default',
      },
      hooks
    );
    usage.rounds += 1;
    usage.inputTokens += (response.usage && response.usage.input_tokens) || 0;
    usage.outputTokens += (response.usage && response.usage.output_tokens) || 0;
    texts.push(
      response.content
        .filter((b) => b.type === 'text')
        .map((b) => b.text)
        .join('')
        .trim()
    );
    if (response.stop_reason === 'pause_turn') {
      messages.push({ role: 'assistant', content: response.content });
      continue;
    }
    if (response.stop_reason !== 'tool_use') break;
    const toolUses = response.content.filter((b) => b.type === 'tool_use');
    if (!toolUses.length) break;
    messages.push({ role: 'assistant', content: response.content });
    const results = await Promise.all(
      toolUses.map(async (tu) => {
        if (hooks.onTool) hooks.onTool(tu.name);
        let out;
        try {
          out = await tools.runTool(db, ctx, tu.name, tu.input);
        } catch (err) {
          console.error(`[assistant] tool ${tu.name} failed:`, err && err.message ? err.message : err);
          out = { result: { error: 'The live data could not be loaded. Tell the patient to try again shortly.' }, card: null, isError: true };
        }
        if (out.card) {
          cards.push(out.card);
          if (hooks.onCard) hooks.onCard(out.card);
        }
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

  let reply = texts.filter(Boolean).join('\n\n');
  if (response && response.stop_reason === 'refusal') {
    reply = ctx.lang === 'ur' ? 'Main is mein madad nahi kar sakta. OPD token, intezar, department ya auqaat ke bare mein poochein.' : "I can't help with that. Ask me about your token, wait times, which department to see, or OPD timings.";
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
  if (/\b(my token|token status|my turn|my wait|my position|how long (is|will) my|meri bari|mera token|mera number|position|kab aye|kab aaye|kitna intezar)\b/.test(t)) return 'token_status';
  if (/\b(book|booking|get a token|new token|token chahiye|token le|token book)\b/.test(t)) return 'book_token';
  if (/\b(shortest|fastest|least crowded|which branch|kaun si branch|konsi branch|kam rush|kam intezar|wait time)\b/.test(t)) return 'shortest_wait';
  if (/\b(timing|timings|time|open|close|hours|auqaat|waqt|documents|document|bring|kaghaz|kaghazat|cnic)\b/.test(t)) return 'timings_documents';
  if (looksLikeSymptoms(text)) return 'symptoms';
  if (/\b(department|specialist|doctor|which doctor|konsa doctor|kis doctor)\b/.test(t)) return 'choose_department';
  return null;
}

/** Short words of the offline engine that are not task replies. */
const TALK = {
  en: {
    hello: 'Hello!',
    howAreYou: "I'm doing well, thanks for asking!",
    timeNow: (now) => `It is **${time.formatTime(now).slice(0, 5)}** on ${time.dayName(now)}, ${time.formatDate(now)} (hospital time, Lahore).`,
    timeTail: 'OPD sessions usually run in the morning and afternoon; ask "OPD timings today" for each branch.',
    branches: (items) =>
      items.length
        ? `We have ${items.length} branches: ${items.map((b) => `**${b.name}**`).join(', ')}. Their addresses, departments and how many patients are waiting right now are below.`
        : 'No branch is open right now.',
    departments: (list) => `Our OPD departments are: ${list.join(', ')}. Pick one to book, or tell me your symptoms and I will suggest the right one.`,
    doctors: (r) => {
      if (!r.doctors.length) return `I could not find a doctor${r.specialty !== 'all' ? ` in ${r.specialty}` : ''}${r.branch !== 'all' ? ` at ${r.branch}` : ''}.`;
      const open = r.doctors.filter((d) => d.acceptingNow);
      const best = open.filter((d) => d.predictedWaitMinutes !== null).sort((a, b) => a.predictedWaitMinutes - b.predictedWaitMinutes)[0];
      return [
        `I found ${r.doctors.length} doctor${r.doctors.length === 1 ? '' : 's'}${r.specialty !== 'all' ? ` in ${r.specialty}` : ''}${r.branch !== 'all' ? ` at ${r.branch}` : ''}; ${open.length} ${open.length === 1 ? 'is' : 'are'} taking walk-in tokens now.`,
        best ? `The shortest predicted wait is ${time.waitText(best.predictedWaitMinutes)} with **${best.name}** (${best.branchName}).` : '',
      ].filter(Boolean).join(' ');
    },
    appointmentsNone: 'You have no upcoming appointments. You can book a time slot on the Appointments page.',
    appointments: (items) => `You have ${items.length} upcoming appointment${items.length === 1 ? '' : 's'}:`,
    appointmentLine: (a) => `${a.doctor} (${a.specialty}), ${a.branch}: ${a.slotStart.replace('T', ' ').slice(0, 16)}${a.status === 'CHECKED_IN' ? ' (checked in)' : ''}`,
    branchWait: (r) =>
      r.bySpecialty.length
        ? `**${r.branch}** right now: ${r.waitingNow} patient${r.waitingNow === 1 ? '' : 's'} waiting. Predicted wait if you join now (Random Forest):`
        : `**${r.branch}** right now: ${r.waitingNow} patients waiting, but no doctor there is taking walk-in tokens at the moment.`,
    branchWaitLine: (x) => `${x.specialty}: ${time.waitText(x.predictedWaitMinutes)} with ${x.doctor}`,
    notBranch: (area, names) => `There is no ${area} branch; our branches are ${names}. Here is the ranking with distance from ${area}:`,
    cancelNone: 'You have no waiting token that can be cancelled right now.',
    cancelSome: 'Press **Cancel token** on the token you want to cancel below. Cancelling cannot be undone.',
    fallback:
      "I'm not sure I understood that. The open-topic AI engine is offline right now, so I answer from the hospital's live data. I can help with:\n- your **token status** and predicted wait\n- the branch with the **shortest wait** for a specialty\n- the right **department** for your symptoms\n- **booking** or cancelling a token, and your appointments\n- **doctors, branches and OPD timings**\nTry \"Which branch has the shortest wait for ENT?\" or describe your symptoms.",
  },
  ur: {
    hello: 'Assalam o Alaikum!',
    howAreYou: 'Main theek hoon, poochne ka shukriya!',
    timeNow: (now) => `Abhi **${time.formatTime(now).slice(0, 5)}** baje hain, ${URDU_DAYS[time.dayName(now).toLowerCase()] || time.dayName(now)}, ${time.formatDate(now)} (hospital time, Lahore).`,
    timeTail: 'OPD sessions aam tor par subah aur dopehar mein hote hain; har branch ke liye "aaj ke OPD auqaat" poochein.',
    branches: (items) =>
      items.length
        ? `Hamari ${items.length} branches hain: ${items.map((b) => `**${b.name}**`).join(', ')}. Un ke pate, departments aur abhi kitne mareez intezar mein hain neeche dekhein.`
        : 'Abhi koi branch khuli nahi.',
    departments: (list) => `Hamare OPD departments: ${list.join(', ')}. Book karne ke liye koi aik chunein, ya apni alamaat batayein main sahi department bata doon ga.`,
    doctors: (r) => {
      if (!r.doctors.length) return `${r.specialty !== 'all' ? `${r.specialty} ka ` : ''}koi doctor${r.branch !== 'all' ? ` ${r.branch} mein` : ''} nahi mila.`;
      const open = r.doctors.filter((d) => d.acceptingNow);
      const best = open.filter((d) => d.predictedWaitMinutes !== null).sort((a, b) => a.predictedWaitMinutes - b.predictedWaitMinutes)[0];
      return [
        `${r.specialty !== 'all' ? `${r.specialty} ke ` : ''}${r.doctors.length} doctor mile${r.branch !== 'all' ? ` (${r.branch})` : ''}; ${open.length} abhi walk-in token le rahe hain.`,
        best ? `Sab se kam andaazan intezar **${best.name}** (${best.branchName}) ke paas taqreeban ${best.predictedWaitMinutes} minute hai.` : '',
      ].filter(Boolean).join(' ');
    },
    appointmentsNone: 'Aap ki koi aane wali appointment nahi. Appointments page par waqt book kar sakte hain.',
    appointments: (items) => `Aap ki ${items.length} aane wali appointment hain:`,
    appointmentLine: (a) => `${a.doctor} (${a.specialty}), ${a.branch}: ${a.slotStart.replace('T', ' ').slice(0, 16)}${a.status === 'CHECKED_IN' ? ' (check in ho chuka)' : ''}`,
    branchWait: (r) =>
      r.bySpecialty.length
        ? `**${r.branch}** mein abhi ${r.waitingNow} mareez intezar mein hain. Abhi token lene par andaazan intezar (Random Forest):`
        : `**${r.branch}** mein abhi ${r.waitingNow} mareez intezar mein hain, lekin is waqt koi doctor walk-in token nahi le raha.`,
    branchWaitLine: (x) => `${x.specialty}: taqreeban ${x.predictedWaitMinutes} minute (${x.doctor})`,
    notBranch: (area, names) => `${area} mein hamari koi branch nahi; hamari branches ${names} hain. ${area} se fasle ke sath ranking yeh hai:`,
    cancelNone: 'Abhi aap ka koi waiting token nahi jo cancel ho sake.',
    cancelSome: 'Jis token ko cancel karna hai us par neeche **Cancel token** dabayein. Cancel wapas nahi hota.',
    fallback:
      'Maaf kijiye, main samajh nahi saka. Open-topic AI engine abhi offline hai, is liye main hospital ke live data se jawab deta hoon. Main in mein madad kar sakta hoon:\n- aap ka **token status** aur intezar\n- kisi specialty ke liye **kam intezar** wali branch\n- alamaat ke mutabiq sahi **department**\n- token **book** ya cancel karna, aur appointments\n- **doctors, branches aur OPD auqaat**\nMaslan poochein "ENT ke liye kis branch mein kam intezar hai?" ya apni alamaat batayein.',
  },
};

/** Which task a typed message asks for (offline engine). Order matters: specific before broad. */
function offlineTask(text, smallTalk, faq) {
  if (conv.asksForTime(text)) return 'time';
  if (faq && faq.tool === 'cancel') return 'cancel';
  if (faq && faq.key !== 'appointments') return 'faq';
  if (faq && faq.key === 'appointments') return /\b(my|meri|meray|mere)\b/i.test(text) ? 'my_appointments' : 'faq';
  if (conv.asksForWait(text)) return conv.extractBranch(text) ? 'branch_wait' : 'shortest_wait';
  const intent = guessIntent(text);
  if (intent === 'token_status') return 'token_status';
  if (conv.asksForDepartments(text)) return 'departments';
  if (conv.asksForBranches(text)) return 'branches';
  if (intent === 'book_token') return 'book_token';
  if (intent === 'shortest_wait') return 'shortest_wait';
  if (conv.asksForDoctors(text) && !(looksLikeSymptoms(text) && !conv.extractSpecialty(text))) return 'doctors';
  if (intent === 'timings_documents') return 'timings_documents';
  if (smallTalk && smallTalk.key !== 'unwell' && smallTalk.key !== 'greeting' && smallTalk.key !== 'how_are_you') return 'small_talk';
  if (intent === 'symptoms') return 'symptoms';
  if (smallTalk) return 'small_talk';
  if (intent === 'choose_department') return 'choose_department';
  return null;
}

async function chatOffline(db, baseCtx, { intent, text, params }, redFlags) {
  // Typed messages are answered in the language they are written in; quick actions use the widget's.
  const ctx = intent ? baseCtx : { ...baseCtx, lang: detectLang(text, baseCtx.lang) };
  const lang = ctx.lang;
  const c = COPY[lang];
  const t = TALK[lang];
  const lines = [];
  const cards = [];
  const add = (out) => {
    if (out && out.card) cards.push(out.card);
    return out ? out.result : null;
  };
  const smallTalk = intent ? null : conv.matchSmallTalk(text);
  const faq = intent ? null : conv.matchFaq(text);
  const kind = intent || offlineTask(text, smallTalk, faq);
  const available = intent && params.specialty ? null : await tools.availableSpecialties(db);
  const specialty = params.specialty || (intent ? null : conv.extractSpecialty(text, available));
  const branchName = params.branchName || (intent ? null : conv.extractBranch(text));
  const day = params.day || (intent ? null : conv.extractDay(text));

  // "Hi, which branch is fastest?" -> greet, then answer the task.
  if (!intent && smallTalk && kind !== 'small_talk' && !redFlags.length) {
    if (smallTalk.key === 'greeting') lines.push(t.hello);
    if (smallTalk.key === 'how_are_you') lines.push(t.howAreYou);
  }

  if (redFlags.length) {
    lines.push(c.emergencyShort);
  } else if (kind === 'time') {
    lines.push(t.timeNow(ctx.now), t.timeTail);
  } else if (kind === 'token_status') {
    const r = add(await tools.getMyTokens(db, ctx));
    if (!r.signedIn) lines.push(c.signin);
    else if (!r.activeTokens.length) lines.push(c.tokensNone);
    else lines.push(c.tokensSome(r.activeTokens.length), ...r.activeTokens.map((x) => `- ${c.tokenLine(x)}`));
  } else if (kind === 'branch_wait') {
    const r = add(await tools.branchWait(db, ctx, { branchName, specialty: params.specialty || (intent ? null : conv.extractSpecialty(text, available)) }));
    lines.push(t.branchWait(r), ...r.bySpecialty.map((x) => `- ${t.branchWaitLine(x)}`));
  } else if (kind === 'shortest_wait') {
    const area = intent ? null : conv.extractArea(text);
    const r = add(await tools.findShortestWait(db, ctx, { specialty, nearArea: area ? area.name : undefined }));
    if (r.fromArea) lines.push(t.notBranch(r.fromArea.replace(' Phase 5', ''), 'Model Town, Gulberg, Johar Town'));
    lines.push(r.rankedBranches.length ? c.branchesBest(r.specialty, r.rankedBranches[0]) : c.branchesNone(r.specialty));
    if (!r.usedLocation) lines.push(c.branchesHint);
  } else if (kind === 'choose_department') {
    lines.push(c.chooseAsk);
  } else if (kind === 'symptoms') {
    const out = await tools.routeSymptomsTool(db, ctx, { symptoms: text });
    cards.push(out.card);
    const first = out.card.suggestions[0];
    if (first) lines.push(c.routed(first));
    lines.push(DISCLAIMER[lang]);
  } else if (kind === 'book_token') {
    const r = add(await tools.prepareBooking(db, ctx, { specialty, doctorId: params.doctorId, branchName }));
    if (r.signedIn === false) lines.push(c.signin);
    else if (r.needsSpecialty) lines.push(c.bookAsk);
    else if (r.doctorName) lines.push(c.bookReady(r));
    else lines.push(r.message);
  } else if (kind === 'timings_documents') {
    const out = await tools.getOpdTimings(db, ctx, { day, specialty });
    cards.push(out.card);
    lines.push(c.timings(out.card));
  } else if (kind === 'branches') {
    const out = await tools.listBranches(db, ctx);
    cards.push(out.card);
    lines.push(t.branches(out.card.items));
  } else if (kind === 'departments') {
    cards.push({ type: 'specialties', items: available });
    lines.push(t.departments(available));
  } else if (kind === 'doctors') {
    const r = add(await tools.listDoctors(db, ctx, { specialty, branchName }));
    lines.push(t.doctors(r));
  } else if (kind === 'my_appointments') {
    const r = add(await tools.getMyAppointments(db, ctx));
    if (r.signedIn === false) lines.push(faq ? faq[lang] : c.signin);
    else if (!r.appointments.length) lines.push(t.appointmentsNone);
    else lines.push(t.appointments(r.appointments), ...r.appointments.map((a) => `- ${t.appointmentLine(a)}`));
  } else if (kind === 'cancel') {
    if (ctx.user && ctx.user.role === 'PATIENT') {
      const r = add(await tools.prepareCancel(db, ctx));
      lines.push(r.cancellableTokens.length ? t.cancelSome : t.cancelNone);
      if (/appointment/i.test(text || '')) lines.push(faq[lang]);
    } else {
      lines.push(faq ? faq[lang] : c.signin);
    }
  } else if (kind === 'faq') {
    lines.push(faq[lang]);
  } else if (kind === 'small_talk') {
    lines.push(smallTalk[lang]);
  } else {
    lines.push(t.fallback);
  }
  return {
    mode: 'offline',
    model: null,
    reply: lines.join('\n'),
    cards: mergeCards(cards),
    emergency: emergencyFrom(redFlags, lang),
    lang,
    topic: kind || 'unknown',
  };
}

// ---- public entry ------------------------------------------------------------------------------
/**
 * @param {object} db
 * @param {{ messages: {role:'user'|'assistant', content:string}[], intent?: string|null,
 *           params?: object, lang: 'en'|'ur', location?: {lat,lng}|null, user?: object|null }} req
 */
async function chat(db, req, now = time.clock.now(), hooks = {}) {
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
      const out = await chatWithClaude(db, ctx, history, redFlags, hooks);
      verified = true;
      return out;
    } catch (err) {
      if (hooks.signal && hooks.signal.aborted) throw err;
      if (hooks.onReset) hooks.onReset();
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

module.exports = { chat, status, setClient, guessIntent, detectLang, classifyError, mergeCards, offlineTask, INTENTS, SYSTEM_PROMPT, COPY, TALK };
