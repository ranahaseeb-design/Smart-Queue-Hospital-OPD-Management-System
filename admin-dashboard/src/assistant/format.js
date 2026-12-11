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
      `Assalam-o-Alaikum${name ? `, ${name}` : ''}! I'm your Smart OPD Care Navigator. I can check your token, find the branch with the shortest wait, suggest a department for your symptoms, book a token and share OPD timings. You can write in English or Roman Urdu.`,
    disclaimer: 'I help route you to the right specialist; I do not provide medical diagnoses.',
    thinking: 'Checking the live queue…',
    retry: 'Retry',
    trigger: 'Ask Smart OPD AI',
    lang: 'Language',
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
      `Assalam-o-Alaikum${name ? `, ${name}` : ''}! Main aap ka Smart OPD Care Navigator hoon. Main aap ka token check kar sakta hoon, kam intezar wali branch dhoond sakta hoon, alamaat ke mutabiq department bata sakta hoon, token book kar sakta hoon aur OPD auqaat bata sakta hoon. English ya Roman Urdu mein likhein.`,
    disclaimer: 'Main aap ko sahi specialist tak pohanchane mein madad karta hoon; main medical diagnosis nahi deta.',
    thinking: 'Live queue check ho rahi hai…',
    retry: 'Dobara koshish',
    trigger: 'Ask Smart OPD AI',
    lang: 'Zaban',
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
