// Pure helpers of the Smart OPD Care Navigator (unit-tested in assistant.test.js).

/** Quick actions: the five capabilities, bilingual labels. */
export const QUICK_ACTIONS = [
  { intent: 'token_status', en: 'Check my token status', ur: 'Mera token status' },
  { intent: 'shortest_wait', en: 'Which branch has the shortest wait?', ur: 'Kis branch mein sab se kam intezar hai?' },
  { intent: 'choose_department', en: 'Help me choose a department', ur: 'Department chunne mein madad' },
  { intent: 'book_token', en: 'Book an OPD token via chat', ur: 'Chat se OPD token book karein' },
  { intent: 'timings_documents', en: 'Hospital timings & required documents', ur: 'Hospital auqaat aur zaroori kaghazat' },
];

export const UI_TEXT = {
  en: {
    title: 'Smart OPD Care Navigator',
    badgeAi: 'Connected to Live Queue & AI Engine',
    badgeOffline: 'Live Queue connected · chat AI offline',
    clear: 'Clear chat',
    close: 'Close assistant',
    placeholder: 'Ask about your token, wait times, departments…',
    send: 'Send',
    greeting: (name) =>
      `Assalam-o-Alaikum${name ? `, ${name}` : ''}! I'm your Smart OPD Care Navigator. I can check your token, find the branch with the shortest wait, suggest a department for your symptoms, book or cancel a token, and tell you about doctors, branches and OPD timings. Ask me anything, in English or Roman Urdu.`,
    disclaimer: 'I help route you to the right specialist; I do not provide medical diagnoses.',
    thinking: 'Checking the live queue…',
    retry: 'Retry',
    trigger: 'Ask Smart OPD AI',
    lang: 'Language',
    stop: 'Stop answering',
    stopped: 'Stopped.',
    copy: 'Copy answer',
    copied: 'Copied',
    speak: 'Read aloud',
    stopSpeaking: 'Stop reading',
    good: 'Helpful',
    bad: 'Not helpful',
    thanksFeedback: 'Thanks for the feedback',
    regenerate: 'Regenerate answer',
    voice: 'Speak your question',
    listening: 'Listening… tap to stop',
    expand: 'Expand chat',
    collapse: 'Shrink chat',
    scrollDown: 'Jump to latest message',
    tools: {
      get_my_tokens: 'Checking your token…',
      find_shortest_wait: 'Comparing branches with the AI wait engine…',
      route_symptoms: 'Matching symptoms to a department…',
      prepare_booking: 'Finding the best doctor to book…',
      get_opd_timings: 'Loading OPD timings…',
      list_branches: 'Loading branches…',
      list_doctors: 'Checking doctors and predicted waits…',
      get_my_appointments: 'Loading your appointments…',
      prepare_cancel: 'Loading your tokens…',
    },
  },
  ur: {
    title: 'Smart OPD Care Navigator',
    badgeAi: 'Live Queue aur AI Engine se connected',
    badgeOffline: 'Live Queue connected · chat AI offline',
    clear: 'Chat saaf karein',
    close: 'Assistant band karein',
    placeholder: 'Token, intezar, department ke bare mein poochein…',
    send: 'Bhejein',
    greeting: (name) =>
      `Assalam-o-Alaikum${name ? `, ${name}` : ''}! Main aap ka Smart OPD Care Navigator hoon. Main aap ka token check kar sakta hoon, kam intezar wali branch dhoond sakta hoon, alamaat ke mutabiq department bata sakta hoon, token book ya cancel kar sakta hoon, aur doctors, branches aur OPD auqaat bata sakta hoon. English ya Roman Urdu mein kuch bhi poochein.`,
    disclaimer: 'Main aap ko sahi specialist tak pohanchane mein madad karta hoon; main medical diagnosis nahi deta.',
    thinking: 'Live queue check ho rahi hai…',
    retry: 'Dobara koshish',
    trigger: 'Ask Smart OPD AI',
    lang: 'Zaban',
    stop: 'Jawab rokein',
    stopped: 'Rok diya gaya.',
    copy: 'Jawab copy karein',
    copied: 'Copy ho gaya',
    speak: 'Parh kar sunayein',
    stopSpeaking: 'Parhna band karein',
    good: 'Mufeed',
    bad: 'Mufeed nahi',
    thanksFeedback: 'Feedback ka shukriya',
    regenerate: 'Dobara jawab banayein',
    voice: 'Bol kar poochein',
    listening: 'Sun raha hoon… rokne ke liye dabayein',
    expand: 'Chat bara karein',
    collapse: 'Chat chhota karein',
    scrollDown: 'Naye message par jayein',
    tools: {
      get_my_tokens: 'Aap ka token check ho raha hai…',
      find_shortest_wait: 'AI engine se branches ka muqabla…',
      route_symptoms: 'Alamaat se department mila raha hoon…',
      prepare_booking: 'Book karne ke liye behtareen doctor…',
      get_opd_timings: 'OPD auqaat load ho rahe hain…',
      list_branches: 'Branches load ho rahi hain…',
      list_doctors: 'Doctors aur intezar check ho raha hai…',
      get_my_appointments: 'Aap ki appointments load ho rahi hain…',
      prepare_cancel: 'Aap ke tokens load ho rahe hain…',
    },
  },
};

