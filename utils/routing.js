// utils/routing.js
// How long the drive actually takes.
//
// WHY THIS IS GATED ON A KEY
// --------------------------
// PRODUCT-SPEC §9 left the routing provider as an open decision, and it is a
// decision with a bill attached. So this follows the same shape as every other
// integration here (rule 6): configured → used, not configured → the feature
// quietly does less. Nothing that calls this needs to know which it is.
//
// Without a key the client still gets "on the way, about 6 km away, set off
// 09:12" from utils/geo.js. With one they get "~18 min away". The second is
// better; the first is not broken.
//
// WHY GOOGLE
// ----------
// Nigerian road data. Mapbox and OpenRouteService are cheaper and both have
// usable free tiers, but the question a Lagos client is asking is "how long in
// THIS traffic", and `departure_time=now` against Google's traffic model is the
// only one of the three that answers it well here. If the bill becomes the
// bigger problem, `provider()` is the one place to change.
//
// WHY IT NEVER THROWS
// -------------------
// An ETA is a nicety. A worker tapping "On my way" must reach `en_route`
// whether or not a third party answers — the job really did start. Every
// failure path here returns null and logs, exactly like utils/sms.js.

'use strict';

const logger = require('./logger');

/** Give up rather than hold a worker's tap open. */
const TIMEOUT_MS = 4000;

function apiKey() {
  return (process.env.GOOGLE_MAPS_API_KEY || '').trim();
}

/** Is a real ETA available at all? Callers use this to pick their copy. */
function routingEnabled() {
  return !!apiKey();
}

/**
 * Drive time in minutes between two points, or null.
 *
 * Null is a normal answer — no key, no network, no route, a provider having a
 * bad day. Callers fall back to distance, which they have anyway.
 */
async function driveMinutes(from, to) {
  const key = apiKey();
  if (!key || !from || !to) return null;

  const url = 'https://maps.googleapis.com/maps/api/directions/json'
    + `?origin=${encodeURIComponent(from.lat + ',' + from.lng)}`
    + `&destination=${encodeURIComponent(to.lat + ',' + to.lng)}`
    + '&mode=driving'
    // The whole reason for using a provider rather than arithmetic: the answer
    // should reflect the road at this hour, not an empty one.
    + '&departure_time=now'
    + `&key=${encodeURIComponent(key)}`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(url, { signal: controller.signal });
    if (!res.ok) {
      logger.warn(`Routing: provider returned ${res.status}`);
      return null;
    }
    const body = await res.json();
    if (body.status !== 'OK' || !body.routes || !body.routes.length) {
      // ZERO_RESULTS is ordinary — an island, a bad fix, a road it does not
      // know. REQUEST_DENIED means the key is wrong and someone should look.
      const level = body.status === 'REQUEST_DENIED' ? 'error' : 'debug';
      logger[level](`Routing: ${body.status}${body.error_message ? ' — ' + body.error_message : ''}`);
      return null;
    }
    const leg = body.routes[0].legs && body.routes[0].legs[0];
    // duration_in_traffic is the traffic-aware one and is only present with
    // departure_time; duration is the free-flowing fallback.
    const seconds = leg && ((leg.duration_in_traffic && leg.duration_in_traffic.value)
      || (leg.duration && leg.duration.value));
    if (!Number.isFinite(seconds)) return null;

    // Rounded up to the minute, and never zero — "0 min away" reads as broken
    // even when the worker really is outside.
    return Math.max(1, Math.round(seconds / 60));
  } catch (err) {
    const why = err.name === 'AbortError' ? `no answer in ${TIMEOUT_MS}ms` : err.message;
    logger.warn(`Routing failed: ${why}`);
    return null;
  } finally {
    clearTimeout(timer);
  }
}

module.exports = { routingEnabled, driveMinutes };
