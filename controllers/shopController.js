// controllers/shopController.js
// THE EBUTECH SHOP: EBUTECH's own products (the solar tank first), bought from
// the app and the web account and paid to EBUTECH.
//
// The rules this file keeps, and why each one is here:
//
//   PRICES COME FROM THE DATABASE. A basket is product ids and quantities; the
//   quote and the order are priced by utils/shopPricing from the Product rows.
//
//   MONEY GOES TO EBUTECH (CLAUDE.md rule 3). By Paystack's hosted checkout,
//   whose reference is ours (EBUS-…) so the webhook can tell a shop payment
//   from a job payment, or from the client's EBUPAY balance with their PIN.
//   Whichever rail, the order is settled by ONE function, markOrderPaid, so a
//   receipt, a stock count or an email cannot differ by how somebody paid.
//
//   STOCK CANNOT OVERSELL. Placing an order reserves its units with a single
//   conditional decrement per product (stock >= qty), rolled back if any line
//   fails. An unpaid order gives its units back when it lapses (SHOP_HOLD_MIN).
//
//   PAYSTACK AND EMAIL DEGRADE, NEVER CRASH (rule 6). Without a Paystack key
//   the order is still made and EBUPAY still works; without email the order
//   still settles. A failed notification never undoes a payment.
//
//   NOTIFICATIONS CARRY NO PERSONAL DETAIL (rule 5): "Your EBUTECH order has
//   been paid", and the order number in the data, nothing more.

'use strict';

const crypto = require('crypto');
const mongoose = require('mongoose');
const Product = require('../models/Product');
const ShopOrder = require('../models/ShopOrder');
const PaymentAttempt = require('../models/PaymentAttempt');
const ShopSettings = require('../models/ShopSettings');
const { productImageUrl } = require('../utils/cloudinary');
const { showcaseOfDoc } = require('../utils/shopShowcase');
const showcaseView = (p) => { const s = showcaseOfDoc(p); return { ready: s.ready, score: s.score }; };
const Wallet = require('../models/Wallet');
const wallet = require('../utils/wallet');
const paystack = require('../utils/paystack');
const logger = require('../utils/logger');
const { url, LINKS } = require('../utils/siteConfig');
const { priceBasket, orderNumber, toKobo, canMove } = require('../utils/shopPricing');
const { paymentMode, cachedMode, manualView, PAYSTACK_OFF } = require('../utils/paymentMode');

/** How long an unpaid order holds its units before giving them back. */
const SHOP_HOLD_MIN = Number(process.env.SHOP_HOLD_MIN) || 120;
/** And while Paystack is off and orders are paid by bank transfer, which a
    person confirms: two days. */
const SHOP_MANUAL_HOLD_MIN = Number(process.env.SHOP_MANUAL_HOLD_MIN) || 48 * 60;

/* ── Is the shop taking orders ────────────────────────────────────────────
   models/ShopSettings: off until the main admin switches it on, which they
   should do only after one real test-mode payment has gone end to end.
   Read through a 30-second cache, because the catalogue and every quote ask,
   and changed only through adminSetSettings, which refreshes the cache. */
let settingsCache = null;
let settingsAt = 0;
async function shopSettings() {
  if (settingsCache && Date.now() - settingsAt < 30000) return settingsCache;
  try {
    const doc = await ShopSettings.findById('shop').lean();
    settingsCache = { checkoutOpen: !!(doc && doc.checkoutOpen),
      changedBy: (doc && doc.changedBy) || null, changedAt: (doc && doc.changedAt) || null };
  } catch (e) {
    // Rule 6, but in the safe direction: if the switch cannot be read, the
    // shop does not take orders.
    settingsCache = settingsCache || { checkoutOpen: false };
  }
  settingsAt = Date.now();
  return settingsCache;
}

/* ── What the outside world sees ─────────────────────────────────────────── */

/* A photograph stored on this server (the disk fallback when Cloudinary is
   not configured) has a path, not a URL, and a phone cannot open a path. It
   is made absolute on the canonical origin here, once, so neither client has
   to know which store the image came from. */
const imageUrl = (u, req) => (typeof u === 'string' && u.startsWith('/') ? url(u, req) : u);

function productView(p, req) {
  return {
    id: String(p._id),
    slug: p.slug,
    name: p.name,
    tagline: p.tagline || '',
    description: p.description || '',
    highlights: p.highlights || [],
    specs: (p.specs || []).map((s) => ({ label: s.label, value: s.value })),
    /* Two sizes off one photograph: `url` for the gallery and the shop's
       cards, `thumb` for a basket row or an order line. Cloudinary serves
       both in the browser's best format; see productImageUrl. */
    images: (p.images || []).map((i) => {
      const abs = imageUrl(i.url, req);
      return { url: productImageUrl(abs, 1200), thumb: productImageUrl(abs, 400) };
    }),
    priceNaira: p.priceNaira,
    compareAtNaira: p.compareAtNaira || null,
    deliveryFeeNaira: p.deliveryFeeNaira || 0,
    deliveryNote: p.deliveryNote || '',
    warranty: p.warranty || '',
    maxPerOrder: p.maxPerOrder || 5,
    /* AVAILABILITY, NOT THE COUNT. "In stock", "Only 3 left" or "Out of
       stock" is what a buyer needs; the exact number of units EBUTECH holds
       is not theirs to read off an API. Under five is said as a number,
       because "only 2 left" is honest urgency and "only 214 left" is not. */
    /* The offer, when the admin has switched one on. The label is a word the
       clients translate into their own tag; the headline is the admin's. */
    promo: p.promo && p.promo.on
      ? { label: p.promo.label || 'hot', headline: p.promo.headline || '' }
      : null,
    availability: p.stock === null || p.stock === undefined
      ? { state: 'in_stock' }
      : p.stock <= 0
        ? { state: 'out_of_stock' }
        : p.stock < 5 ? { state: 'low', left: p.stock } : { state: 'in_stock' },
    /* Ready to be SHOWCASED (Home's row, the offer popup): a photo, a name, a
       price and stock (utils/shopShowcase.js). The clients read `ready`. */
    showcase: showcaseView(p),
  };
}

/** A stored photo as a thumbnail anybody can open: absolute, sized, best format. */
const thumbOf = (u, req) => (u ? productImageUrl(imageUrl(u, req), 400) : null);
/** A quote with its line photos made openable (the pricing module is pure and
    hands back the stored path). */
