// utils/deliveryMode.js
// Is this job something a worker travels to, or something they deliver online?
//
// One question, asked in one place, because the answer changes the shape of the
// whole job lifecycle and two halves of the product must never disagree about
// it. Everything else — the worker portal, the app, the client's tracker, the
// admin dashboard — reads the answer off the booking rather than working it out
// again.
//
// The rule
// --------
//   Service.deliveryMode = 'onsite' | 'remote'  →  that wins.
//   Service.deliveryMode = 'inherit' (default)  →  the category decides.
//   ServiceCategory.deliveryMode                →  'onsite' unless set.
//
// So an admin marks a category remote and every service under it follows; a
// single service can break ranks in either direction. Adding a remote service
// never requires new code — which is the entire point.
//
// WHY THE BOOKING CARRIES A COPY
// ------------------------------
// `resolveDeliveryMode` is called once, when the booking is created, and the
// answer is stamped onto the booking as `isRemote`. It is never recomputed.
//
// That matters: an admin who flips a category to remote next month must not
// silently rewrite the rules for jobs already in flight. A worker halfway
// through an on-site job would find the arrival step gone from under them, and
// a client who booked someone to come to their house would be told nobody is
// coming. The catalogue describes what we sell today; a booking records what
// was agreed then.

'use strict';

const MODES = ['onsite', 'remote'];

/**
 * Resolve the delivery mode for a category/service pair.
 * Both arguments may be plain objects or Mongoose documents; either may be
 * missing, in which case the safe answer is 'onsite' — a job we assume needs
 * someone on site is a job the client is expecting at their door, and that is
 * the failure worth defaulting to.
 *
 * @returns {'onsite'|'remote'}
 */
function resolveDeliveryMode(category, service) {
  const svc = service && service.deliveryMode;
  if (MODES.includes(svc)) return svc;
  const cat = category && category.deliveryMode;
  return cat === 'remote' ? 'remote' : 'onsite';
}

/** Convenience: the same answer as a boolean, matching the booking's field. */
function isRemoteSelection(category, service) {
  return resolveDeliveryMode(category, service) === 'remote';
}

module.exports = { resolveDeliveryMode, isRemoteSelection, MODES };
