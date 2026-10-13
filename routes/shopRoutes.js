// routes/shopRoutes.js
// /api/shop: the EBUTECH shop, EBUTECH's own products (the solar tank first).
//
// The catalogue and the quote are public, because a visitor may look at a
// product and its price before they have an account. Everything that makes or
// reads an ORDER is behind protectClient: there is no such thing as an
// anonymous order, for the same reason there is no anonymous wallet.
//
// The admin half lives under /api/admin/shop (routes/adminRoutes.js), behind
// protect + restrictTo('admin').

'use strict';

const express = require('express');
const rateLimit = require('express-rate-limit');
const router = express.Router();
const { requireEbupay } = require('../utils/ebupayAccess');

const shop = require('../controllers/shopController');
const { protectClient } = require('../middleware/clientAuth');

/* KEYED BY ACCOUNT, NOT BY IP, for the reason written out in clientRoutes.js:
   Nigerian carriers put thousands of subscribers behind one address. */
const byClient = (req) => (req.client && req.client._id ? `c:${req.client._id}` : 'anon');

/* Placing an order holds stock and may call Paystack. Twenty an hour is far
   past what a person buying a generator does, and it stops a script from
   holding every unit on the shelf with orders it never pays. */
const orderLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 20,
  keyGenerator: byClient,
  message: { status: 'fail', message: 'Please try again in a little while.' },
  standardHeaders: true,
  legacyHeaders: false,
});

/* Paying from EBUPAY checks a four-digit PIN, so it gets the wallet's budget. */
const payLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 20,
  keyGenerator: byClient,
  message: { status: 'fail', message: 'Too many attempts. Please try again in a few minutes.' },
  standardHeaders: true,
  legacyHeaders: false,
});

// ── The catalogue (public) ──────────────────────────────────────────────────
router.get('/products', shop.listProducts);
router.get('/promo', shop.promo);
router.get('/products/:slug', shop.getProduct);
router.post('/quote', shop.quote);

// ── The basket, following the person between app and website ────────────────
router.get('/cart', protectClient, shop.getCart);
router.put('/cart', protectClient, shop.putCart);

// ── Orders (signed in) ──────────────────────────────────────────────────────
router.post('/orders', protectClient, orderLimiter, shop.createOrder);
router.get('/orders', protectClient, shop.myOrders);
router.get('/orders/:number', protectClient, shop.getOrder);
router.post('/orders/:number/checkout', protectClient, orderLimiter, shop.startCheckout);
router.post('/orders/:number/cancel', protectClient, shop.cancelOrder);
// EBUPAY is behind the pilot gate (utils/ebupayAccess.js); card is not.
router.post('/orders/:number/pay-wallet', protectClient, requireEbupay, payLimiter, shop.payWithWallet);

module.exports = router;