function quoteView(q, req) {
  return Object.assign({}, q, { lines: (q.lines || []).map((l) => Object.assign({}, l, { image: thumbOf(l.image, req) })) });
}

function orderView(o, req) {
  const pay = o.payment || {};
  /* With Paystack switched off (utils/paymentMode.js), an unpaid order is
     paid by bank transfer to EBUTECH's company account, quoting the order
     number; a checkout opened before it went off is not shown. */
  const pm = cachedMode();
  const waiting = o.status === 'pending_payment' && pay.status !== 'paid';
  return {
    number: o.number,
    status: o.status,
    items: (o.items || []).map((l) => ({
      productId: String(l.product), slug: l.slug, name: l.name, image: thumbOf(l.image, req),
      unitNaira: l.unitNaira, qty: l.qty, lineNaira: l.lineNaira,
    })),
    subtotalNaira: o.subtotalNaira,
    deliveryNaira: o.deliveryNaira,
    totalNaira: o.totalNaira,
    delivery: o.delivery,
    payment: {
      status: pay.status || 'unpaid',
      channel: pay.channel || null,
      checkoutUrl: o.status === 'pending_payment' && pm.mode === 'paystack' ? (pay.checkoutUrl || null) : null,
      method: pm.mode,
      manual: waiting && pm.mode === 'manual' ? manualView(pm.account, o.number) : null,
      paidAt: pay.paidAt || null,
    },
    trackingNote: o.trackingNote || '',
    history: (o.history || []).map((h) => ({ status: h.status, at: h.at, note: h.note || '' })),
    expiresAt: o.status === 'pending_payment' ? o.expiresAt : null,
    createdAt: o.createdAt,
  };
}

/* ── Stock: hold, release ────────────────────────────────────────────────── */

/** Reserve each line's units. All or nothing: a line that cannot be held
    gives back the ones before it. Returns the product id that failed, or null.

    A COUNTED product is decremented only where the shelf still holds enough
    (`stock >= qty` in the same statement as the decrement, so two buyers of
    the last unit cannot both get it). An UNCOUNTED one (`stock: null`, made
    to order) has nothing to reserve and only has to still be on sale. */
async function holdStock(lines) {
  const held = [];
  for (const l of lines) {
    const counted = await Product.updateOne(
      { _id: l.productId, active: true, stock: { $gte: l.qty } },
      { $inc: { stock: -l.qty } },
    );
    if (counted.modifiedCount) { held.push(l); continue; }
    const uncounted = await Product.exists({ _id: l.productId, active: true, stock: null });
    if (uncounted) continue;
    await releaseLines(held);
    return l.productId;
  }
  return null;
}

async function releaseLines(lines) {
  for (const l of lines) {
    await Product.updateOne(
      { _id: l.productId || l.product, stock: { $ne: null } },
      { $inc: { stock: l.qty } },
    ).catch((e) => logger.error(`Shop: could not return ${l.qty} of ${l.productId || l.product}: ${e.message}`));
  }
}

/** Give back the units of unpaid orders that have lapsed. Cheap, idempotent,
    and run on the busy read paths as well as on a timer, so a lapsed hold
    never keeps a product "out of stock" for long. */
async function sweepLapsed() {
  const now = new Date();
  const lapsed = await ShopOrder.find({ status: 'pending_payment', stockHeld: true, expiresAt: { $lte: now } })
    .limit(50).lean();
  for (const o of lapsed) {
    /* A CLIENT WHO SAYS THEY SENT A BANK TRANSFER for it (Paystack off,
       utils/payments/manual.js) keeps the units while staff look for the
       money: a day more each time, until it is confirmed or found missing. */
    if (await require('../utils/payments/manual').orderAwaitingCheck(o.number).catch(() => false)) {
      await ShopOrder.updateOne({ _id: o._id, status: 'pending_payment' },
        { $set: { expiresAt: new Date(now.getTime() + 24 * 60 * 60 * 1000) } }).catch(() => {});
      continue;
    }
    // Claim it first, so two sweeps never both return the same units.
    const claimed = await ShopOrder.findOneAndUpdate(
      { _id: o._id, status: 'pending_payment', stockHeld: true },
      { $set: { status: 'cancelled', stockHeld: false },
        $push: { history: { status: 'cancelled', note: 'Not paid in time; the items went back on sale', by: 'system' } } },
    );
    if (claimed) await releaseLines(o.items);
  }
}

/* ── Settling: the one way an order becomes paid ─────────────────────────── */

async function markOrderPaid(order, { channel, gatewayReference, amountKobo }) {
  /* THE AMOUNT MUST BE THE ORDER'S. A Paystack event whose amount differs from
     the order total is not this order's payment, whatever its metadata says. */
  if (amountKobo !== undefined && amountKobo !== toKobo(order.totalNaira)) {
    logger.error(`Shop: payment for ${order.number} was ${amountKobo} kobo, the order is ${toKobo(order.totalNaira)}; not settling`);
    await ShopOrder.updateOne({ _id: order._id }, { $set: { needsAttention: `Paid ${amountKobo / 100} naira against a total of ${order.totalNaira}` } });
    return { ok: false, reason: 'amount_mismatch' };
  }

  const paidFrom = ['pending_payment', 'cancelled'];
  /* THE CLAIM. One conditional update: whichever of the webhook, the
     verify-on-open and EBUPAY gets here first settles the order, and every
     other caller matches nothing and does nothing. The document is read as
     it was BEFORE the update (new: false), so whether the units were still
     held is the truth at the instant of the claim, not a copy read earlier:
     a sweep that released them a moment before cannot leave a paid order
     with nothing reserved. */
  const before = await ShopOrder.findOneAndUpdate(
    { _id: order._id, 'payment.status': 'unpaid', status: { $in: paidFrom } },
    {
      $set: {
        status: 'paid',
        'payment.status': 'paid',
        'payment.channel': channel || 'card',
        'payment.gatewayReference': gatewayReference || null,
        'payment.paidAt': new Date(),
        expiresAt: null,
      },
      $push: { history: { status: 'paid', note: channel === 'ebupay' ? 'Paid from EBUPAY' : 'Paid', by: 'system' } },
    },
    { new: false },
  );
  if (!before) return { ok: true, already: true };

  /* PAID AFTER IT LAPSED (or after the client cancelled). The money is real
     and it is EBUTECH's job to honour it: hold the units again if they are
     there, and if they are not, say so loudly on the order for a person to
     resolve. Never refuse money silently. */
  if (!before.stockHeld) {
    const failed = await holdStock((before.items || []).map((l) => ({ productId: String(l.product), qty: l.qty })));
    await ShopOrder.updateOne({ _id: before._id }, { $set: failed
      ? { needsAttention: 'Paid after the hold lapsed, and the stock has since been sold' }
      : { stockHeld: true } });
  }

  const updated = await ShopOrder.findById(before._id).lean();
  notifyPaid(updated).catch(() => {});
  return { ok: true, order: updated };
}

