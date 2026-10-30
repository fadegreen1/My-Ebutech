// utils/candidateMatcher.js
// Who the ring offers, and in what order.
//
// WHAT THIS FEEDS
// ---------------
// The client's booking screen is a ring. While the booking is unassigned it
// shows the category at the centre and the services around it; when a shortlist
// arrives, up to two professionals appear on the ring with their face, last
// name and rating. The client presses and holds one and slides that face into
// the middle to choose. From then on the ring IS the job.
//
// THE SEARCH ORDER IS FIXED
// -------------------------
//   1. MAJOR profession covers the booked category, eligible per R-2, ranked.
//   2. ONLY IF THAT RETURNS NOBODY, the same against SUB professions.
//
// It is not a fallback for tidiness and it must not be flattened into one pass
// "for convenience". A single ranked pass over both would let somebody's second
// trade outrank somebody's first — a client booking an electrical fault would
// meet the carpenter who once did some wiring while an electrician sat free.
// `matchedOn` records which pass produced each candidate, so a booking filled
// from the second one can be found later when somebody asks why.
//
// AT MOST TWO
// -----------
// Not a placeholder. The client drags a face into the middle of a 330pt ring;
// three faces plus what was booked puts each one under the 44pt tap floor with
// nowhere to write its name. The app slices to two regardless, so sending more
// only wastes a payload.
//
// WHAT NEVER LEAVES HERE
// ----------------------
// No phone, no address, no email — these people have not been assigned to
// anything, and this is a shortlist rather than a contact card. The query
// itself does not even LOAD those fields, so a future `...spread` cannot leak
// one. And nothing from the payout engine: the ranking runs through
// utils/payoutEngine.js because that is what EBUTECH already knows about a
// worker, but the multiplier it produces is company-confidential (rule 3) and
// is used for `sort()` and thrown away.

'use strict';

const Worker = require('../models/Worker');
const Profession = require('../models/Profession');
const ServiceCategory = require('../models/ServiceCategory');
const ContactInquiry = require('../models/ContactInquiry');
const logger = require('./logger');
const { ALIASES } = require('./ensureProfessions');
const { avatarUrl } = require('./cloudinary');
const { computePayout } = require('./payoutEngine');
const { experienceIn } = require('./workerExperience');
const { busyWorkerIdsSafe, VERIFIED_FILTER } = require('./workerEligibility');
const { notifyBooking, notifyWorker } = require('./push');
const { satisfiedBy, nearNeighbours, specialtyFor } = require('./professionGraph');

/** The ring holds two. See the note above — this is a layout fact, not a knob. */
const MAX_CANDIDATES = 2;

/**
 * How long a booking with nobody on it is still "searching".
 *
 * `searching: true` with an empty list is the normal first few seconds and is
 * not an error. After this, an empty list means the search genuinely found
 * nobody — which is a different sentence in the app, and a true one: with no
 * eligible professional, nothing will change until a worker frees up or a new
 * one is activated (both of which push, see R-5).
 */
const SEARCH_GRACE_MS = 90 * 1000;

const norm = (s) => String(s || '').trim().toLowerCase();

/**
 * Every spelling a worker record might hold for these professions.
 *
 * The Profession collection is canonical and singular ("Plumber"). Worker
 * records created before that collection existed carry the plurals from the
 * old enum ("Plumbers"), and `ALIASES` maps those back. Both directions go into
 * the query so a legacy worker is not silently unmatchable — which would look
 * exactly like "EBUTECH has no plumbers".
 */
function spellings(names) {
  const out = new Set();
  names.forEach((n) => {
    const name = String(n || '').trim();
    if (!name) return;
    out.add(name);
    out.add(name.toLowerCase());
  });
  Object.keys(ALIASES).forEach((legacy) => {
    if (out.has(ALIASES[legacy]) || out.has(norm(ALIASES[legacy]))) {
      out.add(legacy);
      // The stored form is Title Case ("Plumbers"); ALIASES keys are lowercase.
      out.add(legacy.replace(/\b\w/g, (c) => c.toUpperCase()));
    }
  });
  return [...out];
}

/**
 * What a client is allowed to see about somebody who has not been assigned.
 *
 * `rating: null` for a worker nobody has rated. NOT 0 — the app draws "New" for
 * null, and a 0 would say something false about a professional on their first
 * job, on the one screen where a client is deciding whether to let them in.
 */
