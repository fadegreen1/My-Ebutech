#!/usr/bin/env node
/**
 * check-transfers.js — paying by transfer inside the app puts every naira
 * somewhere, once.
 *
 * The in-app transfer (controllers/transferController.js) replaces sending
 * people to a Paystack link. What can go wrong with it is all about money that
 * arrives in a shape nobody planned for, so each shape is EXECUTED here
 * against the real controller with the database and Paystack replaced:
 *
 *   1. The right amount settles the order or booking and touches no wallet.
 *   2. More than asked settles it and puts exactly the difference in EBUPAY.
 *   3. Less than asked settles nothing and puts all of it in EBUPAY.
 *   4. Paid another way in the meantime: all of it in EBUPAY.
 *   5. A top-up credits what actually arrived, whatever was typed.
 *   6. Two deliveries of one payment (webhook and page check) settle once,
 *      and a retry after a crash cannot pay twice.
 *   7. The words: no account number once it cannot be paid, no em dash, and
 *      Paystack's refusals said as "returned to your bank".
 *   8. The rules, off the source: EBUT- is matched first in the webhook and
 *      never falls through, the routes need a client session, the amount for
 *      an order or a booking is read from it and never from the request, the
 *      push carries no amount, and with Paystack off the answer is a 503 the
 *      clients turn into "pay by card instead".
 *
 * Run: node scripts/check-transfers.js   (no database, no network)
 */
'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const problems = [];
const bad = (m) => problems.push(m);
const ok = (m) => console.log(`  ok    ${m}`);

/* ── The stand-ins ────────────────────────────────────────────────────── */
const credits = [];
const walletEngine = require('../utils/wallet');
walletEngine.getOrCreateWallet = async () => ({ _id: 'w1', status: 'active' });
walletEngine.credit = async (c) => { credits.push(c); return { duplicate: false }; };
require('../utils/push').notifyClient = async () => ({ sent: 0 });

let orderPaid = [];
let jobPaid = [];
const shop = require('../controllers/shopController');
shop.markOrderPaid = async (o, opts) => { orderPaid.push([o.number, opts]); return { ok: true, order: o }; };
const payments = require('../controllers/paymentController');
payments.settleJobAsPaid = async (j, opts) => { jobPaid.push([j.trackingCode, opts]); return j; };

const ShopOrder = require('../models/ShopOrder');
const ContactInquiry = require('../models/ContactInquiry');
const TransferSession = require('../models/TransferSession');
let ORDER = null;
let JOB = null;
ShopOrder.findOne = () => ({ lean: async () => ORDER });
ContactInquiry.findOne = async () => JOB;

/* An in-memory TransferSession that honours the one condition that matters:
   the status filter on the claim. */
let ROW = null;
const matches = (q) => {
  if (!ROW) return false;
  if (q._id && q._id !== ROW._id) return false;
  if (q.status && q.status.$in && !q.status.$in.includes(ROW.status)) return false;
  if (typeof q.status === 'string' && q.status !== ROW.status) return false;
  return true;
};
TransferSession.findOneAndUpdate = async (q, u) => {
  if (!matches(q)) return null;
  Object.assign(ROW, (u && u.$set) || {});
  if (u && u.$push && u.$push.history) ROW.history.push(u.$push.history);
  return Object.assign({}, ROW);
};
TransferSession.updateOne = async (q, u) => { if (matches(q)) Object.assign(ROW, (u && u.$set) || {}); return {}; };
TransferSession.findById = async () => Object.assign({}, ROW);

const T = require('../controllers/transferController');

const session = (over) => {
  ROW = Object.assign({
    _id: 's1', reference: 'EBUT-ABCDEFGHJKMN', client: 'c1', purpose: 'order', target: 'EBS-AAAAAA',
    expectedKobo: 45500000, receivedKobo: 0, walletKobo: 0, status: 'awaiting', history: [],
    account: { bank: 'Wema Bank', accountName: 'EBUTECH Checkout', accountNumber: '9900112233' },
    expiresAt: new Date(Date.now() + 20 * 60000), createdAt: new Date(), updatedAt: new Date(),
  }, over || {});
  return Object.assign({}, ROW);
};
const reset = () => { credits.length = 0; orderPaid = []; jobPaid = []; };

