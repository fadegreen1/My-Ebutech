// check-wallet-limits.js — the wallet's rate limiters, driven for real.
//
// WHY THIS EXISTS. A rate limiter is the one piece of middleware whose bug is
// invisible until it hits somebody: it either silently protects nothing, or it
// silently locks out honest people, and neither shows up in a screenshot or a
// code review. Two properties matter on this surface and both were wrong at
// some point:
//
//   1. IT IS KEYED BY ACCOUNT, NOT BY IP. EBUTECH's clients are in Nigeria, on
//      carriers that put thousands of subscribers behind a handful of NAT
//      addresses. IP-keyed, the twentieth MTN customer to open Add money in an
//      hour is told to come back later because nineteen strangers went first.
//      That is a bug nobody can reproduce and everybody blames on the network.
//
//   2. THE CARD RAIL HAS ITS OWN BUDGET. It shared the setup limiter, so
//      opening Add money and retrying a declining card drew down the same ten
//      calls an hour — and a client with a fussy card lost the ability to add
//      money at all, on an ordinary afternoon, for an hour.
//
// Driven against the REAL router, mounted on a bare express app with a stub
// `protectClient` and stub controllers. What is under test is the middleware
// order and the key — not Mongo, not Paystack — so nothing else is real. The
// engine's own rules are proven separately, against the real engine, in
// check-wallet.js.
//
// Run: node scripts/check-wallet-limits.js       (no stubs needed)

'use strict';

/* THE PILOT GATE (utils/ebupayAccess.js) sits in front of every wallet route,
   and a client off the list is refused before any throttle is consulted.
   This check measures the throttles, so its client is on the list. */
process.env.EBUPAY_ALLOWED_EMAILS = '*';

const path = require('path');
const Module = require('module');
const express = require('express');

const ROOT = path.join(__dirname, '..');

let failures = 0;
const ok = (m) => console.log(`  ok    ${m}`);
const bad = (m) => { console.log(`  FAIL  ${m}`); failures += 1; };
const check = (cond, good, ill) => (cond ? ok(good) : bad(ill));

/* ── Stub out everything the router pulls in except the limiters ───────────
 *
 * `require` is patched rather than the files being edited, so this runs
 * against the router EXACTLY as it ships. The alternative — a copy of the
 * route table in this file — is a copy that drifts, and a limiter check
 * asserting on a stale copy of the routes is worse than no check.
 *
 * `who` on the request is what a real protectClient sets as `req.client`; the
 * point of the whole exercise is that the limiter keys on it.
 */
const realResolve = Module._resolveFilename;
const CLIENT_ROUTES = require.resolve(path.join(ROOT, 'routes/clientRoutes.js'));

const passthrough = new Proxy({}, {
  get: () => (req, res) => res.json({ status: 'success', data: {} }),
});

const STUBS = {
  '../controllers/clientAuthController': passthrough,
  '../controllers/clientController': passthrough,
  '../controllers/jobMessageController': passthrough,
  '../controllers/notificationController': passthrough,
  '../controllers/walletController': passthrough,
  '../middleware/clientAuth': {
    // Whoever the header says. Two "accounts" from one address is the case
    // the IP-keyed version got wrong.
    protectClient: (req, res, next) => {
      const who = req.get('x-test-client');
      if (!who) return res.status(401).json({ status: 'fail' });
      req.client = { _id: who };
      next();
    },
  },
  '../middleware/avatarUpload': { uploadClientAvatar: (req, res, next) => next() },
};

Module._resolveFilename = function patched(request, parent, ...rest) {
  if (parent && parent.filename === CLIENT_ROUTES && STUBS[request]) {
    return `ebutech-stub:${request}`;
  }
  return realResolve.call(this, request, parent, ...rest);
};
const realLoad = Module._load;
Module._load = function patchedLoad(request, parent, ...rest) {
  if (request.startsWith('ebutech-stub:')) return STUBS[request.slice('ebutech-stub:'.length)];
  if (parent && parent.filename === CLIENT_ROUTES && STUBS[request]) return STUBS[request];
  return realLoad.call(this, request, parent, ...rest);
};

const router = require(path.join(ROOT, 'routes/clientRoutes.js'));

const app = express();
app.use(express.json());
app.use('/api/client', router);

