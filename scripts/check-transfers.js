/* scripts/check-transfers.js — Pay with Transfer: the rules, the words and
 * the wiring, without a database.
 *
 * The money itself (initiation, the webhook, settlement, races, refunds,
 * reconciliation) is driven against a REAL MongoDB replica set by
 * scripts/check-payments-core.js. This check is the fast half that needs
 * nothing running: the pure decision about where money goes, what each state
 * says to a client, how Paystack's answers are read, who is let in by the
 * pilot gate, and the structural rules that keep it that way.
 *
 * Provider facts it relies on (docs/PAYMENTS-RUNBOOK.md, "Provider facts"):
 * Paystack refuses a transfer of the wrong amount (bank.transfer.rejected)
 * and refunds it, refunds the excess of repeat transfers and refunds a
 * transfer after expiry. So no client is ever PROMISED that such money becomes
 * EBUPAY money.
 */

'use strict';

process.env.NODE_ENV = 'test';
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const logger = require('../utils/logger');
['info', 'warn', 'debug', 'error', 'http'].forEach((k) => { logger[k] = () => {}; });

const issues = [];
const bad = (m) => { issues.push(m); console.log(`  FAIL  ${m}`); };
const ok = (m) => console.log(`  ok    ${m}`);

const S = require('../utils/payments/states');
const { decide } = require('../utils/payments/settle');
const { viewFor, wordsFor, newReference } = require('../utils/payments/attempts');
const { accountFrom } = require('../utils/payments/transfers');
const { maskAccount } = require('../utils/payments/alerts');
const access = require('../utils/ebupayAccess');