function candidateView(w, { matchedOn, profession }) {
  const parts = String(w.fullName || '').trim().split(/\s+/).filter(Boolean);
  const rated = w.rating && w.rating.count > 0;
  return {
    id: String(w._id),
    firstName: parts[0] || '',
    lastName: parts.length > 1 ? parts[parts.length - 1] : '',
    photoUrl: avatarUrl(w.photoUrl, 160) || null,
    profession: profession || w.profession || '',
    rating: rated ? Math.round(w.rating.avg * 10) / 10 : null,
    jobsCompleted: w.jobsCompleted || 0,
    matchedOn,
  };
}

/**
 * Order a pass by what EBUTECH already knows about these people.
 *
 * The payout engine is the existing answer to "how is this worker doing" —
 * rating, and the transparency/conduct flags that carry a heavy penalty in it.
 * Reusing it means the ring and the money agree about who is doing well, and
 * that the weights stay in the one confidential file rather than being
 * re-invented here with different numbers.
 *
 * No jobs are passed, so this is the standing multiplier rather than a payout;
 * the figure never leaves this function.
 */
function rankByStanding(workers, categoryId) {
  return workers
    .map((w) => {
      let score = 1;
      try {
        score = computePayout(w, [], {}).signals.multiplier;
      } catch (_) {
        // A ranking is not worth failing a search over. Everyone ties.
      }
      /* THE TIE-BREAK IS THIS CATEGORY'S RECORD, not the whole career.
         Offering whoever has done the most jobs of ANY kind puts an
         electrician with 214 jobs above a UI/UX designer with 30 on a design
         booking — the number is true and the ranking it produces is wrong.
         Falls back to the global figure where this worker has no row yet,
         which is everyone's first job in a category. */
      const inCat = categoryId ? experienceIn(w, categoryId).inCategory : null;
      return { w, score, inCat: (inCat && inCat.jobsCompleted) || 0 };
    })
    .sort((a, b) => (b.score - a.score)
      || (b.inCat - a.inCat)
      || ((b.w.jobsCompleted || 0) - (a.w.jobsCompleted || 0))
      || String(a.w.fullName || '').localeCompare(String(b.w.fullName || '')))
    .map((r) => r.w);
}

/**
 * The professions that cover a booked category, canonicalised.
 * Empty when the category is linked to none — in which case there is nobody to
 * offer, which is the honest answer rather than "here is a driver".
 */
async function coveringProfessions(categoryId) {
  if (!categoryId) return [];
  const rows = await Profession.find({ categories: categoryId, isActive: true })
    .select('name').lean();
  return rows.map((r) => r.name).filter(Boolean);
}

/**
 * Run one pass of the search.
 *
 * `field` is 'profession' for the major pass and 'professions' for the sub
 * pass. Everything else about the two passes is identical, which is the point:
 * the ONLY difference between them is which field is matched, so neither can
 * drift into having a rule the other does not.
 */
async function pass(field, labels, { excludeIds, busy }) {
  const filter = {
    [field]: { $in: labels },
    /* M-4: on the roster, worker number issued, PIN set, badge code present.
       Spelled out in utils/workerEligibility.js because the admin's manual
       assignment refuses on exactly the same four facts — a rule enforced on
       one of two doors is not enforced. `accessEnabled` is in there and carries
       its own weight twice over: a worker who never set a PIN cannot open the
       app, so a job the client assigns them is a job nobody will ever see. */
    ...VERIFIED_FILTER,
    /* OFF DUTY IS A HARD NO HERE, and only here. The admin's picker sorts
       off-duty workers down but keeps them, because a human can phone them and
       ask. Nobody is on the phone in this path: the client picks and the job is
       assigned. Offering somebody who has said they cannot work today is
       offering a professional who does not turn up. */
    isAvailable: { $ne: false },
  };
  if (excludeIds.length) filter._id = { $nin: excludeIds };

  const rows = await Worker.find(filter)
    /* The field list IS the privacy boundary. `phone`, `email`, `address`,
       `notes` and the payout sub-document are never loaded, so no later change
       to candidateView can put one on the wire by accident. */
    .select('fullName profession professions photoUrl rating jobsCompleted flags byCategory')
    .lean();

  return rows.filter((w) => !busy.has(String(w._id)));
}