async function notifyPaid(order) {
  try {
    const { notifyClient } = require('../utils/push');
    await notifyClient(order.client, {
      title: 'EBUTECH',
      body: 'Your EBUTECH order has been paid. We will tell you when it is on its way.',
      data: { type: 'shop_order', number: order.number },
    });
  } catch (e) { logger.warn(`Shop push failed for ${order.number}: ${e.message}`); }
  try {
    const email = require('../utils/email');
    const Client = require('../models/Client');
    const c = await Client.findById(order.client).select('email fullName').lean();
    if (c && c.email && email.sendShopOrderPaidEmail) {
      await email.sendShopOrderPaidEmail({
        name: (c.fullName || '').split(' ')[0] || 'there',
        email: c.email,
        order: orderView(order),
        orderUrl: url(LINKS.accountOrder + encodeURIComponent(order.number)),
      });
    }
  } catch (e) { logger.warn(`Shop paid email failed for ${order.number}: ${e.message}`); }
  /* AND THE OFFICE. A paid order is a parcel somebody at EBUTECH has to pack,
     so it is announced to the admin inbox as well as receipted to the buyer. */
  try {
    const email = require('../utils/email');
    if (email.sendShopOrderAdminEmail) {
      await email.sendShopOrderAdminEmail({
        order: orderView(order),
        adminUrl: url(LINKS.adminPortal),
      });
    }
  } catch (e) { logger.warn(`Shop admin alert failed for ${order.number}: ${e.message}`); }
}

/* ── Paystack's hosted checkout for an order ─────────────────────────────
   A FRESH REFERENCE EVERY TIME. Paystack refuses a reference it has seen, and
   somebody who closed the checkout and comes back to pay needs a new one; the
   webhook finds the order by the id in the metadata (and by this reference
   as a fallback), never by amount. */
async function openCheckout(order, req) {
  const reference = `EBUS-${order.number.slice(4)}-${crypto.randomBytes(3).toString('hex')}`;
  const tx = await paystack.initializeTransaction({
    email: req.client.email,
    amountKobo: toKobo(order.totalNaira),
    reference,
    metadata: { type: 'shop_order', orderId: String(order._id), orderNumber: order.number },
    callbackUrl: url(LINKS.accountOrder + encodeURIComponent(order.number), req),
  });
  order.payment.reference = reference;
  order.payment.checkoutUrl = tx && tx.authorization_url ? tx.authorization_url : null;
  await order.save();
  return order.payment.checkoutUrl;
}

/* ══ PUBLIC: the catalogue ══════════════════════════════════════════════════ */

exports.listProducts = async (req, res, next) => {
  try {
    sweepLapsed().catch(() => {});
    const [rows, settings] = await Promise.all([
      Product.find({ active: true }).sort({ sortOrder: 1, createdAt: -1 }).lean(),
      shopSettings(),
    ]);
    /* `payments` is how orders are paid right now ('paystack' | 'manual' |
       'none'), so the shop can say "by card" or "by bank transfer" to a guest
       who has no account features to read it from. Never the account. */
    res.json({ status: 'success', results: rows.length, checkoutOpen: settings.checkoutOpen,
      payments: cachedMode().mode, data: rows.map((p) => productView(p, req)) });
  } catch (e) { next(e); }
};

exports.getProduct = async (req, res, next) => {
  try {
    const p = await Product.findOne({ slug: String(req.params.slug || '').toLowerCase(), active: true }).lean();
    if (!p) return res.status(404).json({ status: 'fail', message: 'We could not find that product.' });
    res.json({ status: 'success', checkoutOpen: (await shopSettings()).checkoutOpen,
      payments: cachedMode().mode, data: productView(p, req) });
  } catch (e) { next(e); }
};

/**
 * GET /api/shop/promo: the products on offer right now, for the card Home
 * shows now and then.
 *
 * AT MOST THREE, in the shop's own order. ONLY WHAT CAN BE BOUGHT: active,
 * switched on as an offer by the admin, not sold out, and only while the shop
 * is taking orders. An ad that opens a product nobody can buy teaches people
 * to close ads. Empty is an ordinary answer, and the clients draw nothing.
 * How often a client sees one is decided on the device, not here.
 */
exports.promo = async (req, res, next) => {
  try {
    const settings = await shopSettings();
    if (!settings.checkoutOpen) return res.json({ status: 'success', results: 0, data: [] });
    const rows = await Product.find({ active: true, 'promo.on': true })
      .sort({ sortOrder: 1, createdAt: -1 }).limit(6).lean();
    /* Only a product ready to be shown off: photo, name, price, in stock
       (utils/shopShowcase.js). An offer with a grey box for a picture is
       what made the popup look generic. */
    const data = rows.map((p) => productView(p, req))
      .filter((v) => v.showcase.ready)
      .slice(0, 3);
    res.json({ status: 'success', results: data.length, data });
  } catch (e) { next(e); }
};

/** Price a basket without placing anything. The basket screen and checkout
    both show this and nothing they computed themselves. */
exports.quote = async (req, res, next) => {
  try {
    const basket = Array.isArray(req.body && req.body.items) ? req.body.items : [];
    const ids = basket.map((b) => String(b && b.productId)).filter((id) => mongoose.isValidObjectId(id));
    const products = ids.length ? await Product.find({ _id: { $in: ids } }).lean() : [];
    const q = priceBasket(basket.filter((b) => mongoose.isValidObjectId(String(b && b.productId))), products);
    const settings = await shopSettings();
    res.json({ status: 'success', data: Object.assign(quoteView(q, req), { checkoutOpen: settings.checkoutOpen }) });
  } catch (e) { next(e); }
};

/* ══ CLIENT: the basket that follows them ══════════════════════════════════
   Both clients keep a basket locally and, once signed in, send it here and
   read it back, so a basket filled on a phone is there on the laptop. The
   lines carry what a basket row needs to draw (name, photo, cap) from the
   product row; never a price, which only the quote gives. */