(async () => {
  console.log('\n1. Where the money goes (utils/payments/settle.decide)');
  const bill = (over = {}) => ({ exists: true, dueKobo: 4550000, paid: false, paidByThis: false, payable: true, ...over });
  const d = (purpose, receivedKobo, b, mayCredit = false, expectedKobo = 4550000, currency = 'NGN') => decide({ purpose, expectedKobo, receivedKobo, currency, bill: b, mayCredit });

  let p = d('order', 4550000, bill());
  if (p.applyKobo !== 4550000 || p.walletKobo || p.heldKobo) bad(`the exact amount gave ${JSON.stringify(p)}`);
  else ok('the right amount pays the bill, and nothing else moves');

  p = d('order', 5050000, bill());
  if (p.applyKobo !== 4550000 || p.heldKobo !== 500000 || p.walletKobo || p.code !== 'OVERPAID') bad(`₦5,000 over gave ${JSON.stringify(p)}`);
  else if (/is in your EBUPAY/.test(p.note)) bad(`an overpayment PROMISES EBUPAY by default: "${p.note}"`);
  else ok('more than asked: the bill is paid and only the excess is held for a person (default policy), with no EBUPAY promise');

  p = d('order', 5050000, bill(), true);
  if (p.applyKobo !== 4550000 || p.walletKobo !== 500000 || p.heldKobo) bad(`₦5,000 over under the wallet policy gave ${JSON.stringify(p)}`);
  else ok('PAYMENT_SURPLUS_POLICY=wallet, for a client with EBUPAY: the excess goes to EBUPAY instead');

  p = d('order', 4000000, bill());
  if (p.applyKobo || p.heldKobo !== 4000000 || p.code !== 'UNDERPAID') bad(`₦55,000 short gave ${JSON.stringify(p)}`);
  else ok('less than asked: nothing is settled with part of a bill; all of it is held');

  p = d('order', 4550000, bill({ paid: true }));
  if (p.applyKobo || p.code !== 'PAID_ELSEWHERE' || p.heldKobo !== 4550000) bad(`a bill already paid gave ${JSON.stringify(p)}`);
  else ok('paid another way in the meantime: the whole transfer is held, the bill is not paid twice');

  p = d('order', 4550000, bill({ paid: true, paidByThis: true }));
  if (p.applyKobo || p.appliedKobo !== 4550000 || p.heldKobo || p.walletKobo) bad(`a retry after our own settle gave ${JSON.stringify(p)}`);
  else ok('a retry after a crash recognises its own payment and pays nothing twice');

  p = d('job', 4550000, bill({ payable: false }));
  if (p.applyKobo || p.code !== 'TARGET_NOT_PAYABLE') bad(`a cancelled booking gave ${JSON.stringify(p)}`);
  else ok('a booking that can no longer be paid (cancelled) is not paid; the money is held');

  p = d('order', 4550000, { exists: false });
  if (p.applyKobo || p.code !== 'TARGET_GONE') bad(`a missing bill gave ${JSON.stringify(p)}`);
  else ok('a bill that no longer exists: held, never guessed onto something else');

  p = d('wallet', 500000, null, false, 500000);
  if (p.walletKobo !== 500000 || p.heldKobo) bad(`an exact top-up gave ${JSON.stringify(p)}`);
  else ok('an exact top-up is credited');
  p = d('wallet', 400000, null, false, 500000);
  if (p.walletKobo || p.heldKobo !== 400000 || p.code !== 'UNDERPAID') bad(`₦4,000 for a ₦5,000 top-up gave ${JSON.stringify(p)}`);
  else ok('a top-up of a different amount is held for a person by default');

  p = d('order', 4550000, bill(), true, 4550000, 'USD');
  if (p.applyKobo || p.walletKobo || p.code !== 'WRONG_CURRENCY') bad(`a dollar payment gave ${JSON.stringify(p)}`);
  else ok('any currency but naira is held, never converted or credited');

  for (const got of [0, -100, 1.5, NaN]) {
    const x = d('order', got, bill());
    if (x.applyKobo || x.walletKobo) bad(`a received amount of ${got} moved money: ${JSON.stringify(x)}`);
  }
  ok('a zero, negative, fractional or missing amount moves nothing');

  console.log('\n2. The state table');
  if (S.TRANSITIONS.rejected.length || S.TRANSITIONS.refunded.length) bad('something can leave rejected or refunded');
  else if (S.canTransition('paid', 'rejected') || S.canTransition('paid', 'expired')) bad('a late failure could undo a verified success');
  else if (!S.canTransition('expired', 'paid')) bad('a late success after expiry could not be applied');
  else ok('terminal states stay terminal; paid can only go to a refund; expired can still be paid');
  if (S.stateForProviderStatus('ongoing') !== null || S.stateForProviderStatus('pending') !== null
    || S.stateForProviderStatus('abandoned') !== null || S.stateForProviderStatus('success') !== null) {
    bad('a Paystack word that is not a failure or a confirmation changes the state (success must be verified and applied, never copied)');
  } else if (S.stateForProviderStatus('failed') !== 'rejected' || S.stateForProviderStatus('reversed') !== 'rejected'
    || S.stateForProviderStatus('processing') !== 'processing') bad('Paystack\'s failure or processing words are mistranslated');
  else ok('Paystack\'s words: waiting changes nothing, success is never copied, failure rejects');
  const ref = newReference('EBUT');
  if (!/^EBUT-[A-Z0-9]{12}$/.test(ref) || /[01IOL]/.test(ref.slice(5))) bad(`a reference is not EBUT- plus twelve unambiguous characters (${ref})`);
  else ok('references are EBUT- and twelve characters a person cannot misread');

  console.log('\n3. What the client is told');
  const base = { reference: ref, purpose: 'order', target: 'EBS-AAAAAA', expectedKobo: 4550000, receivedKobo: 4550000,
    settlement: { appliedKobo: 0, walletKobo: 0, heldKobo: 0 }, account: { bank: 'Test Bank', accountName: 'X', accountNumber: '0123456789' },
    expiresAt: new Date(Date.now() + 600000) };
  const v = (status, extra = {}) => viewFor({ ...base, status, ...extra });
  if (!v('pending').account || !v('processing').account) bad('the account number is not shown while it can be paid');
  else if (S.STATES.filter((st) => !S.PAYABLE.includes(st)).some((st) => v(st).account)) bad('an account number is still shown after it can no longer be paid');
  else ok('the account number shows only while it can be paid (pending, processing)');
  const all = S.STATES.map((st) => { const w = wordsFor({ ...base, status: st }); return `${w.headline} ${w.detail}`; }).join(' ');
  if (/—/.test(all)) bad('a status sentence carries an em dash');
  else ok('no em dash in any status sentence');
  if (!/does not accept a different amount or a late transfer/.test(v('pending').detail)) bad('the waiting page does not say a wrong or late transfer is returned by Paystack');
  else ok('the waiting page says: exactly this amount, before the time runs out, or Paystack returns it');
  if (!/Do not send money to it/.test(v('expired').detail)) bad('an expired account does not warn against sending to it');
  else ok('an expired account warns against sending to it');
  if (/refund|returning it/i.test(v('rejected').detail.replace(/send us your bank receipt/, ''))) bad('a rejected payment promises a refund nobody has confirmed');
  else ok('a rejected payment promises nothing it cannot keep');
  if (!/did not accept/.test(v('pending', { providerNotice: { code: 'TRANSFER_REJECTED' } }).headline)) bad('a transfer Paystack refused (bank.transfer.rejected) is not explained');
  else ok('a transfer Paystack refused is explained, and the same account stays payable');
  if (!/on its way/.test(v('refund_pending').headline) || v('refunded').headline !== 'Refunded') bad('refund words are wrong');
  else ok('"on its way" only after Paystack accepted a refund; "Refunded" only after it processed one');
  const words = read('utils/payments/attempts.js') + read('utils/payments/settle.js');
  if (/automatically refunded|we will refund|will be refunded/i.test(words)) bad('a client sentence promises an automatic refund');
  else ok('no client sentence promises a refund nobody has decided');

  console.log('\n4. Reading Paystack\'s answer');
  const good = { reference: ref, account_number: '0123456789', account_name: 'PAYSTACK', bank: { name: 'Test Bank', slug: 't' },
    account_expires_at: new Date(Date.now() + 600000).toISOString() };
  const a1 = accountFrom(good, ref);
  if (!a1 || a1.bad || a1.accountNumber !== '0123456789') bad(`a good answer was refused: ${JSON.stringify(a1)}`);
  else ok('a good answer gives a checked account');
  const refusals = {
    'nine digits': { ...good, account_number: '123456789' },
    'no bank': { ...good, bank: {} },
    'already expired': { ...good, account_expires_at: new Date(Date.now() - 1000).toISOString() },
    'another reference': { ...good, reference: 'EBUT-OTHERREF2345' },
    'garbage expiry': { ...good, account_expires_at: 'soon' },
  };
  const leaked = Object.entries(refusals).filter(([, x]) => { const r = accountFrom(x, ref); return !r || !r.bad; }).map(([k]) => k);
  if (leaked.length) bad(`an answer we cannot trust would be shown: ${leaked.join(', ')}`);
  else ok('an account with a bad number, no bank, a past expiry or another reference is never shown');
  if (accountFrom({ status: 'pending', reference: ref }, ref) !== null) bad('an answer with no account yet is not "still being made"');
  else ok('an answer with no account yet means "still being made", not a failure');

  console.log('\n5. Who is let in (EBUPAY_ALLOWED_EMAILS, PAYSTACK_TRANSFER_ENABLED)');
  const owner = { email: 'owner@example.com', emailVerifiedAt: new Date() };
  const stranger = { email: 'someone@example.com', emailVerifiedAt: new Date() };
  const unverified = { email: 'owner@example.com', emailVerifiedAt: null };
  const env = (list, transfer, key = 'sk_test_x') => {
    if (list === undefined) delete process.env.EBUPAY_ALLOWED_EMAILS; else process.env.EBUPAY_ALLOWED_EMAILS = list;
    process.env.PAYSTACK_TRANSFER_ENABLED = transfer;
    if (key) process.env.PAYSTACK_SECRET_KEY = key; else delete process.env.PAYSTACK_SECRET_KEY;
  };
  env(undefined, 'true');
  if (access.ebupayAllowedFor(owner) || access.transferAllowedFor(owner)) bad('with EBUPAY_ALLOWED_EMAILS unset, somebody got in (it must fail CLOSED)');
  else ok('unset: nobody (fails closed)');
  env('owner@example.com', 'true');
  if (!access.ebupayAllowedFor(owner) || !access.transferAllowedFor(owner)) bad('the owner is not let in');
  else if (access.ebupayAllowedFor(stranger) || access.transferAllowedFor(stranger)) bad('somebody not on the list got in');
  else if (access.ebupayAllowedFor(unverified)) bad('an UNVERIFIED account using the owner\'s address got in');
  else ok('the pilot: only the listed, verified address');
  env(' OWNER@example.com , other@x.com ', 'true');
  if (!access.ebupayAllowedFor(owner)) bad('the list is case- or space-sensitive');
  else ok('the list ignores case and spaces');
  env('owner@example.com', 'false');
  if (access.transferAllowedFor(owner) || !access.ebupayAllowedFor(owner)) bad('PAYSTACK_TRANSFER_ENABLED does not switch transfers alone');
  else ok('until Paystack activates the channel, transfers are off even for the owner; EBUPAY is not');
  env('owner@example.com', 'true', null);
  if (access.transferAllowedFor(owner)) bad('transfers are offered with no Paystack key');
  else ok('no Paystack key: no transfers');
  env('*', 'true');
  if (!access.ebupayAllowedFor(stranger)) bad('"*" does not open EBUPAY to everyone');
  else ok('"*" is go-live: everyone');

  // The controller refuses before anything else happens.
  env('owner@example.com', 'true');
  const ctl = require('../controllers/transferController');
  let status = 0; let body = null;
  const res = { status(c) { status = c; return this; }, json(b) { body = b; return this; } };
  await ctl.startTransfer({ client: stranger, body: { purpose: 'wallet', amount: 5000 } }, res, (e) => { throw e; });
  if (status !== 503 || !body || body.code !== 'TRANSFER_UNAVAILABLE') bad(`a client off the list answered ${status} ${JSON.stringify(body)}`);
  else ok('off the list: 503 TRANSFER_UNAVAILABLE, which the clients turn into "pay by card instead"');

  console.log('\n6. The wiring');
  const routes = read('routes/clientRoutes.js');
  const shopRoutes = read('routes/shopRoutes.js');
  if (!/router\.post\('\/transfers', protectClient,/.test(routes) || !/router\.get\('\/transfers\/:ref', protectClient,/.test(routes)) bad('a transfer route is not behind protectClient');
  else ok('both transfer routes need a client session');
  const walletRoutes = routes.split('\n').filter((l) => /router\.\w+\('\/wallet/.test(l));
  const ungated = walletRoutes.filter((l) => !/protectClient, requireEbupay/.test(l));
  if (!walletRoutes.length || ungated.length) bad(`wallet routes without the pilot gate: ${ungated.join(' | ')}`);
  else ok(`all ${walletRoutes.length} EBUPAY routes sit behind requireEbupay`);
  if (!/pay-wallet', protectClient, requireEbupay/.test(shopRoutes)) bad('paying an order from EBUPAY is not behind the pilot gate');
  else ok('paying an order from EBUPAY is behind the pilot gate');
  const tsrc = read('utils/payments/transfers.js');
  const resolve = tsrc.slice(tsrc.indexOf('async function resolvePurpose'), tsrc.indexOf('/* ══ Reading Paystack'));
  if (/body\.amount/.test(resolve.slice(resolve.indexOf("if (purpose === 'order')")))) bad('an order or booking transfer reads its amount from the request');
  else ok('an order or a booking is charged what it costs, never a figure from the request');
  if (!/findOne\(\{ number, client: client\._id \}\)/.test(resolve) || !/\.\.\.bookingQuery\(client\)/.test(resolve)) bad('an order or booking is not scoped to the signed-in client');
  else ok('an order or booking can only be paid by transfer from its own account');
  const pay = read('controllers/paymentController.js');
  const hook = pay.slice(pay.indexOf('exports.handleWebhook'), pay.indexOf('async function routeChargeSuccess'));
  const verifyAt = hook.indexOf('verifySignature'); const parseAt = hook.indexOf('JSON.parse');
  const storeAt = hook.indexOf('webhooks.ingest('); const ackAt = hook.indexOf('res.sendStatus(200);\n    const { doc }');
  if (!(verifyAt > 0 && verifyAt < parseAt)) bad('the webhook reads the body before checking the signature');
  else if (!(storeAt > 0 && ackAt > storeAt)) bad('the webhook acknowledges Paystack before the event is stored');
  else if (!/sendStatus\(500\)/.test(hook.slice(storeAt, ackAt))) bad('an event that cannot be stored is not answered 500');
  else ok('signature first, then stored, then acknowledged; a storage failure answers 500 so Paystack retries');
  const route = pay.slice(pay.indexOf('async function routeChargeSuccess'));
  const ebut = route.indexOf('/^EBUT-/i.test('); const ebus = route.indexOf('/^EBUS-/i.test(');
  if (ebut < 0 || ebut > ebus) bad('an EBUT- transfer is not recognised before anything else');
  else if (!/return require\('\.\.\/utils\/payments\/transfers'\)\.onChargeSuccess\(/.test(route.slice(ebut, ebus))) bad('an EBUT- payment can fall through to the job matching');
  else ok('EBUT- is matched first and never falls through to a booking');
  const onCharge = tsrc.slice(tsrc.indexOf('async function onChargeSuccess'));
  if (!/verifyTransaction\(ref\)/.test(onCharge.slice(0, 600))) bad('a transfer webhook is applied without verifying with Paystack');
  else ok('a transfer webhook is verified with Paystack, and verification (not the event body) is what is applied');

  /* Refunds only by a person. */
  const files = fs.readdirSync(path.join(ROOT, 'utils/payments')).map((f) => `utils/payments/${f}`)
    .concat(['controllers/paymentController.js', 'controllers/shopController.js', 'controllers/transferController.js']);
  const refunders = files.filter((f) => /createRefund\(/.test(read(f)) && f !== 'utils/payments/refunds.js');
  const callers = fs.readdirSync(path.join(ROOT, 'controllers')).filter((f) => /refunds\.requestRefund\(/.test(read(`controllers/${f}`)));
  if (refunders.length) bad(`Paystack refunds are requested outside utils/payments/refunds.js: ${refunders.join(', ')}`);
  else if (callers.join() !== 'adminPaymentsController.js') bad(`a refund can be requested from somewhere other than the admin: ${callers.join(', ')}`);
  else if (!/router\.post\('\/payments\/attempts\/:ref\/refund', protect, restrictTo\('admin'\)/.test(read('routes/adminRoutes.js'))) bad('the refund route is not the main admin\'s');
  else ok('a refund is only ever requested by the main admin; nothing refunds on its own');

  /* Rule 5: pushes carry no figure and no name. */
  const pushy = ['utils/payments/settle.js', 'utils/payments/refunds.js', 'utils/payments/review.js'].map((f) => {
    const src = read(f);
    const i = src.indexOf('notifyClient(');
    return i < 0 ? '' : src.slice(i, i + 400);
  }).join('\n');
  const bodies = pushy.match(/body:[^\n]*/g) || [];
  if (!bodies.length || bodies.some((b) => /\$\{|naira\(/.test(b))) bad(`a payments push carries a figure or a name: ${bodies.join(' | ')}`);
  else ok('payment pushes are fixed sentences and a reference (rule 5)');
  if (maskAccount('0123456789') !== '******6789') bad('account numbers are not masked in alerts');
  else ok('alerts mask account numbers to the last four digits');

  /* The transaction helper degrades to the reference-claim path with no connection. */
  const { withTxn } = require('../utils/payments/txn');
  const out = await withTxn(async (session) => (session === null ? 'no-session' : 'session'));
  if (out !== 'no-session') bad('withTxn tried to open a transaction with no database connection');
  else ok('with no database connection, money writes take their non-transactional path');

  console.log(issues.length ? `\nISSUES:\n${issues.map((i) => ` - ${i}`).join('\n')}` : '\nAll transfer checks passed.');
  process.exit(issues.length ? 1 : 0);
})().catch((e) => { console.log(`CRASHED: ${e.stack}`); process.exit(1); });
