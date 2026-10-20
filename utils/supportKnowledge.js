// utils/supportKnowledge.js
// The rules EBUTECH Support answers by, with no database and no network:
//
//   searchArticles   which help answers fit what somebody typed
//   needsPerson      whether a message must go to a team member, whatever
//                    the assistant thinks (money, refunds, safety, asking
//                    for a person)
//   hours            whether the team is in, and what to promise if not
//
// PURE: no imports. scripts/check-support.js executes all of it, the app and
// the website search the same way, and the assistant cannot talk its way
// past `needsPerson` because it runs before the assistant is asked anything.

'use strict';

/* ── Search ──────────────────────────────────────────────────────────── */

const STOP = new Set(('a an and are as at be but by can could did do does for from get got has have '
  + 'how i if in is it its me my no not of on or our so than that the their them then there they '
  + 'this to up us was we what when where which who why will with would you your im ive dont cant '
  + 'please hi hello hey thanks thank pls abeg sir ma').split(' '));

/** Lowercase words, stop words out, a crude stem so "payments" finds "payment". */
function tokens(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/[^a-z0-9₦\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w && w.length > 1 && !STOP.has(w))
    .map((w) => w.replace(/(ing|ed|es|s)$/, (s) => (w.length - s.length >= 3 ? '' : s)));
}

/**
 * Rank articles for a query. Question words count three times, keywords
 * twice, answer words once; a whole-phrase hit in the question wins outright.
 * Returns [{ article, score }] best first, only those that clear `min`.
 */
function searchArticles(articles, query, { limit = 3, min = 2 } = {}) {
  const q = tokens(query);
  if (!q.length) return [];
  const phrase = String(query || '').toLowerCase().trim();
  const out = [];
  for (const a of articles || []) {
    const qs = new Set(tokens(a.question));
    const ks = new Set(tokens((a.keywords || []).join(' ')));
    const as = new Set(tokens(a.answer));
    let score = 0;
    for (const w of q) {
      if (qs.has(w)) score += 3;
      else if (ks.has(w)) score += 2;
      else if (as.has(w)) score += 1;
    }
    if (phrase.length > 6 && String(a.question || '').toLowerCase().includes(phrase)) score += 6;
    // A long question that shares one word with a short query is noise:
    // scale by how much of the query it covered.
    const covered = q.filter((w) => qs.has(w) || ks.has(w) || as.has(w)).length / q.length;
    score *= 0.5 + covered / 2;
    if (score >= min) out.push({ article: a, score });
  }
  return out.sort((x, y) => y.score - x.score).slice(0, limit);
}

/* ── What must go to a person ────────────────────────────────────────── */

/* Each rule: a reason the inbox shows, a priority, and the words. Checked in
   order; the first that matches decides. Kept deliberately broad: a person
   reading a question the assistant could have answered costs a minute; the
   assistant answering a money or safety problem wrongly costs a customer. */