const cartLinesOf = (rows, products, req) => {
  const byId = new Map(products.map((p) => [String(p._id), p]));
  return rows.map((r) => {
    const p = byId.get(String(r.product));
    if (!p) return null;
    return {
      productId: String(p._id), slug: p.slug, name: p.name,
      image: thumbOf(p.images && p.images[0] && p.images[0].url, req),
      qty: r.qty, maxPerOrder: Math.min(20, p.maxPerOrder || 5),
    };
  }).filter(Boolean);
};

exports.getCart = async (req, res, next) => {
  try {
    const c = await require('../models/Client').findById(req.client._id).select('+shopCart').lean();
    const rows = (c && c.shopCart) || [];
    const products = rows.length ? await Product.find({ _id: { $in: rows.map((r) => r.product) } }).lean() : [];
    res.json({ status: 'success', data: cartLinesOf(rows, products, req) });
  } catch (e) { next(e); }
};

/** Replace the basket. Unknown products are dropped, a product appears once,
    quantities are whole numbers from 1 to 20, and twenty lines at most. */
exports.putCart = async (req, res, next) => {
  try {
    const items = Array.isArray(req.body && req.body.items) ? req.body.items : [];
    const merged = new Map();
    items.slice(0, 40).forEach((it) => {
      const id = String((it && it.productId) || '');
      const q = Math.floor(Number(it && it.qty));
      if (!mongoose.isValidObjectId(id) || !(q >= 1)) return;
      merged.set(id, Math.min(20, (merged.get(id) || 0) + q));
    });
    const ids = [...merged.keys()].slice(0, 20);
    const products = ids.length ? await Product.find({ _id: { $in: ids } }).lean() : [];
    const known = new Set(products.map((p) => String(p._id)));
    const rows = ids.filter((id) => known.has(id)).map((id) => ({ product: id, qty: merged.get(id) }));
    await require('../models/Client').updateOne({ _id: req.client._id }, { $set: { shopCart: rows } });
    res.json({ status: 'success', data: cartLinesOf(rows, products, req) });
  } catch (e) { next(e); }
};

/* ══ CLIENT: orders ═════════════════════════════════════════════════════════ */

const cleanText = (v, max) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, max);

exports.createOrder = async (req, res, next) => {
  try {
    /* THE SWITCH. Orders already placed can still be paid; new ones wait
       until the shop is open. */
    if (!(await shopSettings()).checkoutOpen) {
      return res.status(503).json({ status: 'fail', code: 'CHECKOUT_CLOSED',
        message: 'Ordering opens soon. Your basket is kept for you until then.' });
    }
    const placeMode = (await paymentMode()).mode;
    const manualHold = placeMode === 'manual';
    const basket = Array.isArray(req.body && req.body.items) ? req.body.items : [];
    const d = (req.body && req.body.delivery) || {};
    const delivery = {
      name: cleanText(d.name || req.client.fullName, 120),
      phone: cleanText(d.phone || req.client.phone, 20),
      address: cleanText(d.address, 300),
      state: cleanText(d.state, 60),
      notes: cleanText(d.notes, 300),
    };
    if (!delivery.name || !delivery.phone || !delivery.address || !delivery.state) {
      return res.status(400).json({ status: 'fail', code: 'DELIVERY_REQUIRED',
        message: 'Add a name, a phone number, an address and a state for the delivery.' });
    }

    const ids = basket.map((b) => String(b && b.productId)).filter((id) => mongoose.isValidObjectId(id));
    const products = ids.length ? await Product.find({ _id: { $in: ids } }).lean() : [];
    const q = priceBasket(basket.filter((b) => mongoose.isValidObjectId(String(b && b.productId))), products);
    if (!q.ok) {
      return res.status(409).json({ status: 'fail', code: 'BASKET_CHANGED',
        message: (q.problems[0] && q.problems[0].message) || 'Something in your basket has changed.',
        data: quoteView(q, req) });
    }

    const failed = await holdStock(q.lines);
    if (failed) {
      const fresh = await Product.find({ _id: { $in: ids } }).lean();
      return res.status(409).json({ status: 'fail', code: 'BASKET_CHANGED',
        message: 'Somebody has just bought the last of something in your basket.',
        data: quoteView(priceBasket(basket, fresh), req) });
    }

    let order;
    for (let attempt = 0; attempt < 4 && !order; attempt += 1) {
      try {
        order = await ShopOrder.create({
          number: orderNumber(),
          client: req.client._id,
          items: q.lines.map((l) => ({
            product: l.productId, slug: l.slug, name: l.name, image: l.image,
            unitNaira: l.unitNaira, qty: l.qty, lineNaira: l.lineNaira,
          })),
          subtotalNaira: q.subtotalNaira,
          deliveryNaira: q.deliveryNaira,
          totalNaira: q.totalNaira,
          delivery,
          stockHeld: true,
          /* A bank transfer to the company account is confirmed by a person,
             so with Paystack off the units are held for longer. */
          expiresAt: new Date(Date.now() + (manualHold ? SHOP_MANUAL_HOLD_MIN : SHOP_HOLD_MIN) * 60000),
          history: [{ status: 'pending_payment', note: 'Order placed', by: 'client' }],
        });
      } catch (e) {
        if (!(e && e.code === 11000)) { await releaseLines(q.lines); throw e; }
      }
    }
    if (!order) { await releaseLines(q.lines); throw new Error('Could not allocate an order number'); }

    /* THE CHECKOUT, when Paystack is how EBUTECH collects right now. Its
       absence is a degraded mode, not an error: the order exists, EBUPAY can
       still pay it, and with Paystack switched off the order carries the
       company account to pay into (orderView). */
    if (placeMode === 'paystack' && req.client.email) {
      try { await openCheckout(order, req); } catch (e) {
        logger.warn(`Shop: Paystack checkout for ${order.number} failed: ${e.message}`);
      }
    }

    res.status(201).json({ status: 'success', data: orderView(order, req) });
  } catch (e) { next(e); }
};

exports.myOrders = async (req, res, next) => {
  try {
    sweepLapsed().catch(() => {});
    const rows = await ShopOrder.find({ client: req.client._id }).sort({ createdAt: -1 }).limit(100).lean();
    res.json({ status: 'success', results: rows.length, data: rows.map((o) => orderView(o, req)) });
  } catch (e) { next(e); }
};

