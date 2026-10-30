#!/usr/bin/env node
/**
 * check-shop.js — the EBUTECH shop takes the right money, once, for things
 * it can actually deliver.
 *
 * The shop sells EBUTECH's own products (the solar tank first) from the app
 * and the web account. Everything that can go wrong with it is about money
 * or stock, and none of it shows on a screen until somebody has paid the
 * wrong amount or bought a generator that is not on the shelf. So:
 *
 *   1. THE PRICE IS THE SERVER'S. utils/shopPricing is EXECUTED against
 *      product rows: caps, stock, merged lines, one delivery per order, and a
 *      basket that names its own price being ignored.
 *   2. THE LIFECYCLE ONLY MOVES FORWARD. Nothing reaches the warehouse
 *      unpaid, a paid order never goes back to unpaid, a delivered one
 *      cannot be cancelled from the dashboard.
 *   3. SETTLING IS SAFE. markOrderPaid runs against the real controller
 *      with the database calls replaced: a payment for the wrong amount is
 *      refused before the order is touched, and a stock hold is all or
 *      nothing.
 *   4. WHAT LEAVES THE SERVER. A buyer sees availability, never EBUTECH's
 *      unit count; a checkout link only while there is something to pay.
 *   5. THE RULES IN CLAUDE.md, read off the source: no URL written by hand,
 *      push carries no personal detail, an EBUS- payment never falls through
 *      to job matching, orders are scoped to the account, the draft seed is
 *      switched off and unpriced.
 *
 * Run: node scripts/check-shop.js   (no database, no server)
 */
'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const problems = [];
const bad = (m) => problems.push(m);
const ok = (m) => console.log(`  ok    ${m}`);

const {
  priceBasket, orderNumber, toKobo, canMove, ORDER_STAGES,
} = require('../utils/shopPricing');

/* ── 1. The price is the server's ──────────────────────────────────────── */
console.log('\n1. A basket becomes a price on the server, and only there');

const TANK = {
  _id: 'a'.repeat(24), slug: 'tank', name: 'Tank', priceNaira: 450000, deliveryFeeNaira: 5000,
  stock: 3, maxPerOrder: 2, active: true, images: [{ url: 'https://x/t.jpg' }],
};
const PANEL = {
  _id: 'b'.repeat(24), slug: 'panel', name: 'Panel', priceNaira: 95000, deliveryFeeNaira: 3000,
  stock: null, maxPerOrder: 4, active: true, images: [],
};
const DRAFT = { _id: 'c'.repeat(24), slug: 'draft', name: 'Draft', priceNaira: 0, stock: null, active: true };
const OFF = { _id: 'd'.repeat(24), slug: 'off', name: 'Off', priceNaira: 1000, stock: null, active: false };
const ROWS = [TANK, PANEL, DRAFT, OFF];

const cases = [];
const expect = (why, got, want) => {
  const same = JSON.stringify(got) === JSON.stringify(want);
  if (!same) bad(`${why}\n     expected ${JSON.stringify(want)}\n     got      ${JSON.stringify(got)}`);
  cases.push(same);
};

let q = priceBasket([{ productId: TANK._id, qty: 1 }, { productId: PANEL._id, qty: 2 }], ROWS);
expect('two products: lines, subtotal, ONE delivery at the higher fee, total',
  [q.ok, q.subtotalNaira, q.deliveryNaira, q.totalNaira], [true, 640000, 5000, 645000]);

q = priceBasket([{ productId: TANK._id, qty: 1, unitNaira: 1, priceNaira: 1, totalNaira: 1 }], ROWS);
expect('a basket that names its own price is priced from the product row',
  [q.lines[0].unitNaira, q.totalNaira], [450000, 455000]);

q = priceBasket([{ productId: TANK._id, qty: 5 }], ROWS);
expect('over the product cap: capped, said so, and not ok to order as asked',
  [q.ok, q.lines[0].qty, q.problems[0].code, q.problems[0].available], [false, 2, 'over_limit', 2]);

q = priceBasket([{ productId: TANK._id, qty: 1 }, { productId: TANK._id, qty: 1 }, { productId: TANK._id, qty: 1 }], ROWS);
expect('the same product on three lines is ONE line, so a cap cannot be split around',
  [q.lines.length, q.lines[0].qty, q.problems[0] && q.problems[0].code], [1, 2, 'over_limit']);

