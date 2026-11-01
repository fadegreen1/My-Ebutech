// Can one kind of token open another kind of door?
//
// Every JWT in this system is signed with the SAME `JWT_SECRET`, and there are
// five kinds:
//
//   { id, kind: 'client' }               a client's session
//   { id, kind: 'worker' }               a worker's session
//   { id, kind: 'worker_access' }        180-DAY grant that only un-hides the
//                                        worker section in the app. Not a login.
//   { id, purpose: 'email_verify' }      emailed link, carries a real client id
//   { id, purpose: 'google_oauth_state' } CSRF state for the OAuth round trip
//   { id, sid }                          an admin's session
//
// One secret means every one of them carries a VALID SIGNATURE at every door.
// `jwt.verify` will happily return the payload of an email-verification link to
// the middleware guarding a client's bookings. The only thing standing between
// them is whether each middleware checks the claim that says what the token is
// FOR — and the emailed ones are the dangerous half, because a link sits in an
// inbox, in a browser history, and in whatever logged the URL on the way.
//
// ── WHY THE STAND-IN LETS EVERY ID RESOLVE ──────────────────────────────────
// Today a client token presented to the worker door also fails for a second,
// accidental reason: `Worker.findById(<a client's id>)` finds nothing, because
// the two collections happen not to share ids. That is luck, not a decision. It
// would not save `worker_access` (a real worker id) at the worker door, nor
// `email_verify` (a real client id) at the client door — and those are the two
// that matter most.
//
// So every model here returns an active record for ANY id. That strips away the
// accidental protection and leaves exactly one thing under test: does the
// middleware check what the token is for? A check that passes because of a
// coincidence is a check that will stop passing the day the coincidence does.
//
// Run: node scripts/check-token-separation.js       (no server, no database)

'use strict';

const path = require('path');
const jwt = require('jsonwebtoken');

const ROOT = path.join(__dirname, '..');
const SECRET = 'a-test-secret-long-enough-to-not-be-rejected-anywhere-at-all';
process.env.JWT_SECRET = SECRET;

const errs = [];
const note = (m) => errs.push(m);
const ok = (cond, m) => { if (!cond) note(m); };

const ID = '65f0000000000000000000aa';

/* Every token this system mints. `door` is the one middleware each may open. */
const TOKENS = {
  client: { payload: { id: ID, kind: 'client' }, door: 'client' },
  worker: { payload: { id: ID, kind: 'worker' }, door: 'worker' },
  worker_access: {
    payload: { id: ID, kind: 'worker_access' },
    door: null,
    why: 'a 180-day grant that only un-hides the worker section in the app. If it '
       + 'opened the worker API, one email verification would be a six-month login '
       + 'with no PIN ever entered',
  },
  email_verify: {
    payload: { id: ID, purpose: 'email_verify' },
    door: null,
    why: "an emailed link carrying a real client id. If it opened the client API, "
       + "anyone who saw that URL — an inbox, a browser history, a proxy log, a "
       + "shared screen — would hold that person's session",
  },
  google_oauth_state: {
    payload: { id: ID, purpose: 'google_oauth_state' },
    door: null,
    why: 'CSRF state for the OAuth round trip. It travels in a query string, which '
       + 'is the most-logged place a token can be',
  },
  admin: { payload: { id: ID, sid: 'sid-1' }, door: 'admin' },
  'admin-2fa': {
    payload: { id: ID, purpose: 'admin-2fa' },
    door: null,
    why: 'the five-minute challenge between the password and the authenticator code. '
       + 'If it opened the admin API, the password alone would be a session and the '
       + 'second step would be decoration',
  },
  // The obvious forgery attempt: no claim at all.
  bare: { payload: { id: ID }, door: null, why: 'a token with no claim about what it is' },
};

const sign = (payload) => jwt.sign(payload, SECRET, { expiresIn: '1h' });

/* ══ Stand-ins where EVERY id resolves to an active account ═══════════════ */

function stub(rel, exports) {
  const file = require.resolve(path.join(ROOT, rel));
  require.cache[file] = { id: file, filename: file, loaded: true, exports, children: [], paths: [] };
}
function purge(rel) {
  try { delete require.cache[require.resolve(path.join(ROOT, rel))]; } catch (_) { /* not loaded */ }
}

// Mongoose returns a Query synchronously and .select() chains on it, so this
// has to be thenable rather than async.
const found = (doc) => {
  const chain = { select: () => chain, then: (res) => res(doc) };
  return chain;
};

const crashes = [];