/* SCOPED TO THE ACCOUNT. An order number is short and guessable; it opens the
   caller's own order or nothing (and "nothing" is the same 404 whether the
   number exists or not, rule 7). */
exports.getOrder = async (req, res, next) => {
  try {
    let o = await ShopOrder.findOne({ number: String(req.params.number || '').toUpperCase(), client: req.client._id }).lean();
    if (!o) return res.status(404).json({ status: 'fail', message: 'We could not find that order.' });
    if (await confirmWithPaystack(o)) o = await ShopOrder.findById(o._id).lean();
    const view = orderView(o, req);
    /* The latest bank transfer to the company account for it (Paystack off,
       utils/payments/manual.js), so the order can say Pending, Processing or
       Paid and open the payment page. */
    const m = await PaymentAttempt.findOne({
      source: 'manual', purpose: 'order', target: o.number, client: req.client._id, status: { $ne: 'rejected' },
    }).sort({ createdAt: -1 }).select('reference status manual.sentAt').lean().catch(() => null);
    view.payment.manualPayment = m ? { reference: m.reference, status: m.status, sentAt: (m.manual && m.manual.sentAt) || null } : null;
    res.json({ status: 'success', data: view });
  } catch (e) { next(e); }
};

/* ── Asking Paystack, when the webhook has not arrived ───────────────────
   The webhook is how an order is normally settled. But somebody who has just
   paid comes straight back to the order page, and a webhook can be seconds
   late or, on a bad day, lost. So opening an unpaid order that has a Paystack
   reference asks Paystack directly, at most once every 15 seconds per order,
   and settles it through the same markOrderPaid (amount checked) if the
   money is there. Best effort: any failure simply leaves the order as it was. */
const lastAsked = new Map();
async function confirmWithPaystack(o) {
  try {
    if (o.status !== 'pending_payment' || o.payment.status === 'paid' || !o.payment.reference) return false;
    if (!paystack.paystackEnabled()) return false;
    const key = String(o._id);
    const now = Date.now();
    if (now - (lastAsked.get(key) || 0) < 15000) return false;
    lastAsked.set(key, now);
    if (lastAsked.size > 5000) lastAsked.clear();
    const tx = await paystack.verifyTransaction(o.payment.reference);
    if (!tx || tx.status !== 'success') return false;
    const r = await markOrderPaid(o, {
      channel: tx.channel || 'card',
      gatewayReference: o.payment.reference,
      amountKobo: Number(tx.amount) || 0,
    });
    return !!(r && r.ok && !r.already);
  } catch (e) {
    return false;
  }
}

exports.cancelOrder = async (req, res, next) => {
  try {
    /* The hold is cleared IN THE SAME UPDATE that cancels, and the document
       from before it says whether there were units to give back, so a
       cancel racing the lapse sweep can never return the same units twice. */
    const before = await ShopOrder.findOneAndUpdate(
      { number: String(req.params.number || '').toUpperCase(), client: req.client._id,
        status: 'pending_payment', 'payment.status': 'unpaid' },
      { $set: { status: 'cancelled', expiresAt: null, stockHeld: false },
        $push: { history: { status: 'cancelled', note: 'Cancelled by you', by: 'client' } } },
      { new: false },
    );
    if (!before) {
      return res.status(409).json({ status: 'fail', message: 'This order can no longer be cancelled here. Contact us and we will help.' });
    }
    if (before.stockHeld) await releaseLines(before.items);
    const o = await ShopOrder.findById(before._id).lean();
    res.json({ status: 'success', data: orderView(o, req) });
  } catch (e) { next(e); }
};

/** A new card or bank-transfer checkout for an order still waiting for
    payment: the first one was closed, failed, or never opened because
    Paystack was down when the order was placed. */
exports.startCheckout = async (req, res, next) => {
  try {
    const o = await ShopOrder.findOne({ number: String(req.params.number || '').toUpperCase(), client: req.client._id });
    if (!o) return res.status(404).json({ status: 'fail', message: 'We could not find that order.' });
    if (o.payment.status === 'paid') {
      return res.json({ status: 'success', data: { alreadyPaid: true, checkoutUrl: null } });
    }
    if (o.status !== 'pending_payment') {
      return res.status(409).json({ status: 'fail', message: 'This order is no longer waiting for payment.' });
    }
    if ((await paymentMode()).mode === 'manual') return res.status(409).json(PAYSTACK_OFF);
    if (!paystack.paystackEnabled()) {
      return res.status(503).json({ status: 'fail', code: 'CARD_UNAVAILABLE',
        message: 'Card and transfer payments are not available right now. You can pay from your EBUPAY balance.' });
    }
    if (!req.client.email) {
      return res.status(409).json({ status: 'fail', code: 'EMAIL_REQUIRED',
        message: 'Add an email address to your account to pay by card or transfer.' });
    }
    const checkoutUrl = await openCheckout(o, req);
    if (!checkoutUrl) throw new Error('Paystack returned no checkout address');
    res.json({ status: 'success', data: { checkoutUrl } });
  } catch (e) {
    logger.warn(`Shop startCheckout(${req.params.number}) failed: ${e.message}`);
    res.status(502).json({ status: 'fail', message: 'We could not open the payment page. Please try again.' });
  }
};

/** Pay an order from the client's EBUPAY balance. The same five failsafes as
    paying a job (walletController.payJob): owned, payable, server amount,
    PIN, and a one-time reference so it can be debited exactly once. */
