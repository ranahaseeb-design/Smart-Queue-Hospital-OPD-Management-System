'use strict';
/**
 * Conversation layer of the Smart OPD Care Navigator used when the Claude engine is not available:
 * small talk ("how are you", greetings, thanks, who are you …), a FAQ about how Smart OPD works,
 * and helpers that pull a specialty / branch / day out of free text. English and Roman Urdu.
 *
 * Answers only state what this system really does (taken from the code and the FYP design);
 * things the system does not know (fees, parking, phone numbers) are sent to the front desk.
 */

/** Lower case, apostrophes dropped, punctuation -> spaces, padded with spaces. */
function norm(text) {
  return ` ${String(text || '')
    .toLowerCase()
    .replace(/[’'`]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()} `;
}

// ---- small talk ------------------------------------------------------------------------------------
const SMALL_TALK = [
  {
    key: 'how_are_you',
    patterns: [
      /\bhow (are|r) (you|u|ya)\b/, /\bhow (is|s) it going\b/, /\bhows it going\b/, /\bhow (are|r) things\b/, /\bhow have you been\b/,
      /\bhow do you do\b/, /\bwhats up\b/, /\bwassup\b/, /\bsup\b/,
      /\b(aap|ap|tum) (kaise|kese|kaisay|kesay|kesy|kaisi|kesi) (ho|hain|hen|hai)\b/, /\b(kaise|kese|kesy|kaisay) ho\b/,
      /\bkya haal (hai|hain|he)\b/, /\bhaal chaal\b/, /\bkia haal\b/, /\bsab theek\b/, /\bkhairiyat\b/,
    ],
    en: "I'm doing well, thank you for asking! I'm connected to the live queues of all three branches and ready to help. How are you feeling today? If you're unwell, tell me your symptoms and I'll suggest the right department.",
    ur: 'Main bilkul theek hoon, poochne ka shukriya! Main teeno branches ki live queues se connected hoon aur madad ke liye hazir hoon. Aap ki tabiyat kaisi hai? Agar tabiyat kharab hai to apni alamaat batayein, main sahi department bata doon ga.',
  },
  {
    key: 'feeling_good',
    patterns: [/^ (i am|im|i m) (fine|good|great|ok|okay|well)\b/, /^ (fine|good|great) (thanks|thank you)\b/, /^ (main|mai) (theek|thik|bilkul theek) (hoon|hun|hu)\b/, /^ (alhamdulillah|alhamdolillah)\b/],
    en: 'Glad to hear that! How can I help you today — your token, the shortest wait, a department, a booking or OPD timings?',
    ur: 'Yeh sun kar khushi hui! Aaj main kis cheez mein madad karoon — token, kam intezar, department, booking ya OPD auqaat?',
  },
  {
    key: 'greeting',
    patterns: [
      /^ (hi|hii+|hello+|hey+|hiya|yo|greetings)\b/, /\bgood (morning|afternoon|evening|day)\b/,
      /\b(assalam|asalam|salam|salaam|aoa|slam|assalamualaikum|asalamualaikum|assalamu alaikum|assalam o alaikum|assalam alaikum)\b/,
      /^ (adaab|aadab)\b/,
    ],
    en: 'Hello! 👋 I\'m your Smart OPD Care Navigator. I can check your token, find the branch with the shortest wait, suggest a department for your symptoms, book a token, and tell you OPD timings. What would you like to do?',
    ur: 'Wa Alaikum Assalam! 👋 Main aap ka Smart OPD Care Navigator hoon. Main aap ka token check kar sakta hoon, kam intezar wali branch dhoond sakta hoon, alamaat ke mutabiq department bata sakta hoon, token book kar sakta hoon aur OPD auqaat bata sakta hoon. Kya karna chahein ge?',
  },
  {
    key: 'thanks',
    patterns: [/\b(thanks|thank you|thank u|thx|ty|thankyou|much appreciated)\b/, /\b(shukriya|shukria|shukriyah|meherbani|mehrbani|jazakallah|jazak allah)\b/],
    en: "You're welcome! 😊 Is there anything else I can help you with?",
    ur: 'Koi baat nahi! 😊 Kya main kisi aur cheez mein madad kar sakta hoon?',
  },
  {
    key: 'bye',
    patterns: [/\b(bye|goodbye|good bye|see you|see ya|take care|good night)\b/, /\b(allah hafiz|khuda hafiz|khudahafiz|allahhafiz)\b/],
    en: 'Take care! Wishing you good health. I am here whenever you need help with your OPD visit. 👋',
    ur: 'Apna khayal rakhein! Allah aap ko sehat de. OPD visit mein jab bhi madad chahiye, main yahan hoon. 👋',
  },
  {
    key: 'who',
    patterns: [
      /\bwho (are|r) (you|u)\b/, /\bwhat (are|r) (you|u)\b/, /\b(your|ur) name\b/, /\bwhat should i call you\b/, /\bintroduce yourself\b/,
      /\b(are|r) (you|u) (a )?(bot|robot|human|real|ai|person|machine)\b/,
      /\b(aap|ap|tum) (kaun|kon) (ho|hain|hen)\b/, /\b(aap ka|apka|tumhara|aapka) naam\b/,
    ],
    en: "I'm the Smart OPD Care Navigator, the hospital's AI assistant. I'm not a person or a doctor: I'm software connected to the live token queues, the AI wait-time engine (a Random Forest model) and the doctor schedules of our Model Town, Gulberg and Johar Town branches.",
    ur: 'Main Smart OPD Care Navigator hoon, hospital ka AI assistant. Main insaan ya doctor nahi: main software hoon jo Model Town, Gulberg aur Johar Town branches ki live token queues, AI wait-time engine (Random Forest model) aur doctors ke schedule se connected hai.',
  },
  {
    key: 'capabilities',
    patterns: [
      /\bwhat can (you|u) do\b/, /\bhow can (you|u) help\b/, /\bwhat do (you|u) do\b/, /\b(your|ur) (features|capabilities)\b/,
      /^ (help|help me|menu|options|start)\s*$/, /\b(aap|ap|tum) kya kar (sakte|sakty|sakti) (ho|hain|hen)\b/, /^ (madad|help chahiye)\s*$/,
    ],
    en: 'Here is what I can do, all from live hospital data:\n- **Token status**: your position, people ahead and AI-predicted wait\n- **Shortest wait**: rank the branches for a specialty (AI prediction + distance + crowding)\n- **Choose a department**: tell me your symptoms (English or Roman Urdu)\n- **Book a token** by chat, or show / cancel your tokens and appointments\n- **Doctors, branches and OPD timings**, plus the documents to bring\nJust type your question or tap a quick action below.',
    ur: 'Main yeh sab live hospital data se kar sakta hoon:\n- **Token status**: aap ka number, aap se pehle log aur AI intezar\n- **Kam intezar**: kisi specialty ke liye branches ki ranking (AI + fasla + rush)\n- **Department chunna**: apni alamaat batayein (English ya Roman Urdu)\n- **Chat se token book** karein, ya apne tokens / appointments dekhein aur cancel karein\n- **Doctors, branches aur OPD auqaat**, aur sath laane wale kaghazat\nApna sawal likhein ya neeche quick action dabayein.',
  },
  {
    key: 'acknowledge',
    patterns: [/^ (ok|okay|okk+|k|kk|alright|cool|nice|great|good|perfect|awesome|got it|i see|sure|fine|hmm+|oh)\s*$/, /^ (acha|accha|achha|theek hai|thik hai|theek|thik|sahi|zabardast|bohat acha)\s*$/],
    en: 'Great! Let me know if you need anything else — your token, a department, the shortest wait or timings.',
    ur: 'Zabardast! Kuch aur chahiye to batayein — token, department, kam intezar ya auqaat.',
  },
  {
    key: 'compliment',
    patterns: [/\b(you are|youre|u r|ur) (great|awesome|amazing|helpful|smart|good|the best)\b/, /\bgood (bot|job)\b/, /\bwell done\b/, /\b(bohat|bahut) (acha|achay|ache) (ho|hai)\b/],
    en: "Thank you, that's kind of you! I'm glad I could help. 😊",
    ur: 'Shukriya, aap ki meherbani! Khushi hui ke main kaam aa saka. 😊',
  },
  {
    key: 'sorry',
    patterns: [/^ (sorry|my bad|oops)\b/, /^ (maaf|maafi|maaf kijiye|maaf karna)\b/],
    en: 'No problem at all! How can I help?',
    ur: 'Koi baat nahi! Main kaise madad karoon?',
  },
  {
    key: 'unwell',
    patterns: [/\b(i am|im|i m|i feel|feeling) (not well|unwell|sick|ill|bad|terrible|awful)\b/, /\bnot feeling (well|good)\b/, /\btabiyat (kharab|theek nahi|thik nahi|nasaz)\b/, /\b(main|mai) (beemar|bimar) (hoon|hun|hu)\b/],
    en: "I'm sorry you're not feeling well. Tell me what you are experiencing (for example \"fever and cough\" or \"pain in my knee\") and I'll suggest the right department and the branch with the shortest wait.",
    ur: 'Afsos hua ke aap ki tabiyat theek nahi. Batayein kya takleef hai (maslan "bukhar aur khansi" ya "ghutne mein dard") to main sahi department aur kam intezar wali branch bata doon ga.',
  },
];

// ---- FAQ about how Smart OPD works ----------------------------------------------------------------
const FAQ = [
  {
    key: 'what_is',
    patterns: [/\bwhat is smart opd\b/, /\babout (smart opd|this (app|system|website))\b/, /\bhow does (smart opd|this (app|system|website)|it) work\b/, /\bsmart opd kya hai\b/, /\byeh (system|app) kya hai\b/],
    en: 'Smart OPD is the hospital\'s digital queue system. You take an OPD token online (or at the kiosk), watch your place in the queue live, and get an AI-predicted waiting time that updates whenever the queue moves. It also recommends the branch with the shortest wait, sends notifications when your turn is near, and shows a live board in the waiting room. You come in when it is nearly your turn instead of waiting in the hallway.',
    ur: 'Smart OPD hospital ka digital queue system hai. Aap online (ya kiosk se) OPD token lete hain, apni bari live dekhte hain, aur AI aap ka intezar ka waqt batata hai jo queue chalne par update hota hai. Yeh kam intezar wali branch bhi batata hai, bari qareeb aane par notification bhejta hai, aur waiting room mein live screen dikhata hai. Aap hallway mein intezar ke bajaye bari qareeb aane par aate hain.',
  },
  {
    key: 'prediction',
    patterns: [
      /\bhow (is|are|do you|does it) (the )?(wait|waiting|estimate|prediction)/, /\bhow (is|are) (wait|waiting) (time|times) (calculated|predicted|estimated)\b/,
      /\b(is|are) (the )?(prediction|estimate|wait time|waiting time)s? (accurate|correct|right)\b/, /\bhow accurate\b/, /\brandom forest\b/, /\bai (model|prediction|engine)\b/,
      /\bintezar ka (waqt|time) kaise\b/,
    ],
    en: 'Your waiting time comes from a **Random Forest** machine-learning model trained on past OPD visits. For your token it looks at the number of patients ahead of you, the doctor\'s recent consultation pace, priority patients in the queue, the time of day and the session hours. It is recalculated every time the queue changes. If the AI service is unavailable (or a doctor is new), the system uses the formula baseline: patients ahead × the doctor\'s average consultation time. It is an estimate, so please arrive a little early.',
    ur: 'Aap ka intezar ka waqt **Random Forest** machine-learning model se aata hai jo purane OPD visits par train hua hai. Yeh dekhta hai aap se pehle kitne mareez hain, doctor ki haal ki raftaar, queue mein priority mareez, din ka waqt aur session ke auqaat. Queue badalne par yeh dobara hisaab hota hai. Agar AI service dastyab na ho (ya doctor naya ho) to formula istemal hota hai: aap se pehle mareez × doctor ka average waqt. Yeh andaaza hai, is liye thora pehle pohanchein.',
  },
  {
    key: 'cancel',
    patterns: [/\bcancel\b/, /\b(token|appointment) (cancel|khatam|radd)\b/, /\bcancel (karna|karni|kar do|kardo)\b/],
    en: 'You can cancel a token that is still **waiting**: open your token pass and press *Cancel token* — or use the button below. Appointments can be cancelled or rescheduled on the **Appointments** page.',
    ur: 'Jo token abhi **waiting** mein hai use cancel kar sakte hain: token pass khol kar *Cancel token* dabayein — ya neeche button istemal karein. Appointments ko **Appointments** page par cancel ya reschedule kar sakte hain.',
    tool: 'cancel',
  },
  {
    key: 'switch',
    patterns: [/\b(switch|move|change|transfer) (my )?(token|branch|doctor|queue)\b/, /\b(token|branch) (badal|badalna|change karna)\b/],
    en: 'Yes. If your queue is busy, your token pass shows **Compare & switch** with faster doctors or branches (AI prediction + distance). Switching issues the new token first and only then cancels the old one, so you never lose your place by accident. The system never moves your token without your consent.',
    ur: 'Ji haan. Agar queue lambi ho to token pass par **Compare & switch** mein tez doctors ya branches nazar aati hain (AI + fasla). Switch karne par pehle naya token banta hai, phir purana cancel hota hai, is liye aap ki jagah ghalti se nahi jati. System aap ki ijazat ke baghair token nahi badalta.',
  },
  {
    key: 'appointments',
    patterns: [/\bappointment/, /\bslot\b/, /\b(book|schedule) (for|on) (tomorrow|later|another day)\b/, /\bwaqt (lena|book)\b/],
    en: 'On the **Appointments** page you can book a time slot with a doctor for a later time or day, reschedule or cancel it. When you arrive, *Check in* turns the appointment into a token in that doctor\'s queue. You get a reminder about an hour before the slot.',
    ur: '**Appointments** page par aap kisi doctor ke sath baad ke waqt ya din ka slot book, reschedule ya cancel kar sakte hain. Pohanch kar *Check in* dabane se appointment doctor ki queue mein token ban jata hai. Slot se taqreeban aik ghanta pehle reminder milta hai.',
    tool: 'appointments',
  },
  {
    key: 'missed',
    patterns: [/\bmiss(ed)? (my )?(turn|call|token)\b/, /\b(skipped|was skipped)\b/, /\bbari (nikal|guzar|miss)\b/, /\bwas not there when\b/],
    en: 'If you were not there when your number was called, staff may mark the token **skipped** and you get a notification. Go to the counter or room and ask to be recalled — staff can recall a skipped token to put you back in the queue.',
    ur: 'Agar number bulaya gaya aur aap mojood na thay to staff token ko **skipped** kar sakta hai aur aap ko notification milti hai. Counter ya room par ja kar recall ki darkhwast karein — staff skipped token ko dobara queue mein daal sakta hai.',
  },
  {
    key: 'priority',
    patterns: [/\bpriority\b/, /\b(senior|elderly|old age|disabled|differently abled|wheelchair)\b/, /\b(buzurg|maazoor|mazoor)\b/],
    en: 'Senior citizens (60 and above) and differently-abled patients get **priority** in the queue. Age is taken from your date of birth on your profile; a differently-abled status can be set on your profile and is confirmed by staff at the counter. Emergencies should go to the Emergency department, not the OPD.',
    ur: 'Buzurg (60 saal aur ziada) aur maazoor mareezon ko queue mein **priority** milti hai. Umar profile ki date of birth se li jati hai; maazoori ka status profile mein set kar sakte hain jise counter par staff confirm karta hai. Emergency ke liye Emergency department jayein, OPD nahi.',
  },
  {
    key: 'notifications',
    patterns: [/\bnotif/, /\balert/, /\bremind/, /\b(sms|email|e mail)\b/, /\bbata (dena|dein) jab\b/],
    en: 'You get notifications in the portal (and by e-mail when the hospital has e-mail set up) when your token is issued, when your turn is approaching, when you are called, and for appointment reminders. The bell in the portal header shows unread ones.',
    ur: 'Portal mein (aur jab hospital ne e-mail set ki ho to e-mail par) notification milti hai: token banne par, bari qareeb aane par, bulaye jane par, aur appointment reminder. Portal header ki ghanti unread notifications dikhati hai.',
  },
  {
    key: 'lab_pharmacy',
    patterns: [/\b(lab|laboratory|lab test|lab tests|blood test|x ray|xray|pharmacy|medicine counter|dawai counter)\b/],
    en: 'After your consultation the doctor can send you to the **lab** or **pharmacy**; the system then issues a linked token for that counter, shown on your token pass with its own live queue. You don\'t need to take a new token yourself.',
    ur: 'Consultation ke baad doctor aap ko **lab** ya **pharmacy** bhej sakta hai; system us counter ka linked token bana deta hai jo aap ke token pass par apni live queue ke sath nazar aata hai. Khud naya token lene ki zaroorat nahi.',
  },
  {
    key: 'account',
    patterns: [/\b(sign up|signup|register|registration|create (an )?account|new account|log in|login|sign in|password)\b/, /\baccount (banana|banayein)\b/],
    en: 'On the sign-in page choose **Patient**: sign in with your phone or e-mail and password, or tap *New patient? Create an account*. At the hospital you can also use the 1-click walk-in check-in without a password.',
    ur: 'Sign-in page par **Patient** chunein: phone ya e-mail aur password se sign in karein, ya *New patient? Create an account* dabayein. Hospital mein password ke baghair 1-click walk-in check-in bhi hai.',
  },
  {
    key: 'privacy',
    patterns: [/\b(privacy|private|my data|location (stored|saved)|safe to share)\b/],
    en: 'Your location is used only to measure the distance to each branch for that request; it is never stored or logged. Your token and visit details are visible only to you and the hospital staff who serve you.',
    ur: 'Aap ki location sirf us waqt branches ka fasla napne ke liye istemal hoti hai; na save hoti hai na log. Aap ke token aur visit ki tafseel sirf aap aur aap ko serve karne wale staff dekh sakte hain.',
  },
  {
    key: 'unknown_info',
    patterns: [
      /\b(fee|fees|price|cost|charges|charge|pay|payment|bill|rupees|kitne paise|kharcha)\b/, /\b(parking|car park)\b/,
      /\b(phone number|contact number|helpline|call center|whatsapp)\b/, /\bvisiting hours\b/, /\b(canteen|cafeteria|atm|mosque|masjid)\b/,
    ],
    en: "I don't have that information in the Smart OPD system (it only holds queues, doctors, schedules and visits). Please ask the reception / front desk at the branch. Anything about tokens, waits, doctors or timings I can answer right away.",
    ur: 'Yeh maloomat Smart OPD system mein nahi hain (is mein sirf queues, doctors, schedules aur visits hain). Branch ki reception / front desk se poochein. Token, intezar, doctors ya auqaat ke bare mein main foran bata sakta hoon.',
  },
];

function firstMatch(list, text) {
  const n = norm(text);
  return list.find((e) => e.patterns.some((p) => p.test(n))) || null;
}

const matchSmallTalk = (text) => firstMatch(SMALL_TALK, text);
const matchFaq = (text) => firstMatch(FAQ, text);

/** A message that is only a greeting (so "hi, my token?" is still a token question). */
function isPureGreeting(text) {
  const n = norm(text).trim();
  return n.split(' ').length <= 4 && Boolean(matchSmallTalk(text) && matchSmallTalk(text).key === 'greeting');
}

// ---- entity extraction -----------------------------------------------------------------------------
const SPECIALTY_WORDS = [
  ['Cardiology', ['cardiology', 'cardiologist', 'cardiac', 'heart doctor', 'heart specialist', 'dil ka doctor', 'dil ke doctor']],
  ['Dermatology', ['dermatology', 'dermatologist', 'skin doctor', 'skin specialist', 'jild', 'skin']],
  ['Pediatrics', ['pediatrics', 'paediatrics', 'pediatrician', 'paediatrician', 'child specialist', 'children doctor', 'kids doctor', 'child doctor', 'bachon ka doctor', 'bachon ke doctor', 'peds']],
  ['ENT', ['ent', 'ear nose', 'ear doctor', 'throat doctor', 'kaan ka doctor', 'naak kaan gala']],
  ['Orthopedics', ['orthopedics', 'orthopaedics', 'orthopedic', 'orthopaedic', 'ortho', 'bone doctor', 'bone specialist', 'haddi ka doctor', 'haddiyon']],
  ['General Medicine', ['general medicine', 'general physician', 'physician', 'gp', 'general doctor', 'family doctor', 'medicine', 'general']],
];

function extractSpecialty(text, available = null) {
  const n = norm(text);
  for (const [specialty, words] of SPECIALTY_WORDS) {
    if (words.some((w) => n.includes(` ${w} `) || (w.length > 5 && n.includes(` ${w}`)))) {
      if (!available || available.some((a) => a.toLowerCase() === specialty.toLowerCase())) return specialty;
    }
  }
  return null;
}

const BRANCH_WORDS = [['Model Town', ['model town', 'modeltown']], ['Gulberg', ['gulberg']], ['Johar Town', ['johar town', 'johar', 'johartown']]];
function extractBranch(text) {
  const n = norm(text);
  const hit = BRANCH_WORDS.find(([, words]) => words.some((w) => n.includes(` ${w}`)));
  return hit ? hit[0] : null;
}

/** Lahore areas the drawer offers for distance (same centres as the portal's area picker). */
const AREAS = [
  { name: 'Model Town', lat: 31.4834, lng: 74.3256, words: ['model town', 'modeltown'] },
  { name: 'Johar Town', lat: 31.4697, lng: 74.2728, words: ['johar town', 'johar', 'johartown'] },
  { name: 'Gulberg', lat: 31.516, lng: 74.3429, words: ['gulberg'] },
  { name: 'DHA Phase 5', lat: 31.4627, lng: 74.4067, words: ['dha', 'defence', 'defense'] },
  { name: 'Allama Iqbal Town', lat: 31.5089, lng: 74.2816, words: ['iqbal town', 'allama iqbal town'] },
];
/** An area that is not one of the branches (e.g. DHA): used as the starting point for distance. */
function extractArea(text) {
  const n = norm(text);
  const hit = AREAS.find((a) => a.words.some((w) => n.includes(` ${w} `) || n.includes(` ${w}`)));
  return hit && !BRANCH_WORDS.some(([b]) => b === hit.name) ? { name: hit.name, lat: hit.lat, lng: hit.lng } : null;
}

/** "How long is the wait in Model Town?", "kitna wait hai", "where should I go now?" (not "my wait"). */
function asksForWait(text) {
  const n = norm(text);
  if (/\b(my|meri|mera|meray|mere)\b/.test(n)) return false;
  return /\b(how long|kitna wait|kitna intezar|kitni der|wait (time|is)|the wait|waiting time|crowd|crowded|rush|rash hai|bheer|bheed|where should i go|kahan jaun|kahan jaon|kidhar jaun|least busy|busy)\b/.test(n);
}

function extractDay(text) {
  const n = norm(text);
  if (/\b(tomorrow|kal)\b/.test(n)) return 'tomorrow';
  const day = /\b(monday|tuesday|wednesday|thursday|friday|saturday|sunday|peer|pir|mangal|budh|jumerat|jumairat|jumma|juma|hafta|itwar|itwaar)\b/.exec(n);
  return day ? day[1] : null;
}

/** "Which doctors …", "is there a dermatologist", "doctors in Gulberg" … */
function asksForDoctors(text) {
  const n = norm(text);
  return /\b(doctors|doctor list|list of doctors|which doctor|who is the doctor|dr|specialist|specialists|cardiologist|dermatologist|pediatrician|paediatrician|physician|kaun sa doctor|konsa doctor|kon sa doctor)\b/.test(n);
}

function asksForBranches(text) {
  const n = norm(text);
  return /\b(branches|branch list|which branches|where (is|are) (the )?(hospital|branch|branches)|address|location of|kahan hai|kahan hain|kitni branches|how many branches)\b/.test(n);
}

function asksForDepartments(text) {
  const n = norm(text);
  return /\b(departments|which departments|what departments|specialties|specialities|kaun se department|konsay department)\b/.test(n);
}

function asksForTime(text) {
  const n = norm(text);
  return /\b(what time is it|current time|time now|what is the time|whats the time|todays date|what day is (it|today)|aaj kya (date|tareekh|din)|abhi kya time|kitne baje)\b/.test(n);
}

module.exports = {
  SMALL_TALK,
  FAQ,
  norm,
  matchSmallTalk,
  matchFaq,
  isPureGreeting,
  extractSpecialty,
  extractBranch,
  extractDay,
  asksForDoctors,
  asksForBranches,
  asksForDepartments,
  asksForTime,
  asksForWait,
  extractArea,
  AREAS,
};