q = priceBasket([{ productId: TANK._id, qty: 2 }], [Object.assign({}, TANK, { stock: 1 })]);
expect('more than the shelf holds: capped to what is left',
  [q.ok, q.lines[0].qty, q.problems[0].code], [false, 1, 'low_stock']);

q = priceBasket([{ productId: TANK._id, qty: 1 }], [Object.assign({}, TANK, { stock: 0 })]);
expect('out of stock: no line at all', [q.ok, q.lines.length, q.problems[0].code], [false, 0, 'out_of_stock']);

q = priceBasket([{ productId: DRAFT._id, qty: 1 }], ROWS);
expect('a product with no price is not for sale, whatever `active` says',
  [q.ok, q.lines.length, q.problems[0].code], [false, 0, 'unpriced']);

q = priceBasket([{ productId: OFF._id, qty: 1 }], ROWS);
expect('a switched-off product is not for sale', [q.ok, q.problems[0].code], [false, 'unavailable']);

q = priceBasket([{ productId: 'e'.repeat(24), qty: 1 }], ROWS);
expect('a product that does not exist is refused', [q.ok, q.problems[0].code], [false, 'unavailable']);

q = priceBasket([{ productId: PANEL._id, qty: 0 }], ROWS);
expect('zero of something is not an order line', [q.ok, q.problems[0].code], [false, 'bad_quantity']);

q = priceBasket([{ productId: PANEL._id, qty: 1.7 }], ROWS);
expect('a fractional quantity is floored, never rounded up into a bigger bill', [q.lines[0].qty], [1]);

q = priceBasket([], ROWS);
expect('an empty basket says so', [q.ok, q.problems[0].code], [false, 'empty']);

q = priceBasket([{ productId: PANEL._id, qty: 1 }], [Object.assign({}, PANEL, { deliveryFeeNaira: 0 })]);
expect('free delivery is 0, not missing', [q.deliveryNaira, q.totalNaira], [0, 95000]);

expect('kobo for Paystack is computed once, exactly', [toKobo(645000), toKobo(1)], [64500000, 100]);
if (cases.every(Boolean)) ok(`${cases.length} pricing cases, every figure the server's own`);

/* ── 2. The lifecycle ──────────────────────────────────────────────────── */
console.log('\n2. An order only moves forward');
const moves = [
  ['pending_payment', 'paid', true], ['pending_payment', 'cancelled', true],
  ['pending_payment', 'processing', false], ['pending_payment', 'shipped', false],
  ['paid', 'processing', true], ['paid', 'pending_payment', false],
  ['processing', 'shipped', true], ['shipped', 'delivered', true],
  ['shipped', 'cancelled', false], ['delivered', 'cancelled', false],
  ['cancelled', 'paid', false], ['delivered', 'paid', false],
];
let moved = 0;
moves.forEach(([from, to, want]) => {
  if (canMove(from, to) !== want) bad(`${from} → ${to} should be ${want ? 'allowed' : 'refused'}`);
  else moved += 1;
});
if (moved === moves.length) ok(`${moves.length} moves, nothing skips payment and nothing goes backwards`);