exports.payWithWallet = async (req, res, next) => {
  const number = String(req.params.number || '').toUpperCase();
  try {
    const o = await ShopOrder.findOne({ number, client: req.client._id });
    if (!o) return res.status(404).json({ status: 'fail', message: 'We could not find that order.' });
    if (o.payment.status === 'paid') {
      return res.json({ status: 'success', data: { alreadyPaid: true, order: orderView(o, req) } });
    }
    if (o.status !== 'pending_payment') {
      return res.status(409).json({ status: 'fail', message: 'This order is no longer waiting for payment.' });
    }

    const w = await wallet.getOrCreateWallet(req.client._id);
    const amountKobo = toKobo(o.totalNaira);
    wallet.assertAmount(amountKobo, 'order total');
    if (!w.pinSetAt) {
      return res.status(428).json({ status: 'fail', code: 'PIN_REQUIRED',
        message: 'Create a payment PIN first: Account, then Settings, then Payment settings.' });
    }
    // 403 for a wrong PIN, never 401: see walletController.payJob.
    const pin = await wallet.verifyPin(w._id, req.body && req.body.pin);
    if (!pin.ok) {
      return res.status(pin.reason === 'locked' ? 429 : 403).json({
        status: 'fail',
        code: pin.reason === 'locked' ? 'PIN_LOCKED' : 'PIN_WRONG',
        message: pin.reason === 'locked'
          ? 'Too many wrong tries. Try again in 15 minutes.'
          : `That PIN is not right. ${pin.remaining} ${pin.remaining === 1 ? 'try' : 'tries'} left.`,
      });
    }

    const reference = `SHOP:${o.number}`;
    const move = await wallet.debit({
      walletId: w._id, clientId: req.client._id, amountKobo, reference,
      kind: 'payment', channel: 'ebupay', note: `EBUTECH STORE order ${o.number}`,
    });
    if (!move.ok) {
      const fresh = await Wallet.findById(w._id);
      if (move.reason === 'attempt_in_flight') {
        return res.status(409).json({ status: 'fail', code: 'PAYMENT_IN_FLIGHT',
          message: 'That payment is already going through. Give it a moment.' });
      }
      const shortKobo = Math.max(0, amountKobo - ((fresh && fresh.balanceKobo) || 0));
      return res.status(402).json({
        status: 'fail',
        code: move.reason === 'frozen' ? 'WALLET_FROZEN' : 'INSUFFICIENT_FUNDS',
        message: move.reason === 'frozen'
          ? 'This wallet is on hold. Please contact us.'
          : `You need ₦${wallet.koboToNaira(shortKobo).toLocaleString('en-NG')} more in EBUPAY.`,
        data: { shortfall: wallet.koboToNaira(shortKobo) },
      });
    }

    const settled = await markOrderPaid(o, { channel: 'ebupay', gatewayReference: reference });
    /* PAID ANOTHER WAY IN THE MEANTIME (a card or a transfer won the claim):
       the balance must not pay it twice, so the debit goes straight back. */
    if (settled.ok && settled.already) {
      const now = await ShopOrder.findById(o._id).lean();
      if (!(now && now.payment && now.payment.gatewayReference === reference)) {
        await wallet.reverse({ walletId: w._id, clientId: req.client._id, originalReference: reference,
          note: 'This order was already paid. Returned to your balance' })
          .catch((e) => logger.error(`Shop: REVERSAL FAILED for ${o.number}: ${e.message}`));
        return res.json({ status: 'success', data: { alreadyPaid: true, order: orderView(now, req) } });
      }
    }
    if (!settled.ok) {
      // The money moved and the order did not: give it straight back.
      await wallet.reverse({ walletId: w._id, clientId: req.client._id, originalReference: reference,
        note: 'Order payment could not be completed. Returned to your balance' })
        .catch((e) => logger.error(`Shop: REVERSAL FAILED for ${o.number}: ${e.message}`));
      return res.status(500).json({ status: 'fail', message: 'We could not complete that payment. Your balance has not been charged.' });
    }
    const fresh = await ShopOrder.findById(o._id).lean();
    res.json({ status: 'success', data: { paid: true, order: orderView(fresh, req) } });
  } catch (e) {
    logger.error(`Shop payWithWallet(${number}) failed: ${e.message}`);
    next(e);
  }
};

/* ══ THE WEBHOOK BRANCH ══════════════════════════════════════════════════════
   Called from paymentController.handleWebhook for any charge whose reference
   starts EBUS-, before job matching, so a shop payment can never be claimed by
   a booking with the same amount. Returns true when it handled the event. */
exports.handleShopCharge = async (data) => {
  const reference = String((data && data.reference) || '');
  if (!/^EBUS-/i.test(reference)) return false;
  const meta = (data && data.metadata) || {};
  const o = (meta.orderId && mongoose.isValidObjectId(meta.orderId)
    ? await ShopOrder.findById(meta.orderId) : null)
    || await ShopOrder.findOne({ 'payment.reference': reference });
  /* Money that cannot pay the order is held for a person
     (utils/payments/attempts.holdForReview), never dropped. Errors throw, so
     the stored webhook event is retried (utils/payments/webhooks.js). */
  const { holdForReview } = require('../utils/payments/attempts');
  if (!o) {
    logger.error(`Shop: a payment arrived for ${reference} and no order matches it; held for review`);
    await holdForReview(data, { code: 'UNMATCHED', reason: `No order matches ${reference}` });
    return 'review:order_unmatched';
  }
  const forOrder = { client: o.client || null, purpose: 'order', target: o.number, expectedKobo: toKobo(o.totalNaira) };
  if (String(data.currency || 'NGN').toUpperCase() !== 'NGN') {
    await holdForReview(data, { ...forOrder, code: 'WRONG_CURRENCY', reason: `Order ${o.number} paid in ${data.currency}` });
    return 'review:wrong_currency';
  }
  const out = await markOrderPaid(o, {
    channel: data.channel || 'card',
    gatewayReference: reference,
    amountKobo: Number(data.amount) || 0,
  });
  if (!out.ok && out.reason === 'amount_mismatch') {
    const received = Number(data.amount) || 0;
    await holdForReview(data, { ...forOrder, code: received < forOrder.expectedKobo ? 'UNDERPAID' : 'OVERPAID',
      reason: `Paid ${received / 100} naira for order ${o.number} totalling ${o.totalNaira}` });
    return 'review:amount_mismatch';
  }
  if (out.ok && out.already) {
    const now = await ShopOrder.findById(o._id).lean();
    const by = now && now.payment ? String(now.payment.gatewayReference || '') : '';
    if (by === reference) return 'order:already_paid_by_this';
    if (!now || !now.payment || now.payment.status !== 'paid') {
      await holdForReview(data, { ...forOrder, code: 'TARGET_NOT_PAYABLE', reason: `Order ${o.number} could not take a payment (${now ? now.status : 'gone'})` });
      return 'review:not_payable';
    }
    logger.error(`Shop: order ${o.number} was already paid (${by || 'unknown'}); a second payment ${reference} arrived. Held for review.`);
    await holdForReview(data, { ...forOrder, code: 'PAID_ELSEWHERE', reason: `Order ${o.number} was already paid` });
    return 'review:paid_elsewhere';
  }
  return out.ok ? 'order:paid' : `order:not_paid:${out.reason}`;
};

/* ══ ADMIN ══════════════════════════════════════════════════════════════════ */