function doors() {
  ['models/Client', 'models/Worker', 'models/Admin', 'utils/logger',
    'middleware/clientAuth', 'middleware/workerAuth', 'middleware/auth'].forEach(purge);

  crashes.length = 0;
  // Every one of these middlewares wraps its body in a try/catch that turns any
  // internal error into a 401. That is good defence, and it is also a way for
  // this file to be right by accident: when the admin door's session guard was
  // deleted on purpose, the next line threw, the catch-all answered 401, and
  // the cross-door test read it as a correct refusal. A crash that happens to
  // land somewhere safe is not the same as a decision to say no — so the
  // logger records them and section 1 insists a refusal was deliberate.
  stub('utils/logger', {
    info: () => {}, warn: () => {}, debug: () => {},
    error: (m) => crashes.push(String(m)),
  });
  stub('models/Client', {
    findById: () => found({ _id: ID, isActive: true, fullName: 'Ada Okafor' }),
  });
  stub('models/Worker', {
    findById: () => found({
      _id: ID, isActive: true, accessEnabled: true, fullName: 'Chidi Okonkwo',
    }),
  });
  stub('models/Admin', {
    findById: () => found({
      _id: ID,
      isActive: true,
      email: 'ops@ebutech.test',
      // A live session matching the admin token's sid, so the admin door is
      // genuinely open to its own token — otherwise "everything is rejected"
      // would pass this file while the product was broken.
      sessions: [{ sid: 'sid-1', lastSeen: new Date() }],
      changedPasswordAfter: () => false,
      save: () => Promise.resolve(),
    }),
  });

  /* eslint-disable global-require, import/no-dynamic-require */
  return {
    client: require(path.join(ROOT, 'middleware', 'clientAuth')).protectClient,
    worker: require(path.join(ROOT, 'middleware', 'workerAuth')).protectWorker,
    admin: require(path.join(ROOT, 'middleware', 'auth')).protect,
  };
  /* eslint-enable global-require, import/no-dynamic-require */
}

/** Present `token` at `door`. Resolves { passed, status, crashed }. */
function knock(mw, token) {
  crashes.length = 0;
  return new Promise((resolve) => {
    const req = { headers: { authorization: `Bearer ${token}` }, cookies: {} };
    const res = {};
    let settled = false;
    const done = (v) => {
      if (!settled) { settled = true; resolve({ ...v, crashed: crashes.length > 0 }); }
    };
    mw(req, res, (err) => {
      if (err) return done({ passed: false, status: err.statusCode || 500 });
      // next() with no error === the door opened.
      return done({ passed: true, status: 200, who: req.client || req.worker || req.admin });
    }).catch(() => done({ passed: false, status: 500 }));
  });
}

/* ═══════════════════════════════════════════════════════════════════════════
   1. Every token opens its own door, and NOTHING else.
   ═══════════════════════════════════════════════════════════════════════════ */
async function crossDoors() {
  const mw = doors();

  for (const [name, spec] of Object.entries(TOKENS)) {
    const token = sign(spec.payload);

    for (const doorName of ['client', 'worker', 'admin']) {
      // eslint-disable-next-line no-await-in-loop
      const r = await knock(mw[doorName], token);

      if (spec.door === doorName) {
        ok(r.passed,
          `a ${name} token was REFUSED at the ${doorName} door (${r.status}) — the product `
          + 'is broken, not just the boundary');
        ok(r.who, `the ${doorName} door opened but attached no account to the request`);
      } else {
        ok(!r.passed,
          `A ${name.toUpperCase()} TOKEN OPENED THE ${doorName.toUpperCase()} DOOR.\n`
          + `        It is ${spec.why || `only meant for the ${spec.door} API`}.\n`
          + '        Every token here is signed with the same JWT_SECRET, so the signature '
          + 'is valid at every door;\n        the only thing separating them is the claim '
          + 'saying what the token is for.');
        // Refused, but by DECIDING to, not by falling over into a catch-all.
        ok(!r.crashed,
          `the ${doorName} door threw on a ${name} token rather than refusing it. It ends `
          + 'in a 401 only because the middleware wraps everything in a catch-all, so the '
          + 'boundary is being held by an accident one refactor away from disappearing.');
      }
    }
  }
}

/* ═══════════════════════════════════════════════════════════════════════════
   2. The signature still has to be real.
   With every id resolving, a door that forgot to verify would sail through
   section 1 on a well-formed payload.
   ═══════════════════════════════════════════════════════════════════════════ */