/**
 * Split assistant text into blocks for safe rendering (no HTML): paragraphs and "- " bullet
 * lists; inline **bold** becomes { bold: true } segments.
 */
export function parseReply(text) {
  const blocks = [];
  let list = null;
  for (const raw of String(text || '').split('\n')) {
    const line = raw.trim();
    if (!line) {
      list = null;
      continue;
    }
    const bullet = /^([-*•]|\d+[.)])\s+(.*)$/.exec(line);
    if (bullet) {
      if (!list) {
        list = { type: 'list', items: [] };
        blocks.push(list);
      }
      list.items.push(inline(bullet[2]));
    } else {
      list = null;
      blocks.push({ type: 'p', segments: inline(line) });
    }
  }
  return blocks;
}

export function inline(text) {
  const out = [];
  const re = /\*\*(.+?)\*\*/g;
  let last = 0;
  let m;
  while ((m = re.exec(text))) {
    if (m.index > last) out.push({ text: text.slice(last, m.index) });
    out.push({ text: m[1], bold: true });
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push({ text: text.slice(last) });
  return out;
}

/** "about 12 min" / "under 5 min" for a predicted wait (null -> "—"). */
export function waitLabel(minutes, lang = 'en') {
  if (minutes === null || minutes === undefined || !Number.isFinite(Number(minutes))) return '—';
  const m = Math.round(Number(minutes));
  if (lang === 'ur') return m < 5 ? '5 min se kam' : `~${m} min`;
  return m < 5 ? 'under 5 min' : `~${m} min`;
}

/** The text history sent to the server: user/assistant text only, last 20 turns. */
/** Clock time of a message ("14:05") for the small timestamp under it. */
export function clockTime(at) {
  if (!at) return '';
  const d = new Date(at);
  return Number.isNaN(d.getTime()) ? '' : `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

/** Plain text of a reply (for copy and read-aloud): markdown bold markers removed. */
export function plainText(text) {
  return String(text || '').replace(/\*\*(.+?)\*\*/g, '$1').replace(/\*(.+?)\*/g, '$1');
}

/** Parse a Server-Sent Events buffer -> { events: [{event, data}], rest } (rest = incomplete tail). */
export function parseSse(buffer) {
  const parts = buffer.split(/\r?\n\r?\n/);
  const rest = parts.pop();
  const events = [];
  for (const part of parts) {
    let event = 'message';
    const data = [];
    for (const line of part.split(/\r?\n/)) {
      if (line.startsWith('event:')) event = line.slice(6).trim();
      else if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''));
    }
    if (!data.length) continue;
    try {
      events.push({ event, data: JSON.parse(data.join('\n')) });
    } catch {
      /* ignore a malformed event */
    }
  }
  return { events, rest };
}

export function historyForServer(messages) {
  return messages
    .filter((m) => (m.role === 'user' || m.role === 'assistant') && typeof m.text === 'string' && m.text.trim() && !m.local)
    .map((m) => ({ role: m.role, content: m.text.slice(0, 2000) }))
    .slice(-20);
}

/** Engine label for the branch card ("Random Forest rf-…" or the formula baseline). */
export function engineLabel(engine) {
  if (!engine) return null;
  return engine.kind === 'random_forest' ? `Random Forest ${engine.version}` : 'Baseline estimate (Eq. 6.2)';
}
