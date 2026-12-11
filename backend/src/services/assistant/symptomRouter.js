'use strict';
/**
 * Symptom -> department routing for the Smart OPD Care Navigator (English + Roman Urdu).
 *
 * Deterministic on purpose: emergency red flags must never depend on a language model, so every
 * patient message is scanned here first and the red Emergency Alert Card is shown whenever a
 * red flag matches (a false alarm is safer than a miss). The same router backs the
 * `route_symptoms` tool Claude calls, and the offline (no API key) mode.
 *
 * This is routing, not diagnosis: it names the OPD department that sees a complaint.
 */

const DISCLAIMER = {
  en: 'I help route you to the right specialist; I do not provide medical diagnoses.',
  ur: 'Main aap ko sahi specialist tak pohanchane mein madad karta hoon; main medical diagnosis nahi deta.',
};

/** Emergency numbers in Lahore (all three branches are in Lahore). */
const EMERGENCY_CONTACTS = [
  { label: 'Rescue 1122', number: '1122' },
  { label: 'Edhi Ambulance 115', number: '115' },
];

/**
 * Red flags: each has a pattern list (matched on normalised text) and a bilingual label.
 * Patterns are written for normalised text: lower case, punctuation removed, single spaces.
 */
const RED_FLAGS = [
  {
    key: 'cardiac',
    en: 'Severe or spreading chest pain (possible heart attack)',
    ur: 'Seenay mein shadeed ya phailta hua dard (heart attack ka khatra)',
    patterns: [
      /\b(severe|crushing|heavy|tight|tightness|squeezing|unbearable|bad) (chest|chest pain)/,
      /\bchest pain\b.*\b(arm|jaw|sweat|sweating|vomit|breath|faint)/,
      /\b(arm|jaw)\b.*\bchest pain\b/,
      /\bheart attack\b/,
      /\bdil ka dora\b/,
      /\bseen(e|ay|a) (mein|me|main) (shadeed|bohat|bahut|tez) dard\b/,
    ],
  },
  {
    key: 'breathing',
    en: 'Difficulty breathing',
    ur: 'Saans lene mein shadeed mushkil',
    patterns: [
      /\b(cant|cannot|can not|unable to|struggling to|hard to|difficulty|trouble) (breathe|breathing)\b/,
      /\b(not|isnt|is not) breathing\b/,
      /\bshortness of breath at rest\b/,
      /\bgasping\b/,
      /\bchoking\b/,
      /\bsaa?ns? (nahi|nahin|nai) (aa|a) (raha|rahi|rha|rhi)\b/,
      /\bsaa?ns? (lene|lenay) (mein|me|main) (mushkil|takleef|dikkat)\b/,
      /\bsaa?ns? (ruk|rukk|band ho)/,
      /\bdam ghut/,
    ],
  },
  {
    key: 'stroke',
    en: 'Stroke signs (face drooping, slurred speech, one-sided weakness)',
    ur: 'Falij ki alamaat (munh terha, zaban larkharana, ek taraf kamzori)',
    patterns: [
      /\bstroke\b/,
      /\bface (drooping|droop|is drooping)\b/,
      /\bslurred speech\b/,
      /\b(one side|one sided|left side|right side) (weakness|numbness|paralysis)\b/,
      /\b(weakness|numbness|paralysis) (on|in) (one|the left|the right) (side|arm|leg)\b/,
      /\bcant (move|feel) (my|his|her) (arm|leg|face)\b/,
      /\bfalij\b/,
      /\bmunh (terha|tehra|tedha)\b/,
      /\bzaban (larkhara|larkharana|larkharati)/,
    ],
  },
  {
    key: 'unconscious',
    en: 'Unconscious, fainted or not responding',
    ur: 'Behosh ya jawab nahi de raha',
    patterns: [
      /\bunconscious\b/,
      /\b(fainted|passed out|collapsed)\b/,
      /\bnot (responding|waking up)\b/,
      /\bunresponsive\b/,
      /\bbehosh\b/,
      /\bhosh (nahi|nahin|mein nahi)\b/,
    ],
  },
  {
    key: 'seizure',
    en: 'Seizure / fits',
    ur: 'Dora ya jhatke (mirgi)',
    patterns: [/\bseizure/, /\bconvuls/, /\b(having|had|getting) (a )?fits?\b/, /\bdora (para|pada|parha|par gaya)\b/, /\bmirgi\b/, /\bjhatk(e|ay) (aa|a) (rahe|rhe)\b/],
  },
  {
    key: 'bleeding',
    en: 'Heavy bleeding that does not stop',
    ur: 'Bohat zyada khoon jo ruk nahi raha',
    patterns: [
      /\b(heavy|severe|lot of|lots of|uncontrolled|wont stop|will not stop|not stopping) (bleeding|blood)\b/,
      /\bbleeding (heavily|a lot|wont stop|will not stop|not stopping)\b/,
      /\b(vomiting|coughing|throwing up) blood\b/,
      /\bblood in (vomit|vomiting)\b/,
      /\bkhoon (nahi|nahin) ruk/,
      /\b(bohat|bahut|zyada|ziada) khoon\b/,
      /\bkhoon ki (ulti|ultiyan)\b/,
    ],
  },
  {
    key: 'allergy',
    en: 'Severe allergic reaction (swelling of face, lips or throat)',
    ur: 'Shadeed allergy (chehra, honth ya gala soojh jana)',
    patterns: [/\banaphyla/, /\b(throat|tongue|lips|face) (is |are )?(swelling|swollen|closing)\b/, /\b(gala|zaban|honth) (sooj|suj)/],
  },
  {
    key: 'poisoning',
    en: 'Poisoning or overdose',
    ur: 'Zeher ya dawai ki zyada miqdar',
    patterns: [/\bpoison/, /\boverdose\b/, /\bswallowed (bleach|chemical|pills)\b/, /\bzeh(e)?r\b/],
  },
  {
    key: 'self_harm',
    en: 'Thoughts of suicide or self-harm',
    ur: 'Khudkushi ya khud ko nuqsan pohanchane ke khayalat',
    patterns: [/\bsuicid/, /\bkill (myself|my self)\b/, /\bend my life\b/, /\bself harm\b/, /\bhurt myself\b/, /\bkhudkushi\b/, /\bkhud ko (maar|nuqsan)/],
  },
  {
    key: 'head_injury',
    en: 'Head injury with vomiting, confusion or drowsiness',
    ur: 'Sar ki chot ke sath ulti, uljhan ya ghanoodgi',
    patterns: [
      /\bhead (injury|trauma)\b.*\b(vomit|confus|drows|sleepy|unconscious|bleed)/,
      /\b(hit|banged) (my|his|her) head\b.*\b(vomit|confus|drows|sleepy|unconscious|bleed)/,
      /\bsar (par|pe) chot\b.*\b(ulti|behosh|khoon)/,
    ],
  },
  {
    key: 'burn',
    en: 'Severe burn',
    ur: 'Shadeed jalna',
    patterns: [/\b(severe|bad|large|deep) burns?\b/, /\b(bohat|bahut|buri tarah) jal (gaya|gayi|gya|gyi)\b/],
  },
  {
    key: 'infant_fever',
    en: 'Fever in a baby under 3 months, or fever with a stiff neck',
    ur: '3 mahine se chhote bachay ko bukhar, ya bukhar ke sath gardan akarna',
    patterns: [
      /\b(newborn|new born)\b.*\bfever\b/,
      /\bfever\b.*\b(newborn|new born)\b/,
      /\b([1-9]|[1-9][0-9]) (day|days|week|weeks) old\b.*\bfever\b/,
      /\bfever\b.*\bstiff neck\b/,
      /\bstiff neck\b.*\bfever\b/,
      /\bgardan (akar|akarr)/,
    ],
  },
  {
    key: 'pregnancy',
    en: 'Bleeding or severe pain during pregnancy',
    ur: 'Hamal ke doran khoon ya shadeed dard',
    patterns: [/\bpregnan\w*\b.*\b(bleed|bleeding|severe pain)/, /\b(bleed|bleeding)\b.*\bpregnan/, /\bhamal\b.*\b(khoon|dard)/],
  },
];

