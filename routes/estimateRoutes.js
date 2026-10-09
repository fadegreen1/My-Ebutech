// routes/estimateRoutes.js
// Public: the building types, and what a selection costs in one of them.
//
// Mounted at /api (not /api/services) because this answers a different question
// from the catalogue — what it COSTS rather than what EBUTECH sells — and
// because all three booking surfaces read it. See controllers/estimateController.js.

'use strict';

const express = require('express');
const rateLimit = require('express-rate-limit');

const estimateController = require('../controllers/estimateController');

const router = express.Router();

/* Roomier than the contact form and tighter than nothing. A client comparing
   options legitimately asks this several times — tick a service, see the
   number, tick another — so the budget has to survive somebody actually using
   the form. It reads two collections and writes nothing. */
const estimateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 120,
  message: { status: 'fail', message: 'Too many price checks. Please try again in a few minutes.' },
  standardHeaders: true,
  legacyHeaders: false,
});

router.get('/property-types', estimateController.getPropertyTypes);
router.post('/estimate', estimateLimiter, estimateController.getEstimate);

module.exports = router;