const nums = new Set();
let shaped = 0;
for (let i = 0; i < 400; i += 1) {
  const n = orderNumber();
  if (/^EBS-[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{6}$/.test(n)) shaped += 1;
  nums.add(n);
}
if (shaped !== 400) bad('an order number came out outside EBS- and the unambiguous alphabet (no 0, O, 1, I)');
else ok('order numbers are EBS- and six unambiguous characters, which the app\'s push table also checks');
if (ORDER_STAGES.join() !== 'pending_payment,paid,processing,shipped,delivered,cancelled') {
  bad(`ORDER_STAGES changed (${ORDER_STAGES.join(', ')}). The app and the web account both name these; change them together.`);
}

/* ── 3. Settling, against the real controller ─────────────────────────── */
console.log('\n3. Settling refuses the wrong money and holds stock all or nothing');

const Product = require('../models/Product');
const ShopOrder = require('../models/ShopOrder');
/* No database here: the notifications a settlement fires are stubbed, so
   they neither wait on a connection nor send anything. */
require('../utils/push').notifyClient = async () => ({ sent: 0 });
require('../models/Client').findById = () => ({ select: () => ({ lean: async () => null }) });
/* Money that cannot pay an order is HELD for a person as a PaymentAttempt
   (utils/payments/attempts.holdForReview). No database here: stood in for,
   and kept to assert on. */
const PaymentAttempt = require('../models/PaymentAttempt');
let HELD = [];
PaymentAttempt.findOne = async () => null;
PaymentAttempt.create = async (doc) => { HELD.push(doc); return Object.assign({ _id: 'held' + HELD.length }, doc); };
PaymentAttempt.updateOne = async () => ({});
const shop = require('../controllers/shopController');

const ctl = read('controllers/shopController.js');
const pay = read('controllers/paymentController.js');
const site = read('utils/siteConfig.js');
const routes = read('routes/shopRoutes.js');
const admin = read('routes/adminRoutes.js');

(async () => {
  // A payment for the wrong amount never touches the order's status.
  const calls = [];
  ShopOrder.findOneAndUpdate = async (...a) => { calls.push(['findOneAndUpdate', a]); return null; };
  ShopOrder.updateOne = async (...a) => { calls.push(['updateOne', a]); return {}; };
  const order = { _id: 'o1', number: 'EBS-AAAAAA', totalNaira: 455000, stockHeld: true, items: [] };
  const r = await shop.markOrderPaid(order, { channel: 'card', gatewayReference: 'EBUS-x', amountKobo: 100 });
  if (r.ok || r.reason !== 'amount_mismatch') bad(`a ₦1 payment against a ₦455,000 order answered ${JSON.stringify(r)}`);
  else if (calls.some(([m]) => m === 'findOneAndUpdate')) bad('a payment for the wrong amount reached the update that marks an order paid');
  else if (!calls.some(([m, a]) => m === 'updateOne' && JSON.stringify(a).includes('needsAttention'))) {
    bad('a payment for the wrong amount was refused SILENTLY: the order must carry needsAttention for a person to see');
  } else ok('a payment for the wrong amount is refused, flagged for a person, and the order is not marked paid');

  // The right amount, already paid: idempotent, no second notification path.
  calls.length = 0;
  ShopOrder.findOneAndUpdate = async () => null; // the guarded update matched nothing: already paid
  const again = await shop.markOrderPaid(order, { channel: 'card', amountKobo: toKobo(455000) });
  if (!again.ok || !again.already) bad(`a second delivery of the same payment answered ${JSON.stringify(again)}, expected { ok, already }`);
  else ok('a second delivery of the same payment is a no-op, not a second settlement');

  // All or nothing: the second line fails, the first is given back.
  const log = [];
  Product.updateOne = async (filter, update) => {
    log.push([String(filter._id), JSON.stringify(update)]);
    if (filter.stock && filter.stock.$gte !== undefined) {
      return { modifiedCount: String(filter._id) === TANK._id ? 1 : 0 };
    }
    return { modifiedCount: 1 };
  };
  Product.exists = async () => null; // the second product is not an uncounted one either
  const failed = await shop._holdStock([{ productId: TANK._id, qty: 1 }, { productId: PANEL._id, qty: 1 }]);
  const gaveBack = log.some(([id, u]) => id === TANK._id && u.includes('"$inc":{"stock":1}'));
  if (failed !== PANEL._id) bad(`holdStock reported ${failed} as the line that failed, expected the panel`);
  else if (!gaveBack) bad('the second line could not be held and the first line\'s unit was NOT given back');
  else ok('a basket that cannot be held in full gives back what it had already held');

  /* The race: the sweep released the units a moment before the payment
     claimed the order. The claim reads the order as it was at that instant,
     so the units are held again rather than a paid order holding none. */
  const held = [];
  ShopOrder.findOneAndUpdate = async () => ({ _id: 'o2', number: 'EBS-BBBBBB', stockHeld: false,
    items: [{ product: PANEL._id, qty: 1 }] });
  ShopOrder.findById = () => ({ lean: async () => ({ _id: 'o2', number: 'EBS-BBBBBB', client: 'c',
    items: [], history: [], payment: {}, totalNaira: 95000 }) });
  ShopOrder.updateOne = async (f, u) => { held.push(JSON.stringify(u)); return {}; };
  Product.updateOne = async () => ({ modifiedCount: 0 });
  Product.exists = async () => ({ _id: PANEL._id }); // made to order: nothing to count
  const stale = { _id: 'o2', number: 'EBS-BBBBBB', totalNaira: 95000, stockHeld: true, items: [] };
  await shop.markOrderPaid(stale, { channel: 'card', amountKobo: toKobo(95000) });
  if (!held.some((u) => u.includes('"stockHeld":true'))) {
    bad('a payment that claimed an order whose hold had just lapsed did not hold the units again '
      + '(it trusted a stale copy of the order instead of the document at the claim)');
  } else ok('a payment racing the lapse sweep re-holds the units from the order as it was at the claim');

  /* ── 6. The definition of done ────────────────────────────────────── */
  console.log('\n6. Replays, forgeries, overpayment and a closed shop');

  // A webhook delivered twice: the first settles, the second is a no-op.
  let claims = 0;
  /* After the first settlement the order reads as paid BY this payment, so
     the second delivery is recognised as the same money, not a new one. */
  ShopOrder.findById = async () => ({ _id: 'o3', number: 'EBS-CCCCCC', totalNaira: 1000, stockHeld: true, items: [],
    status: claims ? 'paid' : 'pending_payment',
    payment: claims ? { status: 'paid', gatewayReference: 'EBUS-CCCCCC-abc123' } : { status: 'unpaid' } });
  HELD = [];
  ShopOrder.findOne = async () => null;
  ShopOrder.findOneAndUpdate = async () => { claims += 1; return claims === 1
    ? { _id: 'o3', number: 'EBS-CCCCCC', stockHeld: true, items: [] } : null; };
  ShopOrder.updateOne = async () => ({});
  const evt = { reference: 'EBUS-CCCCCC-abc123', amount: 100000, channel: 'card',
    metadata: { orderId: 'c'.repeat(24) } };
  const findByIdLean = ShopOrder.findById;
  ShopOrder.findById = (id) => { const pr = findByIdLean(id); pr.lean = async () => pr; return pr; };
  const first = await shop.handleShopCharge(evt);
  const second = await shop.handleShopCharge(evt);
  if (!first || !second) bad('an EBUS- webhook was not recognised as the shop\'s');
  else if (claims !== 2) bad(`replaying a webhook made ${claims} claims, expected exactly 2 attempts and 1 success`);
  else if (HELD.length) bad(`a replay of the same payment was held for review as if it were new money (${HELD.map((h) => h.review.code)})`);
  else ok('a replayed webhook makes one settlement; the second delivery claims nothing');

  /* A DIFFERENT payment for an order already paid is held for a person,
     where it used to be absorbed without a trace. */
  HELD = [];
  const dup = await shop.handleShopCharge({ ...evt, reference: 'EBUS-CCCCCC-zzz999', id: 4242 });
  if (!HELD.some((h) => h.review && h.review.code === 'PAID_ELSEWHERE')) bad(`a second, different payment for a paid order was not held (${dup})`);
  else ok('a second, different payment for a paid order is held for review, not swallowed');

  // Overpayment is flagged exactly like underpayment: the amount must BE the total.
  let flagged = false;
  ShopOrder.updateOne = async (f, u) => { if (JSON.stringify(u).includes('needsAttention')) flagged = true; return {}; };
  ShopOrder.findOneAndUpdate = async () => { throw new Error('the order was touched'); };
  const over = await shop.markOrderPaid({ _id: 'o4', number: 'EBS-DDDDDD', totalNaira: 1000, stockHeld: true, items: [] },
    { channel: 'card', amountKobo: toKobo(2000) }).catch((e) => ({ ok: true, err: e.message }));
  if (over.ok || !flagged) bad(`a payment of twice the total answered ${JSON.stringify(over)}: it must be flagged, not fulfilled`);
  else ok('an overpayment is flagged for a person, the same as an underpayment');

  // A forged signature is refused, and the check happens before anything is read.
  process.env.PAYSTACK_SECRET_KEY = process.env.PAYSTACK_SECRET_KEY || 'sk_test_check_shop';
  const paystack = require('../utils/paystack');
  const crypto = require('crypto');
  const raw = Buffer.from(JSON.stringify({ event: 'charge.success', data: evt }));
  const good = crypto.createHmac('sha512', process.env.PAYSTACK_SECRET_KEY).update(raw).digest('hex');
  const sigOk = paystack.verifySignature(raw, good);
  const sigBad = paystack.verifySignature(raw, good.replace(/^./, (c) => (c === 'a' ? 'b' : 'a')));
  const sigNone = paystack.verifySignature(raw, undefined);
  const hook = pay.slice(pay.indexOf('exports.handleWebhook'));
  const verifyAt = hook.indexOf('verifySignature');
  const parseAt = hook.indexOf('JSON.parse');
  if (!sigOk || sigBad || sigNone) bad(`signature check: right ${sigOk}, wrong ${sigBad}, missing ${sigNone}`);
  else if (!(verifyAt > 0 && verifyAt < parseAt && /sendStatus\(401\)/.test(hook.slice(verifyAt, parseAt)))) {
    bad('the webhook reads the body before it has checked the signature, or does not refuse a bad one with 401');
  } else if (!/req\.path === '\/api\/payments\/webhook' \? next\(\)/.test(read('app.js'))) {
    bad('the JSON parser no longer skips the webhook, so the signature would be computed over a re-serialised body');
  } else ok('a forged webhook is refused with 401 before its body is read; the raw body is what is signed');

  // A closed shop takes no new orders, and says so in a sentence.
  const ShopSettings = require('../models/ShopSettings');
  ShopSettings.findById = () => ({ lean: async () => ({ checkoutOpen: false }) });
  shop._resetSettings();
  let status = 0; let body = null;
  const fakeRes = { status(c) { status = c; return this; }, json(b) { body = b; return this; } };
  await shop.createOrder({ body: { items: [{ productId: TANK._id, qty: 1 }] }, client: { _id: 'c' } }, fakeRes, (e) => { throw e; });
  if (status !== 503 || !body || body.code !== 'CHECKOUT_CLOSED') bad(`a closed shop answered ${status} ${JSON.stringify(body)} to a new order`);
  else ok('with checkout switched off, a new order is refused (503 CHECKOUT_CLOSED) and nothing is held');
  const settingsModel = read('models/ShopSettings.js');
  if (!/checkoutOpen: \{ type: Boolean, default: false \}/.test(settingsModel)) bad('the checkout switch is not OFF by default');
  if (!/router\.patch\('\/shop\/settings', protect, restrictTo\('admin'\)/.test(admin)) bad('anybody but the main admin can open the shop');

  /* ── 4. What leaves the server ─────────────────────────────────────── */
  console.log('\n4. A buyer sees availability, never the stock count');
  const many = shop._productView(Object.assign({}, TANK, { stock: 214 }), null);
  const few = shop._productView(Object.assign({}, TANK, { stock: 2 }), null);
  const none = shop._productView(Object.assign({}, TANK, { stock: 0 }), null);
  const uncounted = shop._productView(PANEL, null);
  if ('stock' in many || JSON.stringify(many).includes('214')) bad('the product view carries the unit count (214)');
  else if (JSON.stringify(many.availability) !== '{"state":"in_stock"}') bad(`214 on the shelf reads ${JSON.stringify(many.availability)}`);
  else if (JSON.stringify(few.availability) !== '{"state":"low","left":2}') bad(`2 on the shelf reads ${JSON.stringify(few.availability)}`);
  else if (none.availability.state !== 'out_of_stock') bad('none on the shelf does not read out of stock');
  else if (uncounted.availability.state !== 'in_stock') bad('a made-to-order product (stock null) does not read in stock');
  else ok('in stock, "only 2 left" under five, out of stock; the count itself never leaves');

  const paidView = shop._orderView({ number: 'EBS-AAAAAA', status: 'paid', items: [],
    payment: { status: 'paid', checkoutUrl: 'https://checkout.paystack.com/x' }, history: [], expiresAt: new Date() });
  if (paidView.payment.checkoutUrl || paidView.expiresAt) bad('a paid order still hands out its checkout link or its hold time');
  else ok('a checkout link and a hold time only exist while there is something to pay');

  /* ── 4b. The offer on Home ─────────────────────────────────────────── */
  console.log('\n4b. An offer is only ever for something that can be bought');
  {
    const chain = (rows) => ({ sort: () => ({ limit: () => ({ lean: async () => rows }) }) });
    const onOffer = (p, over = {}) => Object.assign({}, p, { active: true,
      promo: { on: true, label: 'hot', headline: 'Power through every outage' } }, over);
    let asked = null;
    Product.find = (q) => { asked = q; return chain([
      onOffer(TANK, { stock: 0 }),                       // sold out: never offered
      // Home only shows a product worth showing (utils/shopShowcase.js): a
      // photo, a name, a price, stock. The one with no photo is never offered.
      onOffer(PANEL, { images: [{ url: 'https://res.cloudinary.com/x/panel.jpg' }] }),
      onOffer(Object.assign({}, PANEL, { _id: 'e'.repeat(24), slug: 'bare', name: 'Bare' })),
    ]); };
    const run = async () => {
      let out = null;
      await shop.promo({}, { status() { return this; }, json(b) { out = b; return this; } }, (e) => { throw e; });
      return out;
    };
    ShopSettings.findById = () => ({ lean: async () => ({ checkoutOpen: false }) });
    shop._resetSettings();
    const closed = await run();
    if (!closed || closed.data.length !== 0) bad(`with the shop closed the offer feed answered ${JSON.stringify(closed && closed.data)}`);
    else ok('while the shop is not taking orders, nothing is offered');

    ShopSettings.findById = () => ({ lean: async () => ({ checkoutOpen: true }) });
    shop._resetSettings();
    const open = await run();
    const ids = (open && open.data || []).map((v) => v.slug);
    if (!asked || asked.active !== true || asked['promo.on'] !== true) bad(`the offer feed asks for ${JSON.stringify(asked)}, not active products on offer`);
    else if (ids.includes(TANK.slug)) bad('a sold-out product was offered on Home');
    else if (!ids.includes(PANEL.slug)) bad('a product on offer and in stock was not offered');
    else if (ids.includes('bare')) bad('a product with no photo was offered on Home');
    else if (!open.data[0].promo || open.data[0].promo.label !== 'hot') bad('the offer arrives without its tag');
    else ok('only active products the admin switched on, never one sold out or without a photo, with the admin\'s tag');

    const plain = shop._productView(Object.assign({}, PANEL, { promo: { on: false, label: 'hot', headline: 'x' } }), null);
    if (plain.promo !== null) bad('a product with its offer switched off still carries one');
    else ok('an offer switched off is not on the product at all');

    if (!/router\.get\('\/promo', shop\.promo\)/.test(routes)) bad('GET /api/shop/promo is not routed');
    const pick = /if \(out\.promo !== undefined\) \{[\s\S]*?PROMO_LABELS\.includes\(pr\.label\)[\s\S]*?slice\(0, 90\)/.test(ctl);
    if (!pick) bad('the admin\'s offer is not rebuilt field by field (label from the list, headline capped)');
    else ok('the admin\'s offer is rebuilt from its three fields, nothing else rides in on it');
  }

  /* ── 5. The standing rules, off the source ─────────────────────────── */
  console.log('\n5. The rules in CLAUDE.md');

  if (!/accountShop:\s*'\/account#\/store'/.test(site) || !/accountOrder:\s*'\/account#\/order\/'/.test(site)) {
    bad('siteConfig.LINKS has no accountShop / accountOrder: rule 1, every destination lives there');
  } else if (/['"`]\/account#/.test(ctl)) {
    bad('shopController writes an /account# path by hand instead of LINKS.accountOrder (rule 1)');
  } else ok('the order link and the Paystack return address come from siteConfig.LINKS');

  /* Rule 3, the money: a figure in a request body is never what is charged. */
  const bodyMoney = ctl.split('\n').filter((l) => /req\.body/.test(l) && /price|total|amount|naira|kobo/i.test(l));
  if (bodyMoney.length) bad(`shopController reads a money figure off the request:\n       ${bodyMoney.join('\n       ').trim()}`);
  else ok('no figure from a request body is ever what is charged');

  /* Rule 5: the push body is a fixed sentence, and the data is the order number. */
  const pushes = [...ctl.matchAll(/notifyClient\([^)]*?\{([\s\S]*?)\}\s*\)/g)].map((m) => m[1]);
  const leaky = pushes.filter((b) => /\$\{|delivery|fullName|address|phone|name\b/.test(b.replace(/number: (order|moved)\.number/g, '')));
  if (!pushes.length) bad('found no notifyClient call in shopController: this section is blind');
  else if (leaky.length) bad(`a shop push carries something personal:\n       ${leaky[0].trim().slice(0, 160)}`);
  else ok(`${pushes.length} shop pushes, each a fixed sentence and an order number (rule 5)`);

  const ebus = pay.indexOf('/^EBUS-/i.test(');
  const jobs = pay.indexOf('0. AN ADDITIONAL CHARGE');
  const topup = pay.indexOf('── EBUPAY TOP-UP');
  const branch = ebus > 0 ? pay.slice(ebus, ebus + 400) : '';
  if (ebus < 0) bad('the webhook has no EBUS- branch: a shop payment would fall into job matching');
  else if (topup < 0) bad('the webhook\'s EBUPAY top-up branch heading moved; this check can no longer see the order');
  else if (!(ebus < topup && ebus < jobs)) bad('the EBUS- branch comes after the wallet or job matching, which match more loosely');
  else if (!/return\s+require\('\.\/shopController'\)\.handleShopCharge\(/.test(branch)) bad('the EBUS- branch does not return: a shop payment could still fall through');
  else ok('an EBUS- payment is recognised first and never falls through to a job');

  if (!/findOne\(\{ number: [^}]*client: req\.client\._id/.test(ctl)) bad('getOrder is not scoped to the signed-in client');
  else ok('an order opens for its own account and nobody else\'s (and the 404 is the same either way)');

  const cartRoutes = routes.split('\n').filter((l) => /router\.(get|put)\('\/cart'/.test(l));
  if (cartRoutes.length !== 2 || cartRoutes.some((l) => !/protectClient/.test(l))) {
    bad('the basket that follows the account is not behind protectClient');
  }
  const open = ['/products', '/products/:slug', '/quote'];
  const guarded = routes.split('\n').filter((l) => /router\.(get|post)\('\/orders/.test(l));
  if (guarded.some((l) => !/protectClient/.test(l))) bad('an /orders route is not behind protectClient');
  else if (open.some((p) => !routes.includes(`'${p}'`))) bad('the public catalogue routes are missing');
  else ok(`${guarded.length} order routes behind the client session; the catalogue and quote are public`);

  const adminShop = admin.split('\n').filter((l) => /router\.\w+\('\/shop\//.test(l));
  if (!adminShop.length || adminShop.some((l) => !/protect,\s*restrictTo\(/.test(l))) bad('an /api/admin/shop route is not behind protect + restrictTo');
  else if (adminShop.filter((l) => /\/shop\/products/.test(l)).some((l) => /subadmin/.test(l))) bad('a sub-admin can change a product (and so a price)');
  else ok('the catalogue is the main admin\'s; orders are staff work; every route is guarded');
  if (!/to === 'cancelled' && !\(req\.admin && req\.admin\.role === 'admin'\)/.test(ctl)) {
    bad('a sub-admin can cancel an order, which on a paid order means a refund');
  }

  const { DRAFT: seed } = require('../utils/ensureShopSeed');
  if (seed.active !== false || seed.priceNaira !== 0) bad('the seeded draft is switched on or carries a price: a fresh deploy would sell a made-up figure');
  else if (seed.specs.length || seed.highlights.length) bad('the seeded draft carries specifications nobody at EBUTECH has written');
  else ok('the seed is a switched-off, unpriced draft with nothing invented on it');

  if (problems.length) {
    console.log('\nISSUES:');
    problems.forEach((p) => console.log(' - ' + p));
    console.log('');
    process.exit(1);
  }
  console.log('\nPASS: the shop prices on the server, moves forward only, refuses the wrong money,'
    + '\nholds stock all or nothing, and keeps the rules.\n');
})().catch((e) => { console.error(e); process.exit(1); });