/** POST once as `who`, and answer with the status. */
function post(server, urlPath, who) {
  const { port } = server.address();
  return fetch(`http://127.0.0.1:${port}${urlPath}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-test-client': who },
    body: '{}',
  }).then((r) => r.status);
}

/** POST `n` times in sequence and count how many were refused with 429. */
async function burst(server, urlPath, who, n) {
  let limited = 0;
  for (let i = 0; i < n; i += 1) {
    // Sequential on purpose: express-rate-limit counts on the way IN, and
    // twenty parallel requests can all pass the check before any increments.
    // eslint-disable-next-line no-await-in-loop
    if (await post(server, urlPath, who) === 429) limited += 1;
  }
  return limited;
}

(async () => {
  const server = app.listen(0);
  await new Promise((r) => server.once('listening', r));

  console.log('\n1. The PIN limiter is keyed by ACCOUNT, not by address');
  {
    /* Ada spends her whole budget. Everything here comes from one address —
       this process — so an IP-keyed limiter cannot tell her from Bola, and
       Bola's first request would be refused. */
    const adaLimited = await burst(server, '/api/client/wallet/pay', 'ada', 25);
    check(adaLimited > 0, `one account is limited after its own budget (${adaLimited} refused of 25)`,
      'nobody was ever limited — the PIN endpoint is unthrottled');

    const bolaFirst = await post(server, '/api/client/wallet/pay', 'bola');
    check(bolaFirst !== 429,
      'a second account from the same address is unaffected',
      'Bola was refused because Ada used her budget — the limiter is keyed by IP, '
      + 'and on a Nigerian carrier NAT that is thousands of strangers sharing one bucket');
  }

  console.log('\n2. The card rail has its own budget, not the setup one');
  {
    /* Chidi opens Add money a few times and then retries a declining card.
       Sharing one bucket, the tenth call of either kind killed both. */
    // TWELVE, not ten: `max: 10` ALLOWS the tenth and refuses the eleventh, so
    // a burst of exactly the budget proves nothing and reports the endpoint as
    // unthrottled. Overshoot, always.
    const setup = await burst(server, '/api/client/wallet/funding-account', 'chidi', 12);
    check(setup > 0, `funding-account is limited on its own (${setup} refused of 12)`,
      'funding-account is unthrottled — it calls Paystack twice per request');

    const topupAfter = await post(server, '/api/client/wallet/topup', 'chidi');
    check(topupAfter !== 429,
      'and spending it does not take the card rail down with it',
      'the card rail shares the setup budget — a client retrying a declining card '
      + 'loses the ability to add money at all for an hour');
  }

  console.log('\n3. And the two PIN routes share one budget, deliberately');
  {
    /* Setting a PIN and paying are the same secret. An attacker who has burnt
       their guesses on `pay` must not get a fresh twenty on `pin`. */
    await burst(server, '/api/client/wallet/pay', 'dele', 25);
    const pinAfter = await post(server, '/api/client/wallet/pin', 'dele');
    check(pinAfter === 429,
      'guesses spent on `pay` are not refreshed by moving to `pin`',
      'the two PIN endpoints have separate budgets — twenty guesses becomes forty '
      + 'by alternating between them');
  }

  console.log('\n4. Asking for a PIN reset link has its own, tighter budget');
  {
    /* ONE TAP IS ONE EMAIL. Everything else on this surface costs a database
       round trip; this costs a message in somebody's inbox, so it is the one
       wallet route where the budget is about not being a mail cannon. It must
       run out well before the others, and running it out must not cost the
       ability to spend the link that was already sent. */
    const forgot = await burst(server, '/api/client/wallet/pin/forgot', 'ngozi', 8);
    check(forgot > 0, `forgot is limited on its own (${forgot} refused of 8)`,
      'the reset-link endpoint is unthrottled — one loop in a client is a mailbox full '
      + 'of live links, and each one retires the last');

    const resetAfter = await post(server, '/api/client/wallet/pin/reset', 'ngozi');
    check(resetAfter !== 429,
      'and spending it does not take the reset endpoint down with it',
      'asking for links too often blocks SPENDING the link already in the inbox — '
      + 'the client is locked out of the fix for the problem they have');
  }

  console.log('\n5. Spending a reset link draws on the PIN budget');
  {
    /* The endpoint that SETS a PIN belongs in the same bucket as the endpoints
       that check one. The token cannot be guessed, but a route that writes a
       PIN and has no throttle of its own is a route waiting for the next
       weakness to arrive. */
    await burst(server, '/api/client/wallet/pay', 'emeka', 25);
    const resetAfter = await post(server, '/api/client/wallet/pin/reset', 'emeka');
    check(resetAfter === 429,
      'guesses spent on `pay` are not refreshed by moving to `pin/reset`',
      'pin/reset has a budget of its own — twenty guesses becomes forty by switching to it');
  }

  console.log('\n6. Every wallet route still needs a session');
  {
    const { port } = server.address();
    /* THE REAL METHOD FOR EACH. Asking every route with POST let the two GET
       ones answer 404 ("no such POST route"), which is not the same statement
       as "refused you" — and would keep passing if somebody made them public. */
    const ROUTES = [
      ['GET', 'wallet'],
      ['GET', 'wallet/entries'],
      ['POST', 'wallet/funding-account'],
      ['POST', 'wallet/topup'],
      ['POST', 'wallet/pin'],
      ['POST', 'wallet/pin/forgot'],
      ['POST', 'wallet/pin/reset'],
      ['POST', 'wallet/pay'],
    ];
    for (const [method, p] of ROUTES) {
      // No x-test-client header at all.
      // eslint-disable-next-line no-await-in-loop
      const res = await fetch(`http://127.0.0.1:${port}/api/client/${p}`, { method });
      check(res.status === 401,
        `${method} /${p} refuses an anonymous caller`,
        `${method} /${p} answered ${res.status} with no session — there is no anonymous wallet`);
    }
  }

  server.close();
  console.log(
    failures === 0
      ? '\nWallet limits OK — keyed by account so a carrier NAT cannot lock out\n'
        + 'strangers, the card rail has its own budget, PIN guesses cannot be\n'
        + 'refreshed by switching endpoint, and nothing is reachable signed out.\n'
      : `\n${failures} problem(s).\n`,
  );
  process.exit(failures === 0 ? 0 : 1);
})().catch((e) => { console.error(e); process.exit(1); });
