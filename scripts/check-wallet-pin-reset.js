// check-wallet-pin-reset.js — the "I forgot my EBUPAY PIN" route.
//
// WHY THIS IS ITS OWN CHECK. The engine's rules (one use, half an hour, one
// wallet, hash only) are proven against the real engine in check-wallet.js
// section 10. What is proven HERE is everything the engine cannot see, and it
// is where this class of feature usually goes wrong:
//
//   1. THE ANSWER NEVER SAYS WHETHER THERE IS A PIN. A wallet with no PIN and
//      a wallet whose owner forgot theirs must answer identically. The
//      alternative tells anybody holding an unlocked phone whether there is a
//      PIN worth attacking, and tells anybody with a stolen session which
//      accounts have money behind a lock.
//
//   2. IT DOES NOT WAIT FOR THE MAIL SERVER. This is the exact shape of the
//      worker setup-link bug: an awaited send on an SMTP path that tries 587,
//      times out, tries 465, times out — so the route is as slow as the worst
//      thing the provider is doing, the browser gives up, the client taps
//      again, and every retry retires the link the last one sent.
//
//   3. THE TOKEN RIDES IN THE FRAGMENT. `#/payment-pin/<token>` and never
//      `/payment-pin/<token>` or `?token=`. Browsers do not send a fragment to
//      a server, so the one string that opens a wallet stays out of access
//      logs, proxy logs and Referer headers. A path or a query puts it in all
//      three, on every hop between the client and us.
//
//   4. THE URL IS BUILT FROM siteConfig (rule 1) — never a literal.
//
//   5. A DEAD LINK SAYS SO IN A CODE, not only in English. The UI takes
//      somebody off the keypad on `RESET_LINK_DEAD` rather than leaving them
//      typing into a pad that can never succeed, and matching that on the
//      sentence means a reworded message silently changes what the UI does.
//
// Driven against the REAL controller with the engine, the models and the mail
// provider stubbed. The mail provider is deliberately SLOW, because that is
// the condition the second property is about.
//
// Run: node scripts/check-wallet-pin-reset.js       (no stubs needed)

'use strict';

const path = require('path');
const Module = require('module');
const express = require('express');

const ROOT = path.join(__dirname, '..');

let failures = 0;
const ok = (m) => console.log(`  ok    ${m}`);
const bad = (m) => { console.log(`  FAIL  ${m}`); failures += 1; };
const check = (cond, good, ill) => (cond ? ok(good) : bad(ill));

/* ── The world ────────────────────────────────────────────────────────────
 *
 * Two clients: one whose wallet has a PIN, one whose wallet does not. Both are
 * signed in. What separates them must not be visible in the answer.
 */
const MAIL_DELAY_MS = 3000;
const sent = [];

const wallets = {
  ada: { _id: 'w-ada', pinSetAt: new Date(), balanceKobo: 250000 },
  bola: { _id: 'w-bola', pinSetAt: null, balanceKobo: 0 },
};
const clients = {
  ada: { _id: 'c-ada', fullName: 'Ada Umeh', email: 'ada@example.com' },
  bola: { _id: 'c-bola', fullName: 'Bola Ade', email: 'bola@example.com' },
  // Signed in, no address on the account. Still must not answer differently.
  chidi: { _id: 'c-chidi', fullName: 'Chidi O', email: '' },
};
const walletFor = (clientId) => (clientId === 'c-ada' ? wallets.ada : wallets.bola);

let minted = 0;
const engineStub = {
  koboToNaira: (k) => (k || 0) / 100,
  getOrCreateWallet: async (clientId) => walletFor(String(clientId)),
  startPinReset: async () => {
    minted += 1;
    return { token: `tok${minted}${'a'.repeat(58)}`, expiresInMinutes: 30 };
  },
  resetPinWithToken: async (walletId, token) => ({ ok: /^tok1/.test(String(token || '')) }),
  setPin: async () => {},
  verifyPin: async () => ({ ok: true }),
  debit: async () => ({ ok: false }),
  credit: async () => ({ ok: false }),
  PIN_RESET_TTL_MS: 30 * 60 * 1000,
};

const WalletModel = { findById: async (id) => (String(id) === 'w-ada' ? wallets.ada : wallets.bola) };

/* Patch `require` so the controller gets these. The controller itself is
   loaded UNCHANGED — a copy of it in this file is a copy that drifts. */
