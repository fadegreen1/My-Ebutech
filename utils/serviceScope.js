// utils/serviceScope.js
// What was booked, in the shapes the six places that show it actually need.
//
// WHY THIS IS ONE FILE
// --------------------
// A booking can now hold up to five services (one for Web Development — see
// ServiceCategory.maxServicesPerBooking). Six surfaces have to say so: the
// admin's new-request email, the admin list and modal, the client's
// confirmation email, the client's tracker, the worker's assignment email and
// the worker's job screen.
//
// Six hand-rolled joins is five chances for one of them to show "Changing
// switches" on a job that is really three jobs — and the surface that matters
// most for that is the WORKER's. Somebody who turns up expecting to change a
// switch and is asked to rewire a building either refuses in a client's hallway
// or does it for the price of a switch. Both are how a platform loses a worker.
//
// THE FIRST SERVICE IS NOT ARBITRARY
// ----------------------------------
// It is the one the client picked first, preserved through `resolveSelection`
// and mirrored onto `specificService`. So "Changing switches +2 more" leads with
// what they thought of as the main job, which is also what every screen written
// before this change already shows.

'use strict';

/**
 * Every service on a booking, in the order chosen.
 *
 * Falls back to the single `specificService` for bookings made before
 * `services` existed — which is all of them up to this deploy, so this fallback
 * is the normal path for the whole existing table rather than a defensive
 * flourish.
 */
function serviceNames(booking) {
  if (!booking) return [];
  const list = Array.isArray(booking.services) ? booking.services : [];
  const names = list.map((s) => String((s && s.name) || '').trim()).filter(Boolean);
  if (names.length) return names;
  const one = booking.specificService && String(booking.specificService.name || '').trim();
  return one ? [one] : [];
}

/** How many. 0 only for a booking with no service at all, which cannot be created. */
function serviceCount(booking) {
  return serviceNames(booking).length;
}

/**
 * One line, for a table row, a log line or an email subject.
 *
 *   'Changing switches'
 *   'Changing switches +2 more'
 *
 * Deliberately not all five joined by commas: this goes in a column and in a
 * subject line, and a row that wraps to three lines makes a list of twenty
 * bookings unscannable. The full list is one tap away everywhere this appears.
 */
function serviceSummary(booking) {
  const names = serviceNames(booking);
  if (!names.length) return 'Service';
  if (names.length === 1) return names[0];
  return `${names[0]} +${names.length - 1} more`;
}

/** 'Electrical Services › Changing switches +2 more' — category and scope. */
function serviceLabel(booking) {
  const category = booking && booking.serviceCategory && booking.serviceCategory.name;
  const summary = serviceSummary(booking);
  return category ? `${category} › ${summary}` : summary;
}

/**
 * The full list, numbered, for an email or a printed record.
 *
 * NUMBERED rather than bulleted, and that is for the worker: "3 of 3" is a
 * checklist they can work down and a client can agree to, where three bullets
 * read as a description of one vague job.
 *
 * Returns [] for a single-service booking, so a caller can skip the whole block
 * rather than render a one-item list that says nothing the heading did not.
 */
function serviceList(booking) {
  const names = serviceNames(booking);
  return names.length > 1 ? names : [];
}

/**
 * A sentence for somebody who has to understand the size of the job.
 * Null when there is only one, so a caller can leave it out entirely.
 */
function scopeSentence(booking) {
  const names = serviceNames(booking);
  if (names.length < 2) return null;
  return `This booking covers ${names.length} services in one visit.`;
}

module.exports = {
  serviceNames,
  serviceCount,
  serviceSummary,
  serviceLabel,
  serviceList,
  scopeSentence,
};