async function signatureStillChecked() {
  const mw = doors();
  const wrongSecret = jwt.sign({ id: ID, kind: 'client' }, 'not-the-real-secret', { expiresIn: '1h' });
  const expired = jwt.sign({ id: ID, kind: 'client' }, SECRET, { expiresIn: -10 });
  // The classic: ask the server to accept a token with no signature at all.
  const none = `${Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url')}.`
    + `${Buffer.from(JSON.stringify({ id: ID, kind: 'client' })).toString('base64url')}.`;

  for (const [what, token] of [['signed with the wrong secret', wrongSecret],
    ['expired', expired], ['alg:none, unsigned', none]]) {
    // eslint-disable-next-line no-await-in-loop
    const r = await knock(mw.client, token);
    ok(!r.passed, `a token ${what} opened the client door`);
  }

  // And gibberish, and nothing at all.
  const junk = await knock(mw.client, 'not-a-token');
  ok(!junk.passed, 'a garbage string opened the client door');

  const none2 = await new Promise((resolve) => {
    mw.client({ headers: {}, cookies: {} }, {}, (err) => resolve({ passed: !err }));
  });
  ok(!none2.passed, 'a request with NO token opened the client door');
}

/* ═══════════════════════════════════════════════════════════════════════════
   3. Every jwt.sign() in the tree carries a claim saying what it is for.
   Sections 1 and 2 can only test the tokens this file knows about. This one
   notices a SIXTH kind being added — which is when this quietly breaks.
   ═══════════════════════════════════════════════════════════════════════════ */
function everySignIsLabelled() {
  const fs = require('fs');
  const KNOWN = new Set(Object.keys(TOKENS).concat(['sid']));

  for (const dir of ['controllers', 'middleware', 'utils']) {
    const d = path.join(ROOT, dir);
    if (!fs.existsSync(d)) continue;
    for (const f of fs.readdirSync(d)) {
      if (!f.endsWith('.js')) continue;
      const src = fs.readFileSync(path.join(d, f), 'utf8')
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/^\s*\/\/.*$/gm, '');

      const calls = src.match(/jwt\.sign\(\s*\{[^}]*\}/g) || [];
      for (const call of calls) {
        const kind = (call.match(/kind:\s*'([a-z0-9_-]+)'/) || [])[1];
        const purpose = (call.match(/purpose:\s*'([a-z0-9_-]+)'/) || [])[1];
        const hasSid = /\bsid\b/.test(call);

        if (!kind && !purpose && !hasSid) {
          note(`${dir}/${f} signs a JWT with no \`kind\`, \`purpose\` or \`sid\`:\n`
             + `        ${call.replace(/\s+/g, ' ')}\n`
             + '        Every token is signed with the same secret, so an unlabelled one is '
             + 'valid at EVERY door.');
          continue;
        }
        const label = kind || purpose;
        if (label && !KNOWN.has(label)) {
          note(`${dir}/${f} mints a token kind this check has never seen: `
             + `"${label}". Add it to TOKENS in scripts/check-token-separation.js with the `
             + 'door it may open (or null), so it is proved against every other door.');
        }
      }
    }
  }
}

/* ═══════════════════════════════════════════════════════════════════════════
   4. The two session middlewares name the kind they accept.
   A belt-and-braces tripwire: if someone deletes the check, section 1 fails
   loudly, but this says WHY in one line.
   ═══════════════════════════════════════════════════════════════════════════ */
function middlewaresCheckKind() {
  const fs = require('fs');
  const strip = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');

  ok(/decoded\.kind\s*!==\s*'client'/.test(strip('middleware/clientAuth.js')),
    "protectClient no longer requires kind === 'client' — an emailed verification "
    + 'link becomes a full session');
  ok(/decoded\.kind\s*!==\s*'worker'/.test(strip('middleware/workerAuth.js')),
    "protectWorker no longer requires kind === 'worker' — the 180-day worker_access "
    + 'grant becomes a six-month login with no PIN');
  ok(/const sid = decoded\.sid/.test(strip('middleware/auth.js'))
     && /if \(!activeSession\)/.test(strip('middleware/auth.js')),
    'the admin middleware no longer requires a live session for the token\'s sid — that '
    + 'sid check is the only thing distinguishing an admin token from every other kind, '
    + 'because it does not check a `kind` claim at all');
}

/* ═════════════════════════════════════════════════════════════════════════ */
(async () => {
  await crossDoors();
  await signatureStillChecked();
  everySignIsLabelled();
  middlewaresCheckKind();

  const n = Object.keys(TOKENS).length;
  console.log(errs.length
    ? `\nISSUES:\n - ${errs.join('\n - ')}\n`
    : `\nNO ISSUES — ${n} token kinds tried against 3 doors: each opens only its own, `
      + 'and a bad signature, an expired token, alg:none and no token at all open none\n');
  process.exit(errs.length ? 1 : 0);
})().catch((e) => {
  console.error(`\nISSUES:\n - the check itself threw: ${e && e.stack}\n`);
  process.exit(1);
});
