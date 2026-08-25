// Live ETA, phase A: is the arithmetic right, and does a coordinate ever leak?
//
// Two questions, and the second is the one that matters.
//
//   1. Does the estimate degrade honestly? No key → distance. Provider down →
//      distance. Nothing known → the set-off time. And NEVER a straight line
//      dressed up as a number of minutes.
//
//   2. Does a coordinate reach anyone it should not? The client's position and
//      the worker's position are each stored on the booking, and there are four
//      ways out of this system — the tracker, the account, the worker's job
//      view and the email. A coordinate must appear in none of them.
//
// Run: node scripts/check-eta.js     (no server, no database — pure functions)

'use strict';

const path = require('path');
const geo = require(path.join(__dirname, '..', 'utils', 'geo'));
const { estimate, travelLine, travelView } = require(path.join(__dirname, '..', 'utils', 'travelEstimate'));

const errs = [];
const note = (m) => errs.push(m);
const ok = (cond, m) => { if (!cond) note(m); };

/* Two real points in Owerri, about 6 km apart. */
const CLIENT = { lat: 5.4836, lng: 7.0333 };
const WORKER = { lat: 5.5290, lng: 7.0180 };

(async () => {
  /* ══ 1. geo ═══════════════════════════════════════════════════════════════ */
  const km = geo.distanceKm(WORKER, CLIENT);
  ok(km !== null, 'distanceKm returned null for two valid points');
  ok(km > 4 && km < 8, `two points ~5km apart measured ${km} km`);
  ok(geo.distanceKm(CLIENT, CLIENT) === 0, 'a point is not zero km from itself');

  // The trap this guards: an uninitialised variable is (0,0), which is a real
  // place in the Gulf of Guinea. Treated as valid, every such booking gets an
  // ETA measured to the Atlantic.
  ok(geo.distanceKm({ lat: 0, lng: 0 }, CLIENT) === null, '(0,0) was accepted as a location');
  ok(geo.distanceKm(null, CLIENT) === null, 'null was accepted as a location');
  ok(geo.distanceKm({ lat: 'abc', lng: 7 }, CLIENT) === null, 'a string was accepted as a latitude');
  ok(geo.distanceKm({ lat: 91, lng: 7 }, CLIENT) === null, 'latitude 91 was accepted');

  // Coordinates arrive as strings from a form, and a bad pair must be dropped
  // rather than rejected — nobody should fail to book a plumber over a GPS.
  const read = geo.readPoint({ atAddressLat: '5.4836', atAddressLng: '7.0333' }, 'atAddressLat', 'atAddressLng');
  ok(read && read.lat === 5.4836, 'readPoint did not parse string coordinates');
  ok(geo.readPoint({ atAddressLat: 'x', atAddressLng: 'y' }, 'atAddressLat', 'atAddressLng') === null,
    'readPoint returned something for nonsense input');
  ok(geo.readPoint({}) === null, 'readPoint returned something for an empty body');

  /* ══ 2. estimate: it degrades, and it degrades honestly ═══════════════════ */
  const hadKey = process.env.GOOGLE_MAPS_API_KEY;
  delete process.env.GOOGLE_MAPS_API_KEY;

  const noKey = await estimate(WORKER, CLIENT);
  ok(noKey.distanceKm !== null, 'with no routing key there is still no distance — the floor is broken');
  ok(noKey.etaMinutes === null, 'a MINUTE COUNT was produced with no routing provider — '
    + 'that number can only have been invented from a straight line');
  ok(noKey.etaSource === 'straight-line', `etaSource is "${noKey.etaSource}", expected straight-line`);

  const nothing = await estimate(null, CLIENT);
  ok(nothing.distanceKm === null && nothing.etaMinutes === null,
    'an estimate was produced with only one end known');

  const remote = await estimate(WORKER, null);
  ok(remote.distanceKm === null, 'an estimate was produced with no destination');

  /* ══ 3. travelLine: the words a client reads ══════════════════════════════ */
  ok(travelLine(null) === null, 'a line was produced for a journey that has not started');
  ok(travelLine({}) === null, 'a line was produced with no startedAt');

  const started = { startedAt: new Date() };
  ok(travelLine(started) === 'On the way',
    `a journey with nothing measured reads "${travelLine(started)}"`);

  const far = travelLine({ ...started, distanceKm: 6.2 });
  ok(/about 6 km/i.test(far), `6.2 km reads "${far}"`);
  // THE RULE THIS FILE EXISTS FOR. A distance-only estimate must never turn
  // into a time. 6 km straight-line is not 12 minutes in Lagos, and a client
  // who plans around an invented number blames the worker at their gate.
  ok(!/min/i.test(far), `a distance-only estimate produced a TIME: "${far}"`);

  const near = travelLine({ ...started, distanceKm: 0.4 });
  ok(/under 1 km/i.test(near), `400m reads "${near}"`);

  const routed = travelLine({ ...started, distanceKm: 6.2, etaMinutes: 18, etaSource: 'google' });
  ok(/18 min/.test(routed), `a routed 18-minute journey reads "${routed}"`);

  // Under five minutes a number is worse than a phrase: it invites someone to
  // stand at the door watching a countdown that traffic will break.
  const soon = travelLine({ ...started, etaMinutes: 3, etaSource: 'google' });
  ok(!/3 min/.test(soon), `a 3-minute ETA reads "${soon}" — a countdown that traffic will break`);
  ok(/shortly/i.test(soon), `a 3-minute ETA reads "${soon}"`);

  /* ══ 4. travelView: THE LEAK CHECK ════════════════════════════════════════ */
  // This is what actually leaves the server. If a coordinate is anywhere in
  // here, then a client can watch where a worker is — which the worker never
  // agreed to — and a worker can find a client's home from a tracking code.
  const stored = {
    startedAt: new Date(),
    from: { lat: WORKER.lat, lng: WORKER.lng, at: new Date() },
    distanceKm: 6.2,
    etaMinutes: 18,
    etaSource: 'google',
    updatedAt: new Date(),
  };
  const view = travelView(stored);
  const json = JSON.stringify(view);

  ok(!('from' in view), 'travelView carries `from` — THE WORKER\'S POSITION LEAVES THE SERVER');
  for (const n of [WORKER.lat, WORKER.lng, CLIENT.lat, CLIENT.lng]) {
    ok(json.indexOf(String(n)) === -1,
      `the coordinate ${n} appears in what is sent to the client: ${json}`);
  }
  ok(view.line === 'About 18 min away', `the view's line is "${view.line}"`);
  ok(view.source === 'google', 'the view does not say how the number was arrived at');
  ok(travelView(null) === null, 'travelView invented a journey from nothing');

  /* ══ 5. The same check against the real response builders ═════════════════ */
  // travelView() being clean is not enough — a controller could put the raw
  // subdocument somewhere else on the same response. These are the two places
  // that build one.
  const wj = require(path.join(__dirname, '..', 'controllers', 'workerJobController'));
  const fakeJob = {
    _id: 'x', trackingCode: 'EBU-TEST', stage: 'en_route', status: 'in-progress',
    name: 'A Client', phone: '08000000000',
    address: '12 Somewhere Road',
    clientLocation: { lat: CLIENT.lat, lng: CLIENT.lng, source: 'app', capturedAt: new Date() },
    travel: stored,
    stageTimes: {},
  };
  // jobView is not exported (it is internal), so drive it the way the route
  // does — through the exported view the worker actually receives.
  const workerSees = JSON.stringify(wj.__jobView ? wj.__jobView(fakeJob) : {});
  if (!wj.__jobView) {
    note('workerJobController does not expose jobView for testing — '
       + 'add `exports.__jobView = jobView` so this leak can be checked');
  } else {
    for (const n of [CLIENT.lat, CLIENT.lng, WORKER.lat, WORKER.lng]) {
      ok(workerSees.indexOf(String(n)) === -1,
        `the coordinate ${n} is in what the WORKER receives: ${workerSees.slice(0, 300)}`);
    }
    ok(/About 18 min away/.test(workerSees),
      'the worker is not shown the line their client is reading');
    ok(/12 Somewhere Road/.test(workerSees),
      'the worker lost the street address — that is what they navigate by');
  }

  /* ══ 6. A refresh must never make the client know LESS ═══════════════════ */
  // The bug this catches: PATCH /jobs/:id/position is callable with no body, or
  // by a worker whose GPS has stopped answering mid-drive. If that path
  // recomputes from nothing, a client watching "About 18 min away" is silently
  // demoted to "On the way" — the app looks like it lost track of the worker at
  // the exact moment the client cares most.
  //
  // Driven through the real controller, not a re-implementation of it.
  const startedAt = new Date(Date.now() - 6 * 60000);
  const goodJob = {
    trackingCode: 'EBU-TEST',
    clientLocation: { lat: CLIENT.lat, lng: CLIENT.lng },
    travel: { startedAt, from: { ...WORKER, at: startedAt }, distanceKm: 6.2,
              etaMinutes: 18, etaSource: 'google', updatedAt: startedAt },
  };
  await wj.__recordTravel(goodJob, { body: {} });
  ok(goodJob.travel.distanceKm === 6.2,
    `a refresh with no position wiped the estimate (distanceKm is now ${goodJob.travel.distanceKm}) `
    + '— the client is demoted from "18 min away" to "On the way" for no reason');
  ok(String(goodJob.travel.startedAt) === String(startedAt),
    'a refresh moved the set-off time — it is the one fact that must not change');

  // A client who never shared a location: same rule, nothing to measure ever.
  const noClient = { trackingCode: 'EBU-TEST', clientLocation: null, travel: null };
  await wj.__recordTravel(noClient, { body: { latitude: WORKER.lat, longitude: WORKER.lng } },
    { startedAt: new Date() });
  ok(noClient.travel && noClient.travel.startedAt,
    'a journey with no client coordinates recorded no start time — the client loses "set off 09:12" too');
  ok(noClient.travel.distanceKm == null, 'a distance was invented with no destination');

  // And the happy path still writes a real measurement.
  const fresh = { trackingCode: 'EBU-TEST', clientLocation: { lat: CLIENT.lat, lng: CLIENT.lng }, travel: null };
  await wj.__recordTravel(fresh, { body: { latitude: WORKER.lat, longitude: WORKER.lng } },
    { startedAt: new Date() });
  ok(fresh.travel.distanceKm > 4 && fresh.travel.distanceKm < 8,
    `setting off measured ${fresh.travel.distanceKm} km`);
  ok(fresh.travel.from && fresh.travel.from.lat === WORKER.lat,
    'the worker position was not stored for the next refresh to compare against');

  if (hadKey) process.env.GOOGLE_MAPS_API_KEY = hadKey;

  console.log(errs.length ? '\nISSUES:\n - ' + errs.join('\n - ') + '\n'
                          : '\nNO ISSUES — the estimate degrades honestly and no coordinate leaves\n');
  process.exit(errs.length ? 1 : 0);
})();