/**
 * Tell the client, ONCE, that there is somebody to pick.
 *
 * THE PHONE THAT IS ASLEEP is what this is for. The ring polls every five
 * seconds while it is on screen, which covers the client who is watching — but
 * a client who booked, saw an empty ring and locked their phone has nothing
 * polling on their behalf, and a professional becoming available is a
 * server-side event they cannot otherwise learn about.
 *
 * CLAIM, THEN SEND. The mark is set by a conditional update and the push only
 * goes out if THIS call is the one that set it. Without that, two polls landing
 * in the same second both read "not yet notified" and the client's phone buzzes
 * twice; on a five-second poll the naive version is not a notification, it is
 * an alarm.
 *
 * Cleared when a search starts over (workerJobController.decline), so the next
 * shortlist announces itself too.
 *
 * Rule 5: no name, no number, nothing but a generic line and the code.
 */
async function announceCandidates(inquiry) {
  try {
    const claimed = await ContactInquiry.updateOne(
      {
        _id: inquiry._id,
        $or: [
          { 'matching.candidatesNotifiedAt': null },
          { 'matching.candidatesNotifiedAt': { $exists: false } },
        ],
      },
      { $set: { 'matching.candidatesNotifiedAt': new Date() } },
    );
    if (!(claimed && (claimed.modifiedCount || claimed.nModified))) return;

    await notifyBooking(inquiry, {
      title: 'EBUTECH',
      body: 'Your professionals are ready. Open EBUTECH to choose one.',
      data: { type: 'candidates_ready', code: inquiry.trackingCode },
    });
  } catch (err) {
    // Rule 6. A notification that did not go out must never cost the client the
    // shortlist it was about.
    logger.warn(`candidates_ready notification failed for ${inquiry.trackingCode}: ${err.message}`);
  }
}

/**
 * The shortlist for a booking.
 *
 * @param {object} inquiry  a ContactInquiry document or lean object
 * @param {object} [opts]
 * @param {number} [opts.limit]  how many to return (default 2)
 * @returns {Promise<{searching: boolean, candidates: object[]}>}
 */
