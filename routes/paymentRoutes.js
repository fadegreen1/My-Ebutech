// routes/paymentRoutes.js
// Public payment endpoints: Paystack webhook (signature-verified) + a
// tracking-code payment-status lookup for the client's pay screen.

const express = require('express');
const rateLimit = require('express-rate-limit');
const router = express.Router();

const paymentController = require('../controllers/paymentController');

// The webhook signature is computed over the RAW request body, so parse it as a
// raw Buffer here (the global JSON parser skips this path — see app.js).
router.post('/webhook', express.raw({ type: '*/*', limit: '1mb' }), paymentController.handleWebhook);

// Client pay screen polls this for the current payment state.
const statusLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 60,
  message: { status: 'fail', message: 'Too many requests. Please try again shortly.' },
  standardHeaders: true,
  legacyHeaders: false,
});
router.get('/:code/status', statusLimiter, paymentController.getPaymentStatus);

// Receipt for a paid job (app + shareable web receipt page).
router.get('/:code/receipt', statusLimiter, paymentController.getReceipt);

module.exports = router;
