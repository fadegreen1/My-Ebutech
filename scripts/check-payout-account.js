// Can somebody quietly redirect a worker's pay?
//
// This is the highest-value target in the whole product. A worker's payout
// account is the one field where changing a number moves real money to a
// stranger, and every failure mode here is silent: the worker finds out when
// their month does not arrive.
//
// Five properties, and none of them are cosmetic:
//
//   1. A SESSION IS NOT ENOUGH. Changing the account costs the PIN, so
//      stealing a logged-in session does not by itself redirect anyone's pay.
//   2. THE BANK CONFIRMS THE NAME, SERVER-SIDE. The browser's claim about
//      whose account it is is not evidence — a tampered client must not be
//      able to attach any name it likes to an account number.
//   3. A CHANGE STARTS A HOLD, AND THE PAYOUT RUN HONOURS IT. The 48-hour
//      window only protects anyone if runPayouts actually skips a worker
//      inside it. That is the property that saves the money.
//   4. THE PLAINTEXT ACCOUNT NUMBER NEVER LEAVES THE SERVER, and never
//      reaches the worker's own screen either.
//   5. THE WORKER IS TOLD, out of band, on a change — through channels an
//      attacker sitting in their session does not control.
//
// Paystack and Mongo are stubbed: what is under test is our logic, not
// theirs, and this has to run without keys or a database.
//
// Run: node scripts/check-payout-account.js

'use strict';

const path = require('path');
const http = require('http');
const crypto = require('crypto');
const express = require('express');

const root = path.join(__dirname, '..');
process.env.JWT_SECRET = process.env.JWT_SECRET || crypto.randomBytes(32).toString('hex');
process.env.PAYSTACK_SECRET_KEY = process.env.PAYSTACK_SECRET_KEY || 'sk_test_stub';

const errs = [];
const ok = (cond, msg) => { if (!cond) errs.push(msg); };

const ACCOUNT = '0123456789';
const OTHER_ACCOUNT = '9876543210';
const PIN = '4821';

/* ── Stub Paystack ────────────────────────────────────────────────────────
   The bank's answer is keyed on the account NUMBER, which is the point: if
   the controller ever trusted the name the browser sent instead of asking
   again, a request naming the wrong account would still come back "right"
   and this check would not notice. */
const paystack = require(path.join(root, 'utils/paystack'));
const resolveCalls = [];
paystack.listBanks = async () => [{ name: 'Zenith Bank', code: '057', slug: 'zenith-bank' }];
paystack.resolveAccount = async ({ accountNumber }) => {
  resolveCalls.push(accountNumber);
  if (accountNumber === ACCOUNT) return { account_number: ACCOUNT, account_name: 'OKONKWO CHIDI EMEKA' };
  if (accountNumber === OTHER_ACCOUNT) return { account_number: OTHER_ACCOUNT, account_name: 'ADEBAYO TUNDE' };
  throw new Error('Could not resolve account name');
};
paystack.createTransferRecipient = async () => ({ recipient_code: 'RCP_stub123' });

/* ── Stub the notifications, and record that they were attempted ──────── */
const email = require(path.join(root, 'utils/email'));
const sms = require(path.join(root, 'utils/sms'));
const notices = { email: [], sms: [] };
email.emailEnabled = () => true;
email.sendPayoutAccountChangedEmail = async (a) => { notices.email.push(a); };
sms.sendSms = async (to, body) => { notices.sms.push({ to, body }); };

/* ── Stub the worker document ─────────────────────────────────────────── */
const bcrypt = require('bcryptjs');
const Worker = require(path.join(root, 'models/Worker'));

let saved = null;
function makeWorker() {
  const w = {
    _id: 'w1',
    fullName: 'Chidi Okonkwo',
    workerNumber: 'EBW-ABCD1234',
    email: 'chidi@example.com',
    phone: '08030000000',
    pinHash: bcrypt.hashSync(PIN, 8),
    payout: {},
    correctPin(candidate) { return bcrypt.compare(String(candidate), this.pinHash); },
    async save() { saved = this; },
  };
  return w;
}
let current = makeWorker();
Worker.findById = () => ({ select: async () => current });

const controller = require(path.join(root, 'controllers/workerPayoutAccountController'));

const app = express();
app.use(express.json());
app.use((req, res, next) => { req.worker = current; next(); });
app.get('/payout', controller.getPayoutAccount);
app.get('/payout/banks', controller.getBanks);
app.post('/payout/resolve', controller.resolvePayoutAccount);
app.post('/payout', controller.setPayoutAccount);
app.use((err, req, res, next) => res.status(err.statusCode || 500)
  .json({ status: 'fail', message: err.message }));