const PERSON_RULES = [
  { reason: 'safety', priority: 'urgent',
    re: /\b(assault|attack(ed)?|harass\w*|threat\w*|unsafe|danger\w*|emergency|police|injur\w*|hurt|weapon|stole|stolen|steal\w*|theft|rob(bed|bery)?|fight|violen\w*|abuse\w*|touch(ed)? me)\b/i },
  { reason: 'fraud', priority: 'urgent',
    re: /\b(scam\w*|fraud\w*|fake (worker|professional|account)|impersonat\w*|asked me to (pay|send|transfer)|pay (him|her|them) directly|personal account)\b/i },
  { reason: 'refund', priority: 'high',
    re: /\b(refund\w*|money back|chargeback|reverse (the )?(payment|transfer)|reversal)\b/i },
  { reason: 'payment_problem', priority: 'high',
    re: /\b(paid|payed|payment|transfer(red)?|debited|deducted|charged|sent (the )?money)\b[^.?!]{0,60}\b(not|never|but|still|wrong|twice|double|failed|pending|missing|no(t)? (show|reflect|confirm)\w*)\b/i },
  { reason: 'payment_problem', priority: 'high',
    re: /\b(overcharg\w*|double (charge|debit)\w*|charged twice|debited twice|wrong amount|unauthori[sz]ed)\b/i },
  { reason: 'complaint', priority: 'high',
    re: /\b(complain\w*|complaint|dispute|lawyer|sue|court|terrible|disgust\w*|very (bad|poor)|rude|insult\w*|damag\w*|broke (my|the)|worse)\b/i },
  { reason: 'account_access', priority: 'high',
    re: /\b(hack(ed)?|someone (else )?(logged|signed) in|can'?t (log|sign) in|locked out|account (blocked|suspended|disabled))\b/i },
  { reason: 'asked_for_person', priority: 'normal',
    // "Ask a team member" is the chip's own words now (it said "Talk to a
    // person", which the owner found odd); both still mean the same thing.
    re: /\b(talk|speak|chat) (to|with) (a |an |someone|somebody|person|human|agent|staff|team|customer care|support|representative)|\b(ask|request|need|want) (for )?(a |an )?(team member|person|human|agent|staff member)\b|\b(real|actual) (person|human)\b|^\s*(agent|human|person|team member)\s*$/i },
];

/**
 * Does this message need a person? Returns { reason, priority } or null.
 * Runs on every customer message before the assistant sees it.
 */
function needsPerson(text) {
  const t = String(text || '');
  for (const r of PERSON_RULES) if (r.re.test(t)) return { reason: r.reason, priority: r.priority };
  return null;
}

/* ── Hours ───────────────────────────────────────────────────────────── */

/* Nigeria is UTC+1 all year, no daylight saving, so a fixed offset is exact. */
const LAGOS_OFFSET_MIN = 60;
const DAY = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

/**
 * Parse "08:00-20:00" and a days list ("1-6" = Monday to Saturday). Anything
 * unreadable falls back to 8am to 8pm, Monday to Saturday: the owner's choice.
 */
function parseHours(spec, daysSpec) {
  const m = /^\s*(\d{1,2}):?(\d{2})?\s*-\s*(\d{1,2}):?(\d{2})?\s*$/.exec(String(spec || ''));
  const open = m ? Number(m[1]) * 60 + Number(m[2] || 0) : 8 * 60;
  const close = m ? Number(m[3]) * 60 + Number(m[4] || 0) : 20 * 60;
  let days = [1, 2, 3, 4, 5, 6];
  const d = /^\s*([0-6])\s*-\s*([0-6])\s*$/.exec(String(daysSpec || ''));
  if (d) { days = []; for (let i = Number(d[1]); i <= Number(d[2]); i += 1) days.push(i); }
  return { open, close, days };
}

function clock(min) {
  const h = Math.floor(min / 60);
  const mm = min % 60;
  const ampm = h >= 12 ? 'pm' : 'am';
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return mm ? `${h12}:${String(mm).padStart(2, '0')}${ampm}` : `${h12}${ampm}`;
}

/**
 * Whether the team is in at `now`, and the short line the chat shows:
 * "We usually reply within an hour." or "We're away. We reply from 8am Monday."
 */
function hours(now = new Date(), spec, daysSpec) {
  // SUPPORT_HOURS / SUPPORT_DAYS on the server; the defaults everywhere else.
  const env = typeof process !== 'undefined' && process.env ? process.env : {};
  const h = parseHours(spec === undefined ? env.SUPPORT_HOURS : spec, daysSpec === undefined ? env.SUPPORT_DAYS : daysSpec);
  const local = new Date(now.getTime() + LAGOS_OFFSET_MIN * 60000);
  const day = local.getUTCDay();
  const min = local.getUTCHours() * 60 + local.getUTCMinutes();
  const open = h.days.includes(day) && min >= h.open && min < h.close;
  if (open) return { open: true, line: 'We usually reply within an hour.', window: `${clock(h.open)} to ${clock(h.close)}` };
  // The next opening: later today, or the next working day.
  let next = '';
  if (h.days.includes(day) && min < h.open) next = clock(h.open);
  else {
    for (let i = 1; i <= 7; i += 1) {
      const dd = (day + i) % 7;
      if (h.days.includes(dd)) { next = `${clock(h.open)} ${i === 1 ? 'tomorrow' : DAY[dd]}`; break; }
    }
  }
  return { open: false, line: `We're away now. We reply from ${next}.`, window: `${clock(h.open)} to ${clock(h.close)}` };
}

module.exports = { tokens, searchArticles, needsPerson, hours, parseHours, PERSON_RULES };