const PRODUCT_FIELDS = ['slug', 'name', 'tagline', 'description', 'highlights', 'specs', 'images',
  'priceNaira', 'compareAtNaira', 'deliveryFeeNaira', 'deliveryNote', 'warranty', 'stock',
  'maxPerOrder', 'active', 'sortOrder', 'promo'];

const PROMO_LABELS = ['hot', 'trending', 'new'];

function pickProduct(body) {
  const out = {};
  PRODUCT_FIELDS.forEach((k) => { if (body && body[k] !== undefined) out[k] = body[k]; });
  // An empty stock box means "not counted", which is null, not zero.
  if (out.stock === '') out.stock = null;
  if (out.compareAtNaira === '' || out.compareAtNaira === 0) out.compareAtNaira = null;
  /* The offer, rebuilt from its three fields: nothing else rides in on it. */
  if (out.promo !== undefined) {
    const pr = out.promo && typeof out.promo === 'object' ? out.promo : {};
    out.promo = {
      on: pr.on === true,
      label: PROMO_LABELS.includes(pr.label) ? pr.label : 'hot',
      headline: typeof pr.headline === 'string' ? pr.headline.trim().slice(0, 90) : '',
    };
  }
  /* PHOTOGRAPHS ARE REORDERED OR REMOVED HERE, NEVER ADDED: a new one comes
     through the upload route, so a URL typed into a request cannot become a
     product photo. Only entries already on the product survive. */
  if (out.images !== undefined) {
    out.images = (Array.isArray(out.images) ? out.images : [])
      .filter((i) => i && typeof i.url === 'string')
      .map((i) => ({ url: i.url, publicId: i.publicId || null }));
  }
  return out;
}

exports.adminListProducts = async (req, res, next) => {
  try {
    const rows = await Product.find({}).sort({ sortOrder: 1, createdAt: -1 }).lean();
    res.json({ status: 'success', results: rows.length, data: rows.map((p) => Object.assign(productView(p, req), {
      active: p.active,
      stock: p.stock,
      sortOrder: p.sortOrder || 0,
      images: adminImages(p, req),
      // What it still needs before Home and the offer popup will show it.
      showcase: Object.assign(showcaseView(p), { missing: showcaseOfDoc(p).missing }),
      // The editor needs the switch as stored, not only the public view.
      promoSettings: {
        on: !!(p.promo && p.promo.on),
        label: (p.promo && p.promo.label) || 'hot',
        headline: (p.promo && p.promo.headline) || '',
      },
    })) });
  } catch (e) { next(e); }
};

const priced = (v) => Number.isInteger(Number(v)) && Number(v) > 0;

/** The dashboard's view of the photographs: the ORIGINAL address (which is
    what a reorder or a removal sends back, and what is matched), plus a small
    thumbnail to draw. */
function adminImages(p, req) {
  return (p.images || []).map((i) => {
    const abs = imageUrl(i.url, req);
    return { url: abs, thumb: productImageUrl(abs, 200), publicId: i.publicId || null };
  });
}

exports.adminCreateProduct = async (req, res, next) => {
  try {
    const body = pickProduct(req.body);
    delete body.images; // photographs arrive through the upload route only
    if (body.active === true && !priced(body.priceNaira)) {
      return res.status(400).json({ status: 'fail', message: 'Set a price before putting this product on sale.' });
    }
    const p = await Product.create(body);
    res.status(201).json({ status: 'success', data: p });
  } catch (e) {
    if (e && e.code === 11000) return res.status(409).json({ status: 'fail', message: 'Another product already uses that address.' });
    if (e && e.name === 'ValidationError') return res.status(400).json({ status: 'fail', message: e.message });
    next(e);
  }
};

exports.adminUpdateProduct = async (req, res, next) => {
  try {
    const patch = pickProduct(req.body);
    /* NOT LIVE WITHOUT A PRICE. Switching on a product that cannot be priced
       would put a "Buy" button on something the quote then refuses. */
    if (patch.active === true) {
      const cur = await Product.findById(req.params.id).lean();
      const price = patch.priceNaira !== undefined ? patch.priceNaira : cur && cur.priceNaira;
      if (!priced(price)) {
        return res.status(400).json({ status: 'fail', message: 'Set a price before putting this product on sale.' });
      }
    }
    if (patch.images !== undefined) {
      /* The list comes back in the order the admin wants, made of photographs
         the product already has. The dashboard is sent absolute addresses
         (imageUrl), so a disk photo is matched on its /uploads path. */
      const cur = await Product.findById(req.params.id).select('images').lean();
      if (!cur) return res.status(404).json({ status: 'fail', message: 'No such product.' });
      /* Matched on the stored address: a disk photo by its /uploads path, a
         Cloudinary one with any delivery transformation taken off, so an
         address that came back resized still finds its photograph. */
      const bare = (u) => String(u || '')
        .replace(/^https?:\/\/[^/]+(?=\/uploads\/)/, '')
        .replace(/\/image\/upload\/(?:[a-z]{1,3}_[^/,]+(?:,[a-z]{1,3}_[^/,]+)*\/)/, '/image/upload/');
      const byUrl = new Map((cur.images || []).map((i) => [bare(i.url), i]));
      patch.images = patch.images.map((i) => byUrl.get(bare(i.url))).filter(Boolean);
      const kept = new Set(patch.images.map((i) => bare(i.url)));
      (cur.images || []).filter((i) => !kept.has(bare(i.url)) && i.publicId).forEach((i) => {
        require('../utils/cloudinary').destroy(i.publicId).catch(() => {});
      });
    }
    const p = await Product.findByIdAndUpdate(req.params.id, patch, { new: true, runValidators: true });
    if (!p) return res.status(404).json({ status: 'fail', message: 'No such product.' });
    // Who changed what on a product page, for the record: a price is money.
    logger.info(`Shop: ${(req.admin && req.admin.email) || 'admin'} changed ${p.slug}: ${Object.keys(patch).join(', ')}`);
    res.json({ status: 'success', data: p });
  } catch (e) {
    if (e && e.code === 11000) return res.status(409).json({ status: 'fail', message: 'Another product already uses that address.' });
    if (e && e.name === 'ValidationError') return res.status(400).json({ status: 'fail', message: e.message });
    next(e);
  }
};

/** Add a photograph. The file arrives through middleware/avatarUpload's
    product parser (an image type we allow, resized, on Cloudinary when it is
    configured and on disk when not). Eight at most. */