/**
 * Department rules. Each keyword list is matched on normalised text; the department with the
 * most matched keywords wins, ties go to the order below (most specific first).
 */
const DEPARTMENTS = [
  {
    specialty: 'Cardiology',
    keywords: [
      'chest pain', 'palpitation', 'palpitations', 'heart racing', 'racing heart', 'irregular heartbeat',
      'heart beat', 'heartbeat', 'heart', 'blood pressure', 'high bp', 'hypertension', 'bp high',
      'breathless on walking', 'swollen ankles', 'ankle swelling',
      'seenay mein dard', 'seene mein dard', 'seene me dard', 'dil', 'dharkan', 'bp',
    ],
    en: 'heart, chest pain, palpitations and blood pressure',
    ur: 'dil, seenay ka dard, dharkan aur blood pressure',
  },
  {
    specialty: 'Dermatology',
    keywords: [
      'rash', 'itch', 'itching', 'itchy', 'acne', 'pimple', 'pimples', 'eczema', 'psoriasis', 'skin',
      'hair loss', 'hair fall', 'dandruff', 'fungal', 'ringworm', 'hives', 'mole', 'warts',
      'kharish', 'khujli', 'daane', 'danay', 'keel', 'jild', 'baal gir', 'daad', 'phunsi',
    ],
    en: 'skin, hair and nails',
    ur: 'jild, baal aur nakhun',
  },
  {
    specialty: 'ENT',
    keywords: [
      'ear', 'earache', 'ear pain', 'hearing', 'tinnitus', 'ringing in ear', 'sore throat', 'throat pain',
      'tonsil', 'tonsils', 'sinus', 'sinusitis', 'nose', 'blocked nose', 'nosebleed', 'snoring', 'hoarse',
      'voice', 'vertigo',
      'kaan', 'gala', 'gale', 'gala kharab', 'naak', 'naak band', 'nakseer', 'awaz', 'aawaz',
    ],
    en: 'ear, nose and throat',
    ur: 'kaan, naak aur gala',
  },
  {
    specialty: 'Orthopedics',
    keywords: [
      'back pain', 'backache', 'joint pain', 'joints', 'knee', 'knees', 'shoulder', 'neck pain', 'hip',
      'ankle', 'wrist', 'fracture', 'broken bone', 'sprain', 'twisted', 'arthritis', 'sports injury',
      'bone', 'bones', 'muscle pain', 'slipped disc', 'sciatica',
      'kamar dard', 'kamar', 'jor', 'jorr', 'jorron', 'ghutna', 'ghutne', 'kandha', 'kandhe', 'gardan',
      'haddi', 'moch', 'patthon',
    ],
    en: 'bones, joints, back and sports injuries',
    ur: 'haddiyan, jor, kamar aur khel ki chot',
  },
  {
    specialty: 'General Medicine',
    keywords: [
      'fever', 'cough', 'coughing', 'cold', 'heartburn', 'acidity', 'flu', 'headache', 'stomach', 'stomach pain', 'abdominal', 'diarrhea',
      'diarrhoea', 'vomiting', 'nausea', 'fatigue', 'tired', 'weakness', 'diabetes', 'sugar', 'body ache',
      'infection', 'typhoid', 'dengue', 'malaria', 'urine', 'burning urine', 'weight loss', 'checkup',
      'check up', 'general', 'dizzy', 'dizziness',
      'bukhar', 'bukhaar', 'khansi', 'khaansi', 'nazla', 'zukam', 'sar dard', 'sir dard', 'pait', 'pet dard',
      'tezabiyat', 'dast', 'ulti', 'ultiyan', 'kamzori', 'thakawat', 'thakan', 'chakkar', 'peshab',
    ],
    en: 'fever, cough, stomach complaints, diabetes and general check-ups',
    ur: 'bukhar, khansi, pait ki takleef, sugar aur aam check-up',
  },
];