const server = http.createServer(app);

function req(method, p, body) {
  return new Promise((resolve) => {
    const data = body ? JSON.stringify(body) : null;
    const r = http.request({
      host: '127.0.0.1', port: server.address().port, path: p, method,
      headers: data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {},
    }, (res) => {
      let b = '';
      res.on('data', (c) => { b += c; });
      res.on('end', () => { let j = null; try { j = JSON.parse(b); } catch (e) {} resolve({ status: res.statusCode, body: b, json: j }); });
    });
    r.on('error', () => resolve({ status: 0, body: '', json: null }));
    if (data) r.write(data);
    r.end();
  });
}

server.listen(0, async () => {
  /* ══ 1. A stolen session alone cannot move the money ═══════════════════ */
  const noPin = await req('POST', '/payout', { bankCode: '057', accountNumber: ACCOUNT });
  ok(noPin.status === 422, 'The payout account was changed without a PIN.');

  const wrongPin = await req('POST', '/payout', { bankCode: '057', accountNumber: ACCOUNT, pin: '0000' });
  ok(wrongPin.status === 401, 'A WRONG PIN was accepted — a stolen session can redirect a worker\'s pay.');
  ok(!current.payout.accountLast4, 'A failed PIN attempt still wrote the account.');

  /* ══ 2. The account number is validated, and the bank is asked ═════════ */
  const shortNum = await req('POST', '/payout/resolve', { bankCode: '057', accountNumber: '12345' });
  ok(shortNum.status === 422, 'A 5-digit account number was accepted as a NUBAN.');

  const unknown = await req('POST', '/payout/resolve', { bankCode: '057', accountNumber: '1111111111' });
  ok(unknown.status === 422, 'An account the bank cannot find was accepted anyway.');

  const resolved = await req('POST', '/payout/resolve', { bankCode: '057', accountNumber: ACCOUNT });
  ok(resolved.status === 200, 'A real account could not be checked.');
  ok(resolved.json && resolved.json.data.accountName === 'OKONKWO CHIDI EMEKA',
     'The resolve step did not return the name the bank gave.');
  ok(resolved.json && resolved.json.data.matchesYou === true,
     'A reordered Nigerian name ("OKONKWO CHIDI EMEKA" vs "Chidi Okonkwo") was not recognised as the same person.');

  /* ══ 3. The server re-asks the bank; the browser's word is not evidence ═
     A tampered client sends the right account number but a name of its own
     choosing. The saved name must be the BANK's, every time. */
  resolveCalls.length = 0;
  const good = await req('POST', '/payout', {
    bankCode: '057', accountNumber: ACCOUNT, pin: PIN, accountName: 'SOMEBODY ELSE ENTIRELY',
  });
  ok(good.status === 200, `Saving a valid account failed: ${good.json && good.json.message}`);
  ok(resolveCalls.indexOf(ACCOUNT) !== -1,
     'The server SAVED without asking the bank — the browser\'s claim was taken as fact.');
  ok(current.payout.accountName === 'OKONKWO CHIDI EMEKA',
     'The name the CLIENT sent was stored instead of the name the bank returned.');
  ok(current.payout.status === 'verified', 'A matching name did not verify.');

  /* ══ 4. What is stored, and what is not ════════════════════════════════ */
  ok(current.payout.accountLast4 === '6789', 'The last four digits were not recorded for display.');
  ok(!!current.payout.accountNumberEncrypted, 'The account number was not stored encrypted.');
  ok(current.payout.accountNumberEncrypted !== ACCOUNT,
     'THE ACCOUNT NUMBER IS STORED IN PLAINTEXT.');
  ok(current.payout.recipientCode === 'RCP_stub123', 'The provider token was not kept.');

  const view = await req('GET', '/payout');
  ok(!view.body.includes(ACCOUNT),
     'The full account number is sent to the worker\'s own screen — it must never leave the server.');
  ok(!view.body.includes('RCP_stub123'), 'The provider token is exposed to the client.');
  ok(view.json && view.json.data.payout.accountLast4 === '6789', 'The worker cannot see which account is on file.');
  // Standing rule 3: this screen is about WHERE, never how much.
  ok(!/naira|NGN|payoutNaira|grossNaira/i.test(view.body),
     'An NGN figure reached the worker through the payout-account endpoint.');

  /* ══ 5. The hold, and the payout run honouring it ══════════════════════ */
  ok(current.payout.holdUntil instanceof Date, 'No hold was set after saving an account.');
  const holdHours = (current.payout.holdUntil - Date.now()) / 3600000;
  ok(holdHours > 47 && holdHours < 49, `The hold is ${holdHours.toFixed(1)}h, not 48h.`);

  ok(controller.payoutBlockReason(current) !== null,
     'A worker whose account changed seconds ago is PAYABLE — the hold does nothing.');

  // Once the hold lapses, they are payable again.
  const past = { payout: Object.assign({}, current.payout, { holdUntil: new Date(Date.now() - 1000) }) };
  ok(controller.payoutBlockReason(past) === null,
     'A worker is still blocked after the hold has lapsed — they would never be paid.');

  // And the states that must never be paid.
  ok(controller.payoutBlockReason({ payout: {} }) !== null, 'A worker with NO account set up is payable.');
  ok(controller.payoutBlockReason({ payout: { accountLast4: '1234', status: 'pending_review' } }) !== null,
     'An account still awaiting review is payable.');
  ok(controller.payoutBlockReason({ payout: { accountLast4: '1234', status: 'rejected' } }) !== null,
     'A REJECTED account is payable.');

  // The payout run must actually call it, not reimplement it.
  const payoutSrc = require('fs').readFileSync(path.join(root, 'controllers/payoutController.js'), 'utf8');
  ok(/payoutBlockReason\(r\.worker\)/.test(payoutSrc),
     'runPayouts does not check whether the worker can be paid.');
  const gate = payoutSrc.indexOf('payoutBlockReason(r.worker)');
  const claim = payoutSrc.indexOf('ContactInquiry.updateMany');
  ok(gate > 0 && claim > 0 && gate < claim,
     'The payable check runs AFTER the jobs are claimed — a blocked worker\'s jobs '
     + 'would be marked settled against a payout that never moves, and never paid.');

  /* ══ 6. The worker is told, out of band ════════════════════════════════ */
  ok(notices.email.length === 1, 'No email was sent when the payout account was set.');
  ok(notices.sms.length === 1, 'No SMS was sent when the payout account was set.');
  ok(notices.sms[0] && !notices.sms[0].body.includes(ACCOUNT),
     'The SMS carries the full account number — these render on locked screens in public.');
  ok(notices.sms[0] && notices.sms[0].body.includes('6789'),
     'The SMS does not say which account, so a worker cannot tell whether it was them.');

  /* ══ 7. A name that is not theirs goes to a human, not straight through ═ */
  notices.email.length = 0;
  const mismatch = await req('POST', '/payout', { bankCode: '057', accountNumber: OTHER_ACCOUNT, pin: PIN });
  ok(mismatch.status === 200, 'A different name was rejected outright — family accounts are legitimate.');
  ok(current.payout.status === 'pending_review',
     'An account in somebody else\'s name was auto-verified. It must go to a human.');
  ok(current.payout.nameMatchesWorker === false, 'The name mismatch was not recorded.');
  ok(controller.payoutBlockReason(current) !== null, 'An unreviewed mismatched account is payable.');
  ok(notices.email.length === 1, 'A CHANGE of account sent no notice.');

  /* ══ 8. Every change is on the record ══════════════════════════════════ */
  const history = current.payout.history || [];
  ok(history.length === 2, `The change history has ${history.length} entries, expected 2.`);
  ok(history[0].action === 'set' && history[1].action === 'changed',
     'The history does not distinguish the first setup from a later change.');
  ok(history.every((h) => h.ip && h.accountLast4),
     'A history entry is missing the IP or which account it was — the two things an '
     + 'investigation actually needs.');
  ok(!history.some((h) => JSON.stringify(h).includes(ACCOUNT)),
     'The history stores a full account number.');

  server.close();

  if (errs.length) {
    console.error('\nPAYOUT ACCOUNT CHECK FAILED\n');
    errs.forEach((e) => console.error('  ✗ ' + e));
    console.error('');
    process.exit(1);
  }
  console.log('\nPayout account OK — a stolen session cannot redirect pay, the bank');
  console.log('confirms the name server-side, the account number is encrypted and');
  console.log('never leaves the server, a change holds payouts for 48h and the run');
  console.log('honours it, and the worker is told by email and SMS.\n');
  process.exit(0);
});