async function findCandidates(inquiry, { limit = MAX_CANDIDATES } = {}) {
  const idle = { searching: false, candidates: [] };
  if (!inquiry) return idle;

  // Only an unassigned booking that is still open is searching for anybody.
  const assigned = !!(inquiry.assignedWorker && inquiry.assignedWorker.id);
  if (assigned || inquiry.stage !== 'requested') return idle;

  const stillFresh = () =>
    (Date.now() - new Date(inquiry.createdAt || Date.now()).getTime()) < SEARCH_GRACE_MS;

  try {
    const categoryId = inquiry.serviceCategory
      && (inquiry.serviceCategory.id || inquiry.serviceCategory._id);
    const covering = await coveringProfessions(categoryId);
    if (!covering.length) return { searching: stillFresh(), candidates: [] };

    /* Anyone who turned THIS booking down is gone from it for good. A client
       who has just watched somebody's face slide into the middle of the ring
       must not be offered the same person a minute later. */
    const excludeIds = (inquiry.declinedBy || [])
      .map((d) => d && d.workerId)
      .filter(Boolean);

    const busy = await busyWorkerIdsSafe();

    /* ── IS THIS A CATEGORY WHERE SEVERAL PROFESSIONS ARE ONE TRADE? ───────
     *
     * One extra indexed read, and only while the booking is unassigned. It
     * buys the flag and the category's name, and `allowsMultiple` needs BOTH
     * the flag and a table entry — so a category an admin flags by mistake
     * behaves exactly as it does today. Web Development is the only one.
     */
    const category = await ServiceCategory.findById(categoryId)
      .select('name allowsMultipleProfessions').lean().catch(() => null);

    const specialty = specialtyFor(category, inquiry.specificService
      && inquiry.specificService.name, covering);

    let matchedOn = 'major';
    let found = [];
    /* The professions that count as a match for THIS search. Category-wide
       outside a multi-profession category, narrowed to the specialty and
       whatever implies it inside one. */
    let wanted = covering;

    if (specialty) {
      /* ── M-2: PEERS, inside this category only. ────────────────────────────
       * A Frontend search finds a Full Stack Developer because that is a fact
       * about software, and it finds somebody who declared Frontend as a SUB
       * because inside this category the subs are peers rather than a second
       * choice. One pass, not two.
       *
       * `matchedOn` is still answered per worker below, from the field that
       * actually matched, so a support call can be answered honestly.
       */
      wanted = satisfiedBy(category, specialty);
      const labels = spellings(wanted);
      const [byMajor, bySub] = await Promise.all([
        pass('profession', labels, { excludeIds, busy }),
        pass('professions', labels, { excludeIds, busy }),
      ]);
      const seen = new Set(byMajor.map((w) => String(w._id)));
      found = byMajor.concat(bySub.filter((w) => !seen.has(String(w._id))));
    } else {
      /* ── R-1, unchanged, for all 22 other categories. ────────────────────
       * MAJOR first; SUB only if the major pass returns nobody. Flattening
       * these two would let somebody's second trade outrank somebody's first,
       * and a client booking an electrical fault would meet the carpenter who
       * once did some wiring while an electrician sat free.
       */
      const labels = spellings(covering);
      found = await pass('profession', labels, { excludeIds, busy });
      if (!found.length) {
        matchedOn = 'sub';
        found = await pass('professions', labels, { excludeIds, busy });
      }
    }

    if (!found.length) {
      /* ── M-3: nobody holds the specialty. Offer the near neighbour, do not
             display them. Returns `searching: true` with no candidates for as
             long as an offer is out, because a face appearing and vanishing is
             worse than a slower search. */
      if (specialty) {
        const viaOffer = await runOfferPass(inquiry, category, specialty, { excludeIds, busy });
        if (viaOffer) return viaOffer;
      }
      return { searching: stillFresh(), candidates: [] };
    }

    const wantedSet = new Set(wanted.map(norm));
    const candidates = rankByStanding(found, categoryId)
      .slice(0, Math.max(1, limit))
      .map((w) => {
        /* The label to present. Drawn from what the worker actually HOLDS that
           answers this search — never invented from the category itself, on a
           platform whose promise is that its people are verified. Same rule,
           and the same reasoning, as utils/professionForJob.js. */
        const held = [w.profession].concat(w.professions || []).filter(Boolean);
        const hit = held.find((label) => wantedSet.has(norm(canonicalise(label))));
        // Which FIELD answered, per worker. Inside a peer category the two
        // passes are merged, so this is the only honest place to decide it.
        const viaMajor = wantedSet.has(norm(canonicalise(w.profession)));
        return candidateView(w, {
          matchedOn: specialty ? (viaMajor ? 'major' : 'sub') : matchedOn,
          profession: hit || w.profession,
        });
      });

    /* Fired from whichever path first found somebody — the client's own poll,
       or the activation sweep. One rule rather than two: the mark makes it at
       most once per search, so the redundant case (a client watching the ring
       when the very first search succeeds) is a single "your professionals are
       ready" buzz, and the case that matters (a locked phone) is covered. */
    announceCandidates(inquiry).catch(() => {});

    return { searching: true, candidates };
  } catch (err) {
    /* Rule 6. A failed search is a ring that keeps spinning until a member of
       staff assigns somebody — exactly what happened before any of this
       existed — rather than a tracker that 500s. */
    logger.error(`Candidate search failed for ${inquiry.trackingCode}: ${err.message}`);
    return { searching: stillFresh(), candidates: [] };
  }
}

/** Resolve a stored label to its canonical name ("Plumbers" → "Plumber"). */
function canonicalise(label) {
  return ALIASES[norm(label)] || String(label || '').trim();
}

/* ══════════════════════════════════════════════════════════════════════════
   M-3 · OFFER, DO NOT DISPLAY
   ══════════════════════════════════════════════════════════════════════════
   The client booked UI/UX Design and nobody holds it. The nearest trade is
   asked privately and stays off the ring until they agree.

   The only knob. Long enough for somebody to feel a push, open the app and
   decide; short enough that a client watching a ring is not waiting on a phone
   that is face-down on a table. Two minutes, and with one neighbour in the
   graph today the worst case for the client is one round of it.
*/
const OFFER_TTL_MS = 2 * 60 * 1000;