const WALLET_CTRL = require.resolve(path.join(ROOT, 'controllers/walletController.js'));
/* The controller no longer calls the mail module itself: the send goes through
   the notification policy table (utils/clientNotify.js, where the PIN reset is
   marked exempt). So the SAME slow provider is handed to that module too, or
   the check would be timing a mail module that is switched off. */
const CLIENT_NOTIFY = require.resolve(path.join(ROOT, 'utils/clientNotify.js'));
const STUBS = {
  [WALLET_CTRL]: {
    '../utils/wallet': engineStub,
    '../models/Wallet': WalletModel,
    '../models/WalletEntry': { find: () => ({ sort: () => ({ limit: () => ({ lean: async () => [] }) }) }) },
    '../models/ContactInquiry': { findOne: async () => null },
    '../utils/paystack': { enabled: () => false },
    '../utils/logger': { info() {}, warn() {}, error() {}, debug() {} },
    './paymentController': { settleJobAsPaid: async () => {} },
    '../utils/email': {
      emailEnabled: () => true,
      // THE SLOW PROVIDER. Property 2 is measured against exactly this.
      sendClientWalletPinResetEmail: (args) => new Promise((resolve) => {
        setTimeout(() => { sent.push(args); resolve({}); }, MAIL_DELAY_MS);
      }),
    },
  },
};
STUBS[CLIENT_NOTIFY] = {
  './email': STUBS[WALLET_CTRL]['../utils/email'],
  './logger': STUBS[WALLET_CTRL]['../utils/logger'],
};

const realResolve = Module._resolveFilename;
const realLoad = Module._load;
Module._resolveFilename = function patched(request, parent, ...rest) {
  const p = parent && parent.filename;
  if (p && STUBS[p] && STUBS[p][request]) return `pinreset-stub:${p}::${request}`;
  return realResolve.call(this, request, parent, ...rest);
};
Module._load = function patchedLoad(request, parent, ...rest) {
  if (typeof request === 'string' && request.startsWith('pinreset-stub:')) {
    const [p, r] = request.slice('pinreset-stub:'.length).split('::');
    return STUBS[p][r];
  }
  const p = parent && parent.filename;
  if (p && STUBS[p] && STUBS[p][request]) return STUBS[p][request];
  return realLoad.call(this, request, parent, ...rest);
};

const wallet = require(path.join(ROOT, 'controllers/walletController.js'));
const siteConfig = require(path.join(ROOT, 'utils/siteConfig.js'));

const app = express();
app.use(express.json());
// A stub session, exactly the shape protectClient sets.
app.use((req, res, next) => {
  const who = req.get('x-test-client');
  if (!who || !clients[who]) return res.status(401).json({ status: 'fail' });
  req.client = clients[who];
  next();
});
app.post('/wallet/pin/forgot', wallet.forgotPin);
app.post('/wallet/pin/reset', wallet.resetPin);
// eslint-disable-next-line no-unused-vars
app.use((err, req, res, _next) => {
  res.status(err.statusCode || 500).json({ status: 'fail', message: err.message });
});

