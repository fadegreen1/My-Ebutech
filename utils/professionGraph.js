// utils/professionGraph.js
// Which professions are the same trade, and which are merely next door.
//
// THE RULE THIS FILE EXISTS TO KEEP NARROW
// ----------------------------------------
// A worker declares one `profession` and a list of others they hold, and the
// matcher tries the first then the second (R-3). What that cannot express is
// which combinations are REAL.
//
// A solar engineer is not also an AC technician. Those are different trades,
// and offering one for the other is how a client ends up with somebody who
// cannot do the job they booked — on a platform whose entire promise is that
// its workers are verified. So the answer outside this file is always "only
// what the worker actually declared".
//
// Inside ONE category it is different, and only because it is true there: a
// Full Stack Developer genuinely is a Frontend Developer and a Backend
// Developer, and most Frontend Developers can do UI/UX. That is a fact about
// software as a trade, not a fact about a person — which is why it is written
// here rather than left to each worker to tick three boxes and to each admin to
// notice when they didn't.
//
// TWO GATES, BOTH REQUIRED. A category must carry
// `allowsMultipleProfessions` AND have an entry below. The flag alone does
// nothing (an admin setting it on Plumbing gets no inferences, because there
// are none to make); an entry alone does nothing either (so clearing the flag
// on Web Development really does switch this off, rather than leaving a table
// quietly in charge).
//
// TWO RELATIONSHIPS, AND THEY ARE NOT THE SAME THING
// --------------------------------------------------
//   IMPLIES      holding A means you can do B. A Frontend search FINDS a Full
//                Stack Developer, and that person is a straight match — they go
//                on the ring like anybody else.
//
//   NEAR         B is the closest thing to A when nobody holds A. NOT a match.
//                It is the fallback M-3 uses, and the whole reason it is a
//                separate relationship is that a near neighbour is OFFERED
//                privately first and only becomes a candidate if they accept.
//                Collapsing the two would put a face on the client's ring that
//                nobody had agreed to, which is the one thing M-3 forbids.

'use strict';

const norm = (s) => String(s || '').trim().toLowerCase();

/**
 * Holding `holder` satisfies a request for anything in `covers`.
 *
 * One-directional on purpose. Full Stack covers Frontend and Backend; Frontend
 * does NOT cover Full Stack, because a client who booked Full Stack and got a
 * frontend developer got half a developer.
 */
const IMPLIES = Object.freeze({
  'web development': Object.freeze([
    Object.freeze({
      holder: 'Full Stack Developer',
      covers: Object.freeze(['Frontend Developer', 'Backend Developer']),
    }),
  ]),
});

/**
 * When nobody holds the key profession, these are the near neighbours, best
 * first. Offered privately, never displayed until they accept.
 *
 * UI/UX → Frontend only. Deliberately not Full Stack as well: a Full Stack
 * Developer is already reachable through Frontend by IMPLIES, and listing them
 * twice would offer the same person two rounds apart.
 */
const NEAR = Object.freeze({
  'web development': Object.freeze({
    'ui/ux designer': Object.freeze(['Frontend Developer']),
  }),
});

/**
 * The profession a booked SERVICE is asking for.
 *
 * The master list names Web Development's services to line up with the
 * profession names ("Frontend" → "Frontend Developer"), so this is mostly a
 * tidy-up of that. It is a table rather than string cleverness because the two
 * that do not line up are the two that matter: "UI/UX Design" is a service and
 * "UI/UX Designer" is a person, and "SEO" is three letters.
 */
const SPECIALTY = Object.freeze({
  'web development': Object.freeze({
    'ui/ux design': 'UI/UX Designer',
    frontend: 'Frontend Developer',
    backend: 'Backend Developer',
    'full stack': 'Full Stack Developer',
    'mobile app': 'Mobile App Developer',
    seo: 'SEO Specialist',
  }),
});

/**
 * Is this a category where several professions are genuinely one trade?
 * @param {object} category  a ServiceCategory document or lean object
 */
function allowsMultiple(category) {
  if (!(category && category.allowsMultipleProfessions)) return false;
  return !!IMPLIES[norm(category.name)] || !!NEAR[norm(category.name)];
}

/**
 * Every profession label that SATISFIES a request for `specialty`.
 *
 * The specialty itself always, plus anything that implies it. Returned in the
 * spelling the Profession collection uses, so the result can go straight into a
 * query.
 *
 * Takes the category OBJECT rather than its name so the flag is checked here.
 * A caller cannot forget: without the flag this returns only the specialty,
 * which is the conservative answer.
 */
function satisfiedBy(category, specialty) {
  const out = [];
  const seen = new Set();
  const push = (v) => {
    const t = String(v || '').trim();
    if (!t || seen.has(norm(t))) return;
    seen.add(norm(t));
    out.push(t);
  };
  push(specialty);
  if (!allowsMultiple(category)) return out;

  (IMPLIES[norm(category.name)] || []).forEach((rule) => {
    if (rule.covers.some((target) => norm(target) === norm(specialty))) push(rule.holder);
  });
  return out;
}

/**
 * The near neighbours for a specialty nobody holds, best first.
 *
 * Empty without the flag, and empty for a specialty with no neighbour — in
 * which case there is genuinely nobody, which is the honest answer rather than
 * offering a cleaner.
 */
function nearNeighbours(category, specialty) {
  if (!allowsMultiple(category)) return [];
  const table = NEAR[norm(category.name)];
  return [...((table && table[norm(specialty)]) || [])];
}

/**
 * Which profession the client actually asked for, from the service they booked.
 *
 * @param {object}   category   ServiceCategory document or lean object
 * @param {string}   service    the booked service's name snapshot
 * @param {string[]} [covering] the professions linked to this category, used
 *                              for the fallback below
 * @returns {string|null} a profession name, or null to fall back to the
 *                        ordinary category-wide search
 *
 * The table answers the seeded services. The fallback answers a service an
 * admin adds tomorrow: if exactly ONE profession covering this category starts
 * with the service's words ("Wordpress" → "Wordpress Developer"), that is the
 * specialty. Exactly one, because two matches mean the guess is ambiguous and a
 * guess that narrows the search wrongly is worse than not narrowing it — the
 * client simply gets the category-wide list instead.
 */
function specialtyFor(category, service, covering = []) {
  if (!allowsMultiple(category)) return null;
  const want = norm(service);
  if (!want) return null;

  const table = SPECIALTY[norm(category.name)];
  if (table && table[want]) return table[want];

  const hits = covering.filter((p) => norm(p) === want || norm(p).startsWith(`${want} `));
  return hits.length === 1 ? hits[0] : null;
}

module.exports = {
  IMPLIES,
  NEAR,
  SPECIALTY,
  allowsMultiple,
  satisfiedBy,
  nearNeighbours,
  specialtyFor,
};
