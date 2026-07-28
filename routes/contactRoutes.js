// routes/contactRoutes.js

const express = require('express');
const router = express.Router();
const contactController = require('../controllers/contactController');
const { contactFormRules, validate } = require('../middleware/validators');
const { uploadAttachments } = require('../middleware/upload');
const rateLimit = require('express-rate-limit');

// Stricter rate limit on contact form: 5 submissions per 15 minutes per IP
const contactLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 5,
  message: {
    status: 'fail',
    message: 'Too many form submissions from this IP. Please try again in 15 minutes.',
  },
  standardHeaders: true,
  legacyHeaders: false,
});

/**
 * POST /api/contact
 * Submit the Service Request Form. Sent as multipart/form-data so optional
 * photo/document attachments can ride alongside the text fields.
 */
router.post(
  '/',
  contactLimiter,
  uploadAttachments,
  contactFormRules,
  validate,
  contactController.submitContactForm
);

// Public booking-status lookup by tracking code. Rate-limited so a random code
// can't be brute-forced (30 lookups / 15 min / IP).
const trackLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 30,
  message: { status: 'fail', message: 'Too many lookups. Please try again in a few minutes.' },
  standardHeaders: true,
  legacyHeaders: false,
});
router.get('/track/:code', trackLimiter, contactController.trackInquiry);

// Submit the client's rating for a completed job (one per job).
const rateLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 20,
  message: { status: 'fail', message: 'Too many attempts. Please try again later.' },
  standardHeaders: true,
  legacyHeaders: false,
});
router.post('/track/:code/rate', rateLimiter, contactController.submitRating);

module.exports = router;