exports.adminAddPhoto = async (req, res, next) => {
  try {
    const f = req.file;
    const stored = f.provider === 'cloudinary' ? f.url : `/uploads/avatars/${f.filename}`;
    const p = await Product.findOneAndUpdate(
      { _id: req.params.id, 'images.7': { $exists: false } },
      { $push: { images: { url: stored, publicId: f.publicId || null } } },
      { new: true },
    );
    if (!p) {
      const exists = await Product.exists({ _id: req.params.id });
      return res.status(exists ? 409 : 404).json({ status: 'fail',
        message: exists ? 'A product holds up to eight photographs. Remove one first.' : 'No such product.' });
    }
    res.status(201).json({ status: 'success', data: Object.assign(productView(p, req), { images: adminImages(p, req) }) });
  } catch (e) { next(e); }
};

/** The switch, for the dashboard. */
exports.adminGetSettings = async (req, res, next) => {
  try {
    settingsAt = 0; // always the stored answer here, never the cache
    res.json({ status: 'success', data: await shopSettings() });
  } catch (e) { next(e); }
};

/** Open or close the shop for new orders. Main admin only (routes). */
exports.adminSetSettings = async (req, res, next) => {
  try {
    const open = req.body && req.body.checkoutOpen === true;
    const by = (req.admin && (req.admin.email || req.admin.name)) || 'admin';
    await ShopSettings.findByIdAndUpdate('shop',
      { $set: { checkoutOpen: open, changedBy: by, changedAt: new Date() } },
      { upsert: true, new: true });
    settingsAt = 0;
    logger.info(`Shop: ${by} ${open ? 'OPENED' : 'closed'} checkout`);
    res.json({ status: 'success', data: await shopSettings() });
  } catch (e) { next(e); }
};

exports.adminListOrders = async (req, res, next) => {
  try {
    sweepLapsed().catch(() => {});
    const q = {};
    if (req.query.status) q.status = String(req.query.status);
    const rows = await ShopOrder.find(q).sort({ createdAt: -1 }).limit(200)
      .populate('client', 'fullName email phone').lean();
    res.json({ status: 'success', results: rows.length, data: rows.map((o) => Object.assign(orderView(o, req), {
      client: o.client ? { name: o.client.fullName, email: o.client.email, phone: o.client.phone } : null,
      needsAttention: o.needsAttention || null,
      // The staff view carries WHO made each move; the client's does not.
      history: (o.history || []).map((h) => ({ status: h.status, at: h.at, note: h.note || '', by: h.by || null })),
    })) });
  } catch (e) { next(e); }
};

/** Move an order on: processing, shipped (with a tracking line), delivered,
    or cancelled. Only along the lifecycle in utils/shopPricing (canMove). */
exports.adminUpdateOrder = async (req, res, next) => {
  try {
    const to = String((req.body && req.body.status) || '');
    if (to === 'cancelled' && !(req.admin && req.admin.role === 'admin')) {
      return res.status(403).json({ status: 'fail', message: 'Only the main admin can cancel an order.' });
    }
    const o = await ShopOrder.findOne({ number: String(req.params.number || '').toUpperCase() });
    if (!o) return res.status(404).json({ status: 'fail', message: 'No such order.' });
    if (!canMove(o.status, to) || to === 'paid') {
      return res.status(409).json({ status: 'fail', message: `An order that is ${o.status} cannot become ${to}.` });
    }
    const note = cleanText(req.body && req.body.note, 300);
    const set = Object.assign({ status: to },
      to === 'shipped' && note ? { trackingNote: note } : {},
      to === 'cancelled' ? { stockHeld: false, expiresAt: null } : {});
    /* A CANCELLED ORDER GIVES ITS UNITS BACK, decided from the document as it
       was before this update (the hold is cleared in the same statement), so
       it happens once. Money already paid is refunded by a person (refunds
       are manual by policy); the history says so. */
    const histNote = to === 'cancelled' && o.payment.status === 'paid'
      ? (note ? `${note}. ` : '') + 'Paid order: refund by hand'
      : note;
    const before = await ShopOrder.findOneAndUpdate(
      { _id: o._id, status: o.status },
      { $set: set, $push: { history: { status: to, note: histNote,
        by: (req.admin && (req.admin.email || req.admin.name)) || 'admin' } } },
      { new: false },
    );
    if (!before) return res.status(409).json({ status: 'fail', message: 'The order changed while you were looking. Reload it.' });
    if (to === 'cancelled' && before.stockHeld) await releaseLines(before.items);
    const moved = await ShopOrder.findById(o._id).lean();

    if (to === 'shipped' || to === 'delivered') {
      try {
        const { notifyClient } = require('../utils/push');
        await notifyClient(moved.client, {
          title: 'EBUTECH',
          body: to === 'shipped' ? 'Your EBUTECH order is on its way.' : 'Your EBUTECH order has been delivered.',
          data: { type: 'shop_order', number: moved.number },
        });
      } catch (e) { logger.warn(`Shop push failed for ${moved.number}: ${e.message}`); }
    }

    /* CANCELLED BY EBUTECH, THE CLIENT IS TOLD (NEW-68). It used to happen in
       silence: an order paid for and then cancelled by staff looked, to the
       person who paid, exactly like an order still being processed. A paid
       one says a person will be in touch about the money, because refunds are
       manual by policy and saying "refunded" before it has moved is the one
       thing that cannot be walked back. No amount, no name: rule 5. */
    if (to === 'cancelled') {
      try {
        const { notifyClient } = require('../utils/push');
        await notifyClient(moved.client, {
          title: 'EBUTECH',
          body: before.payment && before.payment.status === 'paid'
            ? 'Your EBUTECH order was cancelled. We will contact you about your refund.'
            : 'Your EBUTECH order was cancelled.',
          data: { type: 'shop_order', number: moved.number },
        });
      } catch (e) { logger.warn(`Shop push failed for ${moved.number}: ${e.message}`); }
    }
    res.json({ status: 'success', data: orderView(moved, req) });
  } catch (e) { next(e); }
};

/* Exported for the timer in server.js and for scripts/check-shop.js. */
exports.sweepLapsed = sweepLapsed;
exports.markOrderPaid = markOrderPaid;
exports._productView = productView;
exports._orderView = orderView;
exports._holdStock = holdStock;
exports._resetSettings = () => { settingsAt = 0; settingsCache = null; };
