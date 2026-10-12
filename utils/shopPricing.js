// utils/shopPricing.js
// THE ONE PLACE A SHOP BASKET BECOMES A PRICE.
//
// The EBUTECH shop sells EBUTECH's own products (the first is the solar tank, a
// portable 5-in-1 solar generator). Money goes to EBUTECH and to nobody else,
// exactly as with a job (CLAUDE.md rule 3), and the number a client is asked to
// pay is computed HERE, on the server, from the product rows in the database.
//
// WHAT THE CLIENT SENDS IS A WISH LIST, NEVER A PRICE. A basket arrives as
// `[{ productId, qty }]`. Anything else on it (a unit price, a total, a
// discount a modified app decided it deserved) is ignored, because a figure
// that crossed the network from a phone is a figure somebody could have typed.
// The app and the website both show the quote this module returns and nothing
// they worked out themselves.
//
// PURE, so scripts/check-shop.js can run it with no database and no server:
// it takes product rows and a basket and returns lines, totals and refusals.
//
// NAIRA AS WHOLE NUMBERS. Every product price is an integer number of naira
// (the admin form refuses anything else) and Paystack is sent kobo, computed
// once at the edge with `toKobo`. No fractions of a naira are ever summed.

'use strict';

/** A basket line can never ask for more than this, whatever the product says. */
const HARD_MAX_PER_LINE = 20;
/** And a basket can hold at most this many different products. */
const MAX_LINES = 20;

const toKobo = (naira) => Math.round(Number(naira) * 100);

/**
 * Price a basket.
 *
 * @param {Array<{productId: string, qty: number}>} basket  what the client asked for
 * @param {Array<object>} products  the matching Product rows, from the database
 * @returns {{
 *   ok: boolean,
 *   lines: Array<{productId, slug, name, image, unitNaira, qty, lineNaira, deliveryFeeNaira}>,
 *   subtotalNaira: number, deliveryNaira: number, totalNaira: number,
 *   problems: Array<{productId, code, message, available?}>,
 * }}
 *
 * `ok` is false when any line cannot be sold as asked. The lines that CAN are
 * still returned, so the basket screen can show what is fine and what is not
 * rather than refusing the whole thing with one sentence.
 */
function priceBasket(basket, products) {
  const problems = [];
  const lines = [];
  const byId = new Map((products || []).map((p) => [String(p._id), p]));

  const wanted = Array.isArray(basket) ? basket : [];
  if (!wanted.length) {
    return { ok: false, lines, subtotalNaira: 0, deliveryNaira: 0, totalNaira: 0,
      problems: [{ productId: null, code: 'empty', message: 'Your basket is empty.' }] };
  }
  if (wanted.length > MAX_LINES) {
    problems.push({ productId: null, code: 'too_many_lines', message: `A basket holds up to ${MAX_LINES} products.` });
  }

  /* ONE LINE PER PRODUCT. Two lines for the same product are merged rather than
     priced twice, so a stock check cannot be dodged by splitting a quantity
     across two lines. */
  const merged = new Map();
  wanted.slice(0, MAX_LINES).forEach((w) => {
    const id = String((w && w.productId) || '');
    const qty = Math.floor(Number(w && w.qty));
    if (!id) return;
    merged.set(id, (merged.get(id) || 0) + (Number.isFinite(qty) ? qty : 0));
  });

  merged.forEach((qty, id) => {
    const p = byId.get(id);
    if (!p || !p.active) {
      problems.push({ productId: id, code: 'unavailable', message: 'This product is no longer sold.' });
      return;
    }
    const price = Number(p.priceNaira);
    if (!Number.isInteger(price) || price <= 0) {
      // A product with no usable price is not for sale, whatever `active` says.
      problems.push({ productId: id, code: 'unpriced', message: 'This product is not on sale yet.' });
      return;
    }
    const cap = Math.min(HARD_MAX_PER_LINE, Number(p.maxPerOrder) > 0 ? Number(p.maxPerOrder) : HARD_MAX_PER_LINE);
    let q = qty;
    if (!(q >= 1)) {
      problems.push({ productId: id, code: 'bad_quantity', message: 'Choose at least one.' });
      return;
    }
    if (q > cap) {
      problems.push({ productId: id, code: 'over_limit', message: `Up to ${cap} per order.`, available: cap });
      q = cap;
    }
    /* STOCK. `null` means EBUTECH does not count this product (made to order);
       a number is the units on the shelf right now, already net of other
       clients' unpaid orders (see the reservation in shopController). */
    if (p.stock !== null && p.stock !== undefined) {
      const left = Math.max(0, Math.floor(Number(p.stock) || 0));
      if (left === 0) {
        problems.push({ productId: id, code: 'out_of_stock', message: 'Out of stock.', available: 0 });
        return;
      }
      if (q > left) {
        problems.push({ productId: id, code: 'low_stock', message: `Only ${left} left.`, available: left });
        q = left;
      }
    }
    lines.push({
      productId: id,
      slug: p.slug,
      name: p.name,
      image: (p.images && p.images[0] && p.images[0].url) || null,
      unitNaira: price,
      qty: q,
      lineNaira: price * q,
      deliveryFeeNaira: Math.max(0, Math.floor(Number(p.deliveryFeeNaira) || 0)),
    });
  });

  const subtotalNaira = lines.reduce((t, l) => t + l.lineNaira, 0);
  /* ONE DELIVERY PER ORDER, at the highest fee among what is in it. A solar
     tank and its spare panel arrive in one van; charging each product's fee
     would bill the client for a second trip nobody makes. */
  const deliveryNaira = lines.length ? Math.max(...lines.map((l) => l.deliveryFeeNaira)) : 0;

  return {
    ok: problems.length === 0 && lines.length > 0,
    lines,
    subtotalNaira,
    deliveryNaira,
    totalNaira: subtotalNaira + deliveryNaira,
    problems,
  };
}

/** A short, unambiguous order number: EBS- and six characters, no 0/O or 1/I.
    CRYPTOGRAPHIC, not Math.random and not a counter: a sequential or
    predictable number is one somebody can walk, and the order routes only
    ever answer the account that owns the number, but there is no reason to
    make the walk easy. 32^6 is about a billion; a collision is retried by the
    caller against the unique index. `random` is injectable for tests. */
function orderNumber(random) {
  const A = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const pick = typeof random === 'function'
    ? () => Math.floor(random() * A.length)
    : () => require('crypto').randomInt(A.length);
  let s = '';
  for (let i = 0; i < 6; i += 1) s += A[pick()];
  return `EBS-${s}`;
}

/* THE LIFECYCLE, and the only moves allowed through it. A paid order cannot
   go back to unpaid, a delivered one cannot be cancelled from the dashboard
   (that is a refund, which is manual by policy; CLAUDE.md and PRODUCT-SPEC 5c),
   and nothing skips payment to reach the warehouse. */
const ORDER_STAGES = ['pending_payment', 'paid', 'processing', 'shipped', 'delivered', 'cancelled'];
const NEXT = {
  pending_payment: ['paid', 'cancelled'],
  paid: ['processing', 'cancelled'],
  processing: ['shipped', 'cancelled'],
  shipped: ['delivered'],
  delivered: [],
  cancelled: [],
};
const canMove = (from, to) => (NEXT[from] || []).indexOf(to) !== -1;

module.exports = {
  priceBasket,
  orderNumber,
  toKobo,
  canMove,
  ORDER_STAGES,
  HARD_MAX_PER_LINE,
  MAX_LINES,
};