let server;
async function post(p, who, body) {
  const { port } = server.address();
  const res = await fetch(`http://127.0.0.1:${port}${p}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-test-client': who },
    body: JSON.stringify(body || {}),
  });
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch (e) { /* not json */ }
  return { status: res.status, body: json };
}

(async () => {
  server = app.listen(0);
  await new Promise((r) => server.once('listening', r));

  console.log('\n1. Asking for a link does not wait for the mail server');
  {
    const before = sent.length;
    const t0 = Date.now();
    const res = await post('/wallet/pin/forgot', 'ada');
    const took = Date.now() - t0;

    check(res.status === 200, 'the route answers 200',
      `the route answered ${res.status} ${JSON.stringify(res.body)}`);
    check(took < MAIL_DELAY_MS - 500,
      `it answered in ${took}ms while the mail provider took ${MAIL_DELAY_MS}ms`,
      `it took ${took}ms, which is the mail provider's time — the send is awaited, so a slow `
      + 'SMTP hop makes this route look broken and every retry retires the last live link');
    check(sent.length === before,
      'and the email had not been sent when the answer arrived, which is the point',
      'the email was already sent — the harness is not measuring what it claims to');

    // Let the provider finish, then read what it was given.
    await new Promise((r) => setTimeout(r, MAIL_DELAY_MS + 200));
    check(sent.length === before + 1, 'the email does go out, a moment later',
      'the email never went out at all');
  }

  console.log('\n2. The token rides in the fragment, never in the path or the query');
  {
    const url = String((sent[sent.length - 1] || {}).resetUrl || '');
    const hash = url.indexOf('#');
    const token = String((sent[sent.length - 1] || {}).resetUrl || '').split('/').pop();

    check(hash !== -1, `the link has a fragment (${url})`,
      `the link has no fragment at all: ${url}`);
    check(hash !== -1 && url.slice(hash).indexOf(token) !== -1,
      'and the token is inside it',
      `the token is not in the fragment: ${url}`);
    check(hash !== -1 && url.slice(0, hash).indexOf(token) === -1,
      'and nowhere before it — a browser never sends this to a server, so the one string '
      + 'that opens a wallet stays out of access logs and Referer headers',
      `the token appears BEFORE the '#' in ${url} — it will be logged by every hop between `
      + 'the client and us');
    check(!/[?&]token=/.test(url), 'and not in a query parameter either',
      `the token is in the query string: ${url}`);

    /* Rule 1. The account path is siteConfig's to decide; a literal here is a
       link that dead-ends the day the path is renamed, fixable only by a
       release. */
    check(url.indexOf(siteConfig.LINKS.account) !== -1,
      `the path comes from siteConfig.LINKS.account (${siteConfig.LINKS.account})`,
      `the link does not use siteConfig.LINKS.account: ${url}`);
    check(/#\/payment-pin\//.test(url),
      'and it points at the PIN keypad, which is the only screen that can spend it',
      `the link does not point at #/payment-pin/: ${url}`);
  }

  console.log('\n3. The answer never says whether there is a PIN');
  {
    const withPin = await post('/wallet/pin/forgot', 'ada');
    const noPin = await post('/wallet/pin/forgot', 'bola');
    const noEmail = await post('/wallet/pin/forgot', 'chidi');

    check(withPin.status === noPin.status && withPin.status === noEmail.status,
      `all three answer the same status (${withPin.status})`,
      `a wallet with a PIN answered ${withPin.status}, one without ${noPin.status}, one with no `
      + `address ${noEmail.status} — the difference alone says which accounts have a PIN`);
    check(JSON.stringify(withPin.body) === JSON.stringify(noPin.body),
      'and the same body, word for word, with a PIN and without',
      `the bodies differ: ${JSON.stringify(withPin.body)} vs ${JSON.stringify(noPin.body)}`);
    check(JSON.stringify(withPin.body) === JSON.stringify(noEmail.body),
      'and the same again for an account with no email on it',
      `an account with no address answered differently: ${JSON.stringify(noEmail.body)}`);
    check(!/\bno\b|\bnot\b|\bnever\b/i.test((withPin.body || {}).message || ''),
      'and the message does not describe a state at all, it describes what was done',
      `the message reads like a verdict: ${JSON.stringify((withPin.body || {}).message)}`);
  }

  console.log('\n4. A dead link is refused, with a code the UI can act on');
  {
    const dead = await post('/wallet/pin/reset', 'ada', { token: 'x'.repeat(64), pin: '7284' });
    check(dead.status === 400, 'an expired or spent token is refused',
      `a dead token answered ${dead.status}`);
    check((dead.body || {}).code === 'RESET_LINK_DEAD',
      'and says so in a code, not only in English — the UI takes somebody OFF the keypad '
      + 'on this, and matching the sentence would break the moment it is reworded',
      `the refusal carries no RESET_LINK_DEAD code: ${JSON.stringify(dead.body)}`);
    /* NOT A 401. Any 401 here signs the client out of their whole account, on
       both surfaces — the same bug a wrong payment PIN had. */
    check(dead.status !== 401,
      'and it is not a 401, which both clients read as an expired session',
      'a dead reset link answers 401, so trying an old link signs the client out of the '
      + 'account they need in order to ask for a new one');

    const good = await post('/wallet/pin/reset', 'ada', { token: `tok1${'a'.repeat(58)}`, pin: '7284' });
    check(good.status === 200, 'and a live token sets the PIN',
      `a live token answered ${good.status} ${JSON.stringify(good.body)}`);
    check(!JSON.stringify(good.body || {}).includes('pinHash'),
      'without putting a hash on the wire',
      'the response carries the PIN hash');
  }

  server.close();
  console.log(
    failures === 0
      ? '\nEBUPAY PIN reset OK — the route answers without the mail server, the\n'
        + 'token never leaves the fragment, the answer is the same with a PIN and\n'
        + 'without, and a dead link says so in a code rather than by signing\n'
        + 'somebody out.\n'
      : `\n${failures} problem(s). Do not ship this.\n`,
  );
  process.exit(failures === 0 ? 0 : 1);
})().catch((e) => { console.error(e); process.exit(1); });
