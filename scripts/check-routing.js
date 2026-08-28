// Is the routing key real, and does it answer for Nigeria?
//
// GOOGLE_MAPS_API_KEY is what turns "about 6 km away" into "about 18 min away".
// Getting it wrong is quiet by design — utils/routing.js never throws, so a
// dead key looks exactly like no key at all: the client keeps seeing a distance
// and nobody is told why the minutes never arrived. That silence is correct in
// production and useless when you are trying to set the thing up.
//
// So this script is loud. It calls the SAME endpoint utils/routing.js calls,
// prints Google's verbatim status, and says what each one means and what to do
// about it. Then it runs the real driveMinutes() so you are testing the code
// path that actually serves clients, not an approximation of it.
//
// Run:
//   node scripts/check-routing.js                  # reads .env
//   GOOGLE_MAPS_API_KEY=AIza... node scripts/check-routing.js
//
// Test a key BEFORE putting it on Render. A key that fails here will fail
// there, and on Render the only evidence is a line in the log.

'use strict';

require('dotenv').config();

const path = require('path');
const { driveMinutes, routingEnabled } = require(path.join(__dirname, '..', 'utils', 'routing'));

/* Two real points in Owerri, about 6 km apart — the same pair scripts/check-eta.js
   uses. Nigerian coordinates on purpose: a key can be enabled and billed and
   still answer ZERO_RESULTS for a country whose roads the provider does not
   cover well, and that is worth finding out here rather than from a client. */
const WORKER = { lat: 5.5290, lng: 7.0180 };
const CLIENT = { lat: 5.4836, lng: 7.0333 };

/* What each Google status actually means for EBUTECH, and the next move.
   Written out because "REQUEST_DENIED" tells you nothing on its own, and the
   two most common causes of it need opposite fixes. */
const MEANING = {
  OK: null,
  REQUEST_DENIED: [
    'The key was rejected. Two usual causes, and they need different fixes:',
    '  1. The Directions API is not ENABLED on the key\'s Google Cloud project.',
    '     Console → APIs & Services → Library → Directions API → Enable.',
    '  2. The key\'s restrictions exclude this caller. A key restricted to HTTP',
    '     referrers or to an Android/iOS app CANNOT be used from a server.',
    '     Application restriction must be "None" or "IP addresses".',
  ],
  OVER_QUERY_LIMIT: [
    'Out of quota, or billing is not enabled on the project.',
    'Google Maps Platform requires a billing account even inside the free',
    'allowance. Console → Billing → link a billing account to the project.',
  ],
  ZERO_RESULTS: [
    'The key works — Google simply found no driving route between these two',
    'points. Not a configuration problem. If it says this for real bookings',
    'too, the coordinates being sent are probably wrong.',
  ],
  INVALID_REQUEST: [
    'The request was malformed. That is a bug in utils/routing.js, not in your',
    'key — worth reporting rather than working around.',
  ],
  NOT_FOUND: [
    'An endpoint of the route could not be geocoded. Same note as ZERO_RESULTS.',
  ],
};

function say(lines) {
  (Array.isArray(lines) ? lines : [lines]).forEach((l) => console.log(l));
}

(async () => {
  console.log('\nEBUTECH routing check\n' + '='.repeat(60));

  const key = (process.env.GOOGLE_MAPS_API_KEY || '').trim();

  if (!key) {
    say([
      '',
      'GOOGLE_MAPS_API_KEY is NOT SET.',
      '',
      'This is not a failure — it is the documented degraded mode. Clients',
      'still get "on the way", "about 6 km away" and "set off 09:12", which',
      'are all true. They just never get minutes.',
      '',
      'To turn minutes on, see README.md → "Live ETA".',
      '',
    ]);
    process.exit(1);
  }

  // Never print the key. Enough to tell two keys apart in a screenshot, not
  // enough to use — this output ends up pasted into chats and issues.
  console.log(`\nKey present: ${key.slice(0, 6)}…${key.slice(-4)}  (${key.length} chars)`);
  console.log(`routingEnabled(): ${routingEnabled()}`);

  if (!/^AIza/.test(key)) {
    say([
      '',
      'WARNING: this does not look like a Google API key — those begin "AIza".',
      'An OAuth client ID (…apps.googleusercontent.com) is a different thing',
      'and will not work here. GOOGLE_CLIENT_ID is the variable for that one.',
    ]);
  }

  /* ── The raw call, so Google's own words reach you ─────────────────────── */
  const url = 'https://maps.googleapis.com/maps/api/directions/json'
    + `?origin=${WORKER.lat},${WORKER.lng}`
    + `&destination=${CLIENT.lat},${CLIENT.lng}`
    + '&mode=driving&departure_time=now'
    + `&key=${encodeURIComponent(key)}`;

  console.log('\nCalling the Directions API (Owerri, ~6 km)…');

  let body;
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(10000) });
    console.log(`HTTP ${res.status}`);
    body = await res.json();
  } catch (err) {
    say([
      '',
      `The request did not complete: ${err.message}`,
      'That is a network problem from THIS machine, not a verdict on the key.',
      'Behind a proxy or firewall, try again from somewhere with open egress.',
      '',
    ]);
    process.exit(1);
  }

  const status = body.status || '(no status)';
  console.log(`Google says: ${status}`);
  if (body.error_message) console.log(`Message: ${body.error_message}`);

  if (status !== 'OK') {
    say(['', ...(MEANING[status] || ['Unrecognised status. Google\'s message above is the best lead.']), '']);
    process.exit(1);
  }

  const leg = body.routes && body.routes[0] && body.routes[0].legs && body.routes[0].legs[0];
  const traffic = leg && leg.duration_in_traffic;
  console.log(`Route found: ${leg.distance && leg.distance.text} · ${leg.duration && leg.duration.text}`
    + (traffic ? ` · in traffic ${traffic.text}` : ''));

  if (!traffic) {
    say([
      '',
      'NOTE: no duration_in_traffic came back, so the ETA is free-flowing road',
      'time rather than the traffic-aware number. utils/routing.js already',
      'falls back to it, so this works — it is just less useful in Lagos.',
      'Traffic data needs departure_time (we send it) and a billing-enabled',
      'project; an unbilled project silently drops it.',
    ]);
  }

  /* ── Now the real code path ────────────────────────────────────────────── */
  console.log('\nRunning the real driveMinutes()…');
  const minutes = await driveMinutes(WORKER, CLIENT);

  if (minutes === null) {
    say([
      '',
      'driveMinutes() returned null even though the raw call succeeded.',
      'That points at utils/routing.js rather than at your key — its 4s',
      'timeout is the likeliest cause on a slow link.',
      '',
    ]);
    process.exit(1);
  }

  say([
    `driveMinutes() → ${minutes} min`,
    '',
    '='.repeat(60),
    'ALL GOOD. A client will read: "' + (minutes <= 5 ? 'Arriving shortly' : `About ${minutes} min away`) + '"',
    '',
    'Next: set GOOGLE_MAPS_API_KEY to this key in the Render dashboard',
    '(Environment → Add Environment Variable → Save). Render redeploys, and',
    'the next worker who taps "On my way" produces minutes instead of km.',
    '',
  ]);
})();