(async () => {
  console.log('\n1-4. A shop order, in every shape the money can arrive');
  {
    ORDER = { number: 'EBS-AAAAAA', totalNaira: 455000, payment: { status: 'unpaid' }, status: 'pending_payment' };

    reset();
    let s = await T._settle(session(), { amount: 45500000, reference: 'EBUT-ABCDEFGHJKMN' });
    if (s.status !== 'confirmed' || orderPaid.length !== 1 || credits.length) {
      bad(`the exact amount gave ${s.status}, ${orderPaid.length} settlements, ${credits.length} wallet credits`);
    } else if (orderPaid[0][1].amountKobo !== 45500000 || orderPaid[0][1].gatewayReference !== 'EBUT-ABCDEFGHJKMN') {
      bad('the order was settled with the wrong amount or without this transfer\'s reference');
    } else ok('the right amount pays the order, once, and touches no wallet');

    reset();
    s = await T._settle(session(), { amount: 46000000, reference: 'EBUT-ABCDEFGHJKMN' });
    const extra = credits[0];
    if (s.status !== 'overpaid' || orderPaid.length !== 1) bad(`₦5,000 too much gave ${s.status} with ${orderPaid.length} settlements`);
    else if (!extra || extra.amountKobo !== 500000 || !/:excess$/.test(extra.reference)) bad(`the excess went to EBUPAY as ${JSON.stringify(extra)}`);
    else if (s.walletKobo !== 500000 || !/₦5,000/.test(s.note)) bad(`the client is told "${s.note}"`);
    else ok('more than asked: the order is paid and exactly the ₦5,000 difference is in EBUPAY, and they are told');

    reset();
    s = await T._settle(session(), { amount: 40000000, reference: 'EBUT-ABCDEFGHJKMN' });
    if (s.status !== 'underpaid' || orderPaid.length) bad(`₦55,000 short gave ${s.status} and settled ${orderPaid.length}`);
    else if (!credits[0] || credits[0].amountKobo !== 40000000) bad('a short transfer did not put every naira that arrived in EBUPAY');
    else if (!/₦55,000 less/.test(s.note)) bad(`the shortfall is explained as "${s.note}"`);
    else ok('less than asked: nothing is settled with part of a bill; all ₦400,000 is in EBUPAY, and the gap is named');

    reset();
    ORDER = Object.assign({}, ORDER, { payment: { status: 'paid', gatewayReference: 'EBUS-OTHER' } });
    s = await T._settle(session(), { amount: 45500000, reference: 'EBUT-ABCDEFGHJKMN' });
    if (orderPaid.length || !credits[0] || credits[0].amountKobo !== 45500000) bad('a transfer for an order already paid by card was not kept whole in EBUPAY');
    else ok('paid another way in the meantime: the whole transfer is the client\'s, in EBUPAY');
  }

  console.log('\n5. A top-up credits what arrived');
  {
    reset();
    let s = await T._settle(session({ purpose: 'wallet', target: 'w1', expectedKobo: 500000 }), { amount: 400000 });
    if (!credits[0] || credits[0].amountKobo !== 400000 || s.status !== 'underpaid') bad(`₦4,000 sent for a ₦5,000 top-up gave ${s.status}, credit ${JSON.stringify(credits[0])}`);
    else if (credits[0].reference !== 'PSK:EBUT-ABCDEFGHJKMN') bad('a top-up credit is not keyed on the transfer\'s reference');
    else ok('₦4,000 sent for ₦5,000: ₦4,000 credited, keyed on the reference, and said plainly');
    reset();
    s = await T._settle(session({ purpose: 'wallet', target: 'w1', expectedKobo: 500000 }), { amount: 500000 });
    if (s.status !== 'confirmed' || credits[0].amountKobo !== 500000) bad('an exact top-up did not credit exactly');
    else ok('the exact top-up is credited and confirmed');
  }

  console.log('\n6. One payment settles once');
  {
    ORDER = { number: 'EBS-AAAAAA', totalNaira: 455000, payment: { status: 'unpaid' }, status: 'pending_payment' };
    reset();
    session();
    const data = { amount: 45500000, reference: 'EBUT-ABCDEFGHJKMN' };
    await T._settle(Object.assign({}, ROW), data);     // the webhook
    await T._settle(Object.assign({}, ROW), data);     // the page's check, a moment later
    if (orderPaid.length !== 1 || credits.length) bad(`two deliveries settled ${orderPaid.length} times and credited ${credits.length}`);
    else ok('the webhook and the page learning of the same payment settle it once');

    /* A crash after the order was paid but before the session recorded it:
       the retry finds the order paid BY THIS TRANSFER and must not treat it as
       paid elsewhere (which would put the whole amount in EBUPAY as well). */
    reset();
    ORDER = Object.assign({}, ORDER, { payment: { status: 'paid', gatewayReference: 'EBUT-ABCDEFGHJKMN' } });
    const s = await T._settle(session({ status: 'confirming' }), data);
    if (credits.length || orderPaid.length || s.status !== 'confirmed') bad(`the retry after a crash gave ${s.status}, ${credits.length} credits, ${orderPaid.length} settlements`);
    else ok('a retry after a crash recognises its own payment and pays nothing twice');

    reset();
    JOB = { trackingCode: 'EBU-BILL01', payment: { status: 'pending', amount: 25000 } };
    const j = await T._settle(session({ purpose: 'job', target: 'EBU-BILL01', expectedKobo: 2500000 }), { amount: 2500000, reference: 'EBUT-ABCDEFGHJKMN' });
    if (jobPaid.length !== 1 || j.status !== 'confirmed' || jobPaid[0][1].channel !== 'bank_transfer') bad(`a booking paid in full gave ${j.status}, ${jobPaid.length} settlements`);
    else ok('a booking paid in full goes through the one settle path every rail uses');
  }

  console.log('\n7. The words');
  {
    const v = (st) => T._sessionView(Object.assign({}, ROW, { status: st, note: 'x' }));
    const live = v('awaiting');
    if (!live.account || live.account.accountNumber !== '9900112233') bad('the account number is not shown while it can be paid');
    else if (['expired', 'confirmed', 'underpaid', 'failed'].some((st) => v(st).account)) bad('an account number is still shown after it can no longer be paid');
    else ok('the account number shows while it can be paid, and never after');
    if (v('settling').status !== 'confirming') bad('the internal settling state leaks to the clients');
    const all = ['awaiting', 'confirming', 'confirmed', 'overpaid', 'underpaid', 'failed', 'expired', 'reversed']
      .map((st) => { const x = v(st); return x.headline + ' ' + x.detail; }).join(' ');
    if (/—/.test(all)) bad('a status sentence carries an em dash');
    else if (!/returning it to your bank/.test(v('failed').detail)) bad('a refused transfer does not say the money is going back');
    else if (!/Do not send money to it/.test(v('expired').detail)) bad('an expired account does not warn against sending to it');
    else ok('every state reads plainly: refused means returned, expired means do not send');
    if (T._outcomeOf(100, 100) !== 'confirmed' || T._outcomeOf(100, 150) !== 'overpaid' || T._outcomeOf(100, 50) !== 'underpaid') bad('outcomeOf is wrong');
    if (T._statusFromPaystack('failed') !== 'failed' || T._statusFromPaystack('reversed') !== 'reversed'
      || T._statusFromPaystack('ongoing') !== null) bad('Paystack\'s words are mistranslated (an ongoing charge must not read as received)');
    else ok('Paystack\'s words map to the page\'s, and "still waiting" is never read as "received"');
    if (!/^EBUT-[A-Z0-9]{12}$/.test(T._newReference()) || /[01IOL]/.test(T._newReference().slice(5))) bad('a reference is not EBUT- plus twelve unambiguous characters');
  }

  console.log('\n8. The rules, off the source');
  {
    const hook = read('controllers/paymentController.js');
    const ebut = hook.indexOf("/^EBUT-/i.test(String(reference || ''))");
    const ebus = hook.indexOf("/^EBUS-/i.test(String(reference || ''))");
    if (ebut < 0 || ebut > ebus) bad('the webhook does not recognise an EBUT- transfer before anything else');
    else if (!/handleCharge\(event\.data, req\)[\s\S]{0,200}return;/.test(hook.slice(ebut, ebus))) bad('an EBUT- payment can fall through to the job matching');
    else ok('EBUT- is matched first in the webhook and never falls through to a job');

    const routes = read('routes/clientRoutes.js');
    if (!/router\.post\('\/transfers', protectClient,/.test(routes) || !/router\.get\('\/transfers\/:ref', protectClient,/.test(routes)) bad('a transfer route is not behind protectClient');
    else ok('both transfer routes need a client session');

    const ctl = read('controllers/transferController.js');
    if (/req\.body\.amount/.test(ctl.slice(ctl.indexOf("if (purpose === 'order')")))) bad('an order or booking transfer reads its amount from the request');
    else ok('the amount for an order or a booking is read from it, never from the request');
    if (!/findOne\(\{ number, client: req\.client\._id \}\)/.test(ctl) || !/\.\.\.bookingQuery\(req\.client\)/.test(ctl)) bad('an order or booking is not scoped to the signed-in client');
    else ok('an order or booking can only be paid by transfer from its own account');
    const push = ctl.slice(ctl.indexOf('notifyClient(claimed.client'), ctl.indexOf('}).catch(() => {});', ctl.indexOf('notifyClient(claimed.client')));
    if (/naira\(|\$\{/.test(push)) bad('the transfer push carries a figure or a name (rule 5)');
    else ok('the push is a fixed sentence and a reference (rule 5)');

    const paystack = require('../utils/paystack');
    const was = process.env.PAYSTACK_SECRET_KEY;
    delete process.env.PAYSTACK_SECRET_KEY;
    let status = 0; let body = null;
    await T.startTransfer({ body: { purpose: 'wallet', amount: 5000 }, client: { _id: 'c1', email: 'a@b.co' } },
      { status(c) { status = c; return this; }, json(b) { body = b; return this; } }, (e) => { throw e; });
    if (was) process.env.PAYSTACK_SECRET_KEY = was;
    if (status !== 503 || !body || body.code !== 'TRANSFER_UNAVAILABLE' || paystack.paystackEnabled() !== !!was) bad(`with Paystack off a transfer answered ${status} ${JSON.stringify(body)}`);
    else ok('with Paystack off: 503 TRANSFER_UNAVAILABLE, which the clients turn into "pay by card instead"');
  }

  if (problems.length) {
    console.log('\nISSUES:');
    problems.forEach((p) => console.log(' - ' + p));
    console.log('');
    process.exit(1);
  }
  console.log('\nPASS: every naira of a transfer lands somewhere, once: the bill, the difference in EBUPAY,'
    + '\nor all of it in EBUPAY, and nothing is ever paid twice.\n');
})().catch((e) => { console.error(e); process.exit(1); });
