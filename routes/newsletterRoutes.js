// routes/newsletterRoutes.js

const express = require('express');
const router = express.Router();
const rateLimit = require('express-rate-limit');
const newsletterController = require('../controllers/newsletterController');

// Limit signups to 8 per 15 minutes per IP to curb spam/abuse.
const subscribeLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 8,
  message: { status: 'fail', message: 'Too many attempts. Please try again later.' },
  standardHeaders: true,
  legacyHeaders: false,
});

/**
 * POST /api/subscribe
 * Footer newsletter signup.
 */
router.post('/', subscribeLimiter, newsletterController.subscribe);

module.exports = router;