/** Write an outcome onto the live offer and remember we asked this person. */
async function closeOffer(inquiry, status, reason) {
  const workerId = inquiry.matching && inquiry.matching.offer && inquiry.matching.offer.workerId;
  const update = { $set: { 'matching.offer.status': status } };
  if (reason) update.$set['matching.offer.reason'] = String(reason).slice(0, 300);
  if (workerId) update.$addToSet = { 'matching.offeredTo': workerId };
  await ContactInquiry.updateOne({ _id: inquiry._id }, update).catch(() => {});

  /* KEEP THE IN-MEMORY COPY HONEST, AND THAT INCLUDES `offeredTo`.
     `offerNext` runs next, in the same request, and reads `offeredTo` off this
     same object to decide who has already been asked. Writing only to the
     database left that array stale, so the person whose offer had just expired
     was immediately asked again — the one thing `offeredTo` exists to stop. */
  if (!inquiry.matching) return;
  if (inquiry.matching.offer) inquiry.matching.offer.status = status;
  if (workerId) {
    inquiry.matching.offeredTo = inquiry.matching.offeredTo || [];
    if (!inquiry.matching.offeredTo.some((id) => String(id) === String(workerId))) {
      inquiry.matching.offeredTo.push(workerId);
    }
  }
}

/**
 * Ask the best near neighbour, privately.
 *
 * Returns true when somebody was asked. The client's answer either way is a
 * spinning ring: the whole point is that they never learn this happened unless
 * it works.
 */
async function offerNext(inquiry, category, specialty, neighbours, { excludeIds, busy }) {
  const alreadyAsked = ((inquiry.matching && inquiry.matching.offeredTo) || []).map(String);
  const barred = new Set([...alreadyAsked, ...excludeIds.map(String)]);

  /* Neighbours in order, and the implications of each — a Full Stack Developer
     answers a Frontend offer for the same reason they answer a Frontend
     search. First neighbour that yields anybody wins; the ordering in the graph
     is "best first" and is a judgement about the trade, not about these people,
     so it is not re-ranked away. */
  for (const neighbour of neighbours) {
    const labels = spellings(satisfiedBy(category, neighbour));
    // eslint-disable-next-line no-await-in-loop
    const [byMajor, bySub] = await Promise.all([
      pass('profession', labels, { excludeIds, busy }),
      pass('professions', labels, { excludeIds, busy }),
    ]);
    const seen = new Set(byMajor.map((w) => String(w._id)));
    const pool = byMajor
      .concat(bySub.filter((w) => !seen.has(String(w._id))))
      .filter((w) => !barred.has(String(w._id)));
    if (!pool.length) continue;

    /* Derived here rather than taken from the caller: `offerNext` is reached
       from two paths and only one of them had a `categoryId` in scope, so
       passing it in was a ReferenceError waiting for the offer pass to run.
       The booking is the authority on which category this is anyway. */
    const offerCategoryId = (category && (category._id || category.id))
      || (inquiry.serviceCategory && (inquiry.serviceCategory.id || inquiry.serviceCategory._id))
      || null;
    const chosen = rankByStanding(pool, offerCategoryId)[0];
    const offeredAt = new Date();
    const expiresAt = new Date(offeredAt.getTime() + OFFER_TTL_MS);

    /* CONDITIONAL, so two polls landing together cannot both ask somebody.
       The filter says "there is no live offer on this booking" in the same
       terms the read above used. */
    // eslint-disable-next-line no-await-in-loop
    const claimed = await ContactInquiry.updateOne(
      {
        _id: inquiry._id,
        stage: 'requested',
        $or: [
          { 'matching.offer.status': { $exists: false } },
          { 'matching.offer.status': { $in: ['declined', 'expired'] } },
        ],
      },
      {
        $set: {
          'matching.offer': {
            workerId: chosen._id,
            name: chosen.fullName,
            /* THE TRADE THEY ACTUALLY HOLD, and `specialty` is WHAT THE CLIENT
               ASKED FOR. Two fields because the gap between them is the entire
               reason this is an offer rather than a match — storing the
               neighbour trade in both would lose the question a support call
               needs answering ("why was a frontend developer offered a UI/UX
               job?"). */
            profession: chosen.profession,
            specialty,
            neighbourTrade: neighbour,
            offeredAt,
            expiresAt,
            status: 'pending',
          },
        },
      },
    );
    if (!(claimed && (claimed.modifiedCount || claimed.nModified))) return false;

    inquiry.matching = inquiry.matching || {};
    inquiry.matching.offer = {
      workerId: chosen._id, name: chosen.fullName, profession: chosen.profession,
      specialty, neighbourTrade: neighbour, offeredAt, expiresAt, status: 'pending',
    };

    /* Rule 5: no client name, no address, nothing but the trade and the state.
       `job_offered` is a NEW type and needs a row in the app's
       src/pushRoutes.ts — it is the only app change round two asks for. */
    notifyWorker(chosen._id, {
      title: 'A job is being offered to you',
      body: `${neighbour} work in ${inquiry.state || 'your area'} — open EBUTECH to accept or pass.`,
      data: { type: 'job_offered', jobId: String(inquiry._id) },
    }).catch(() => {});

    logger.info(
      `Job ${inquiry.trackingCode}: nobody holds ${specialty}, offered privately to `
      + `${chosen.fullName} (${chosen.profession}, nearest trade ${neighbour}) `
      + `until ${expiresAt.toISOString()}`,
    );
    return true;
  }
  return false;
}

