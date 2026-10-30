// utils/travelEstimate.js
// What we can honestly tell the client about a worker on their way.
//
// One place decides, because the tracker, the account, the app and the emails
// must not each invent their own answer. There are three levels, and which one
// applies depends entirely on what is actually known:
//
//   routed        both ends known AND a routing provider configured
//                 → "~18 min away"
//   straight-line both ends known, no provider
//                 → "about 6 km away"
//   time only     nothing known but when they set off
//                 → "set off 09:12"
//
// The last one is not a failure. Most bookings will land there for a while:
// website bookings carry no coordinates, and a worker can decline the location
// permission. "Set off 09:12" is true, useful, and better than a guess.
//
// THE ONE RULE THIS FILE EXISTS TO HOLD: never turn a straight line into a
// time. A 6 km straight line is not 12 minutes in Lagos, and a client who plans
// around a number we invented blames the worker standing at their gate.

'use strict';

const { distanceKm } = require('./geo');
const { driveMinutes, routingEnabled } = require('./routing');

/**
 * Work out the best true estimate, given where both ends are.
 *
 * @param {{lat,lng}|null} from  where the worker is
 * @param {{lat,lng}|null} to    where the job is
 * @returns {Promise<{distanceKm, etaMinutes, etaSource, updatedAt}>}
 */
async function estimate(from, to) {
  const now = new Date();
  const km = distanceKm(from, to);

  // Neither end known — there is nothing to measure, and the caller still has
  // the set-off time to show.
  if (km === null) {
    return { distanceKm: null, etaMinutes: null, etaSource: null, updatedAt: now };
  }

  if (!routingEnabled()) {
    return { distanceKm: km, etaMinutes: null, etaSource: 'straight-line', updatedAt: now };
  }

  const minutes = await driveMinutes(from, to);
  if (minutes === null) {
    // Configured but it did not answer. Degrade to the distance rather than
    // dropping the whole estimate — the client still learns something.
    return { distanceKm: km, etaMinutes: null, etaSource: 'straight-line', updatedAt: now };
  }
  return { distanceKm: km, etaMinutes: minutes, etaSource: 'google', updatedAt: now };
}

/**
 * The line a client reads. Derived server-side so every surface says the same
 * thing, and so the rule above cannot be broken by a client that means well.
 *
 * @param {object|null} travel  the booking's `travel` subdocument
 */
function travelLine(travel) {
  if (!travel || !travel.startedAt) return null;

  if (Number.isFinite(travel.etaMinutes)) {
    // Under five minutes, a number is worse than a phrase: it invites someone
    // to stand at the door watching a countdown that traffic will break.
    if (travel.etaMinutes <= 5) return 'Arriving shortly';
    return `About ${travel.etaMinutes} min away`;
  }

  if (Number.isFinite(travel.distanceKm)) {
    // "about" is doing real work here. See the rule at the top of this file.
    const km = travel.distanceKm < 1
      ? 'Under 1 km away'
      : `About ${Math.round(travel.distanceKm)} km away`;
    return km;
  }

  return 'On the way';
}

/** What a client is shown. Deliberately carries NO coordinates — see the model. */
function travelView(travel) {
  if (!travel || !travel.startedAt) return null;
  return {
    startedAt: travel.startedAt,
    distanceKm: Number.isFinite(travel.distanceKm) ? travel.distanceKm : null,
    etaMinutes: Number.isFinite(travel.etaMinutes) ? travel.etaMinutes : null,
    // 'google' | 'straight-line' | null — so a client can tell a measured
    // number from a rough one, and show it differently if it wants to.
    source: travel.etaSource || null,
    updatedAt: travel.updatedAt || travel.startedAt,
    line: travelLine(travel),
  };
}

module.exports = { estimate, travelLine, travelView };