/** Words that mean the patient is a child: Pediatrics is suggested first. */
const CHILD_WORDS = [
  'child', 'children', 'kid', 'kids', 'baby', 'babies', 'infant', 'toddler', 'newborn', 'my son', 'my daughter',
  'year old boy', 'year old girl', 'month old', 'bacha', 'bachay', 'bachey', 'bachi', 'bachchi', 'bacche', 'bachon',
  'beta', 'beti', 'munna', 'munni',
];

const PEDIATRICS = {
  specialty: 'Pediatrics',
  en: 'children under 14 (any complaint)',
  ur: '14 saal se kam umar ke bachon ki har takleef',
};

/** Lower case, drop apostrophes, punctuation -> spaces, single spaces, padded for \b checks. */
function normalise(text) {
  return ` ${String(text || '')
    .toLowerCase()
    .replace(/[’'`]/g, '')
    .replace(/[^a-z0-9؀-ۿ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()} `;
}

function hasPhrase(norm, phrase) {
  return norm.includes(` ${phrase} `) || (phrase.length >= 6 && norm.includes(` ${phrase}`));
}

/** Red flags found in a message (empty array = none). */
function detectRedFlags(text) {
  const norm = normalise(text);
  return RED_FLAGS.filter((f) => f.patterns.some((p) => p.test(norm))).map(({ key, en, ur }) => ({ key, en, ur }));
}

/** Child-age age like "5 year old" / "5 saal ka" under 14. */
function mentionsChild(norm) {
  if (CHILD_WORDS.some((w) => hasPhrase(norm, w))) {
    // "my son is 30" etc. still counts unless an adult age is given right after.
    const adult = /\b(1[4-9]|[2-9][0-9]) (year|years|yr|yrs|saal)\b/.test(norm);
    return !adult;
  }
  const age = /\b([0-9]{1,2}) (year|years|yr|yrs|saal|sal) (old|ka|ki|ke)\b/.exec(norm);
  return Boolean(age && Number(age[1]) < 14);
}

/**
 * Route a free-text complaint. Returns
 *   { emergency, redFlags[], suggestions: [{ specialty, matched[], reason: {en, ur} }], isChild, disclaimer }
 * `availableSpecialties` (optional) limits suggestions to departments that exist.
 */
function routeSymptoms(text, availableSpecialties = null) {
  const norm = normalise(text);
  const redFlags = detectRedFlags(text);
  const isChild = mentionsChild(norm);
  const scored = DEPARTMENTS.map((d, order) => {
    const matched = d.keywords.filter((k) => hasPhrase(norm, k));
    // Multi-word matches are more specific than single words.
    const score = matched.reduce((s, k) => s + (k.includes(' ') ? 2 : 1), 0);
    return { d, order, matched, score };
  })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score || a.order - b.order);

  let suggestions = scored.map(({ d, matched }) => ({
    specialty: d.specialty,
    matched,
    reason: { en: `Sees ${d.en}`, ur: `${d.ur} dekhta hai` },
  }));
  if (isChild) {
    suggestions = [
      { specialty: PEDIATRICS.specialty, matched: ['child'], reason: { en: `Sees ${PEDIATRICS.en}`, ur: `${PEDIATRICS.ur} dekhta hai` } },
      ...suggestions,
    ];
  }
  if (availableSpecialties) {
    const allowed = new Set(availableSpecialties.map((s) => s.toLowerCase()));
    suggestions = suggestions.filter((s) => allowed.has(s.specialty.toLowerCase()));
  }
  // Nothing recognised: General Medicine is the front door of the OPD.
  if (!suggestions.length && !redFlags.length && norm.trim()) {
    const gm = DEPARTMENTS.find((d) => d.specialty === 'General Medicine');
    suggestions = [{ specialty: gm.specialty, matched: [], reason: { en: 'First stop when the complaint is unclear', ur: 'Jab takleef wazeh na ho to pehla qadam' } }];
  }
  return { emergency: redFlags.length > 0, redFlags, suggestions: suggestions.slice(0, 3), isChild, disclaimer: DISCLAIMER };
}

/** Does a message read like a symptom description (used by offline mode to pick an intent)? */
function looksLikeSymptoms(text) {
  const norm = normalise(text);
  if (detectRedFlags(text).length) return true;
  if (/\b(pain|ache|hurts|hurting|dard|takleef|problem|suffering|symptom|symptoms|feel|feeling)\b/.test(norm)) return true;
  return DEPARTMENTS.some((d) => d.keywords.some((k) => k.length > 3 && hasPhrase(norm, k)));
}

module.exports = {
  DISCLAIMER,
  EMERGENCY_CONTACTS,
  RED_FLAGS,
  DEPARTMENTS,
  normalise,
  detectRedFlags,
  routeSymptoms,
  looksLikeSymptoms,
};