/**
 * The whole offer pass, run on every client poll while nobody is assigned.
 *
 * Returns a `{ searching, candidates }` answer when it has something to say,
 * or null to let the caller fall through to its ordinary empty answer (which is
 * the honest one once every neighbour has been asked).
 */
async function runOfferPass(inquiry, category, specialty, { excludeIds, busy }) {
  const neighbours = nearNeighbours(category, specialty);
  if (!neighbours.length) return null;   // genuinely nobody next door

  const offer = (inquiry.matching && inquiry.matching.offer) || {};
  const now = Date.now();

  /* ACCEPTED: now, and only now, they are a candidate and the ring draws them.
     Re-checked rather than trusted — they agreed two minutes ago and may have
     taken a job since. */
  if (offer.status === 'accepted' && offer.workerId) {
    const w = await Worker.findOne({
      _id: offer.workerId, ...VERIFIED_FILTER, isAvailable: { $ne: false },
    }).select('fullName profession professions photoUrl rating jobsCompleted flags').lean();

    if (w && !busy.has(String(w._id))) {
      announceCandidates(inquiry).catch(() => {});
      /* WHICH FIELD HOLDS THE TRADE THEY WERE ASKED ABOUT — the neighbour
         trade, not the specialty the client booked. They do not hold that one;
         that is why they were asked. */
      const asked = offer.neighbourTrade || offer.profession || '';
      const viaMajor = norm(canonicalise(w.profession)) === norm(asked);
      return {
        searching: true,
        candidates: [candidateView(w, {
          /* Still 'major' or 'sub' — the field that holds the trade they
             actually have. The near-neighbour fact lives on the booking
             (`matching.offer`) and in the log, which is where support looks,
             rather than in a third enum value the app has never seen. */
          matchedOn: viaMajor ? 'major' : 'sub',
          /* THEIR OWN TRADE, NEVER THE ONE BOOKED. Presenting a frontend
             developer to the client as a "UI/UX Designer" would claim a
             qualification they do not have, on a platform whose whole promise
             is that its people are verified — the same rule, and the same
             reason, as utils/professionForJob.js. */
          profession: asked || w.profession,
        })],
      };
    }
    // They accepted and have since gone. Ask the next one.
    await closeOffer(inquiry, 'expired', 'accepted but no longer available');
  }

  /* PENDING and still live: say nothing. This is the silence M-3 is about. */
  if (offer.status === 'pending' && offer.expiresAt
      && new Date(offer.expiresAt).getTime() > now) {
    return { searching: true, candidates: [] };
  }

  /* PENDING and past its time. Nobody runs a timer: the client's own five-second
     poll is the tick, which is exactly when the answer matters. */
  if (offer.status === 'pending') {
    await closeOffer(inquiry, 'expired');
    logger.info(`Job ${inquiry.trackingCode}: offer to ${offer.name || offer.workerId} expired unanswered.`);
  }

  const asked = await offerNext(inquiry, category, specialty, neighbours, { excludeIds, busy });
  // Asked somebody, or just finished asking everybody. Either way the ring
  // keeps turning while there is anyone left; `null` lets the caller tell the
  // client the search is over.
  return asked ? { searching: true, candidates: [] } : null;
}

module.exports = {
  findCandidates,
  MAX_CANDIDATES,
  SEARCH_GRACE_MS,
  OFFER_TTL_MS,
  // Exported for scripts/check-radial-matcher.js.
  __candidateView: candidateView,
  __spellings: spellings,
  __rankByStanding: rankByStanding,
};
