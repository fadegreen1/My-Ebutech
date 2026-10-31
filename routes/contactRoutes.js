// routes/contactRoutes.js

const express = require('express');
const router = express.Router();
const contactController = require('../controllers/contactController');
const deviceController = require('../controllers/deviceController');
const clientReportController = require('../controllers/clientReportController');
const priceAdjustmentController = require('../controllers/priceAdjustmentController');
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
  // Who is signed in, if anybody: the booking records the account it was
  // made from (clientAccount), which is how the account finds it again.
  require('../middleware/clientAuth').attachClient,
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

/**
 * Hand the client their own arrival code (see the security note on
 * contactController.getArrivalCode — this must never live on GET /track/:code,
 * because the assigned worker already knows the tracking code). Tight limit:
 * this returns a secret, so it gets far less headroom than a status lookup.
 */
const arrivalCodeLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 5,
  message: { status: 'fail', message: 'Too many attempts. Please try again in a few minutes.' },
  standardHeaders: true,
  legacyHeaders: false,
});
router.post('/track/:code/arrival-code', arrivalCodeLimiter, require('../middleware/clientAuth').attachClient, contactController.getArrivalCode);

// Client-initiated cancellation (before work starts). Also identity-checked.
const cancelLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 10,
  message: { status: 'fail', message: 'Too many attempts. Please try again later.' },
  standardHeaders: true,
  legacyHeaders: false,
});
router.post('/track/:code/cancel', cancelLimiter, require('../middleware/clientAuth').attachClient, contactController.cancelBooking);

/**
 * The client picks one of the two professionals the ring offered.
 *
 * Identity-checked for the same reason as cancel and the arrival code, and more
 * strictly: it takes the booking's EMAIL only, never the phone. The assigned
 * worker holds the tracking code AND is shown the client's phone number on
 * their job screen, so accepting the phone would hand the proof to the party
 * this check exists to keep out. See contactController.chooseCandidate.
 *
 * Roomier than cancel: a client whose first pick is taken has to choose again,
 * and being locked out mid-decision would leave them staring at a spinning ring
 * with no way forward.
 */
const chooseLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 30,
  message: { status: 'fail', message: 'Too many attempts. Please try again later.' },
  standardHeaders: true,
  legacyHeaders: false,
});
router.post('/track/:code/choose', chooseLimiter, contactController.chooseCandidate);

/**
 * "I forgot one." Adds a service to a booking NOBODY IS ASSIGNED TO YET.
 *
 * Email-checked like `choose`, and for the same reason: the assigned worker
 * holds the tracking code, so a code-only caller could otherwise grow the job
 * they are about to be sent to. Shares `chooseLimiter`'s budget — both are a
 * client fiddling with a booking they have open, and a client who adds two
 * services and then picks a professional should not run out of either.
 */
router.post('/track/:code/add-service', chooseLimiter, contactController.addService);

/* ── The client's side of "something went wrong" ─────────────────────────────
 *
 * A worker could report seven kinds of problem; a client could report none,
 * and their only route was the support number at the bottom of an email —
 * which puts the complaint in a call log and nowhere near the booking.
 *
 * Email-checked like `choose` and `cancel`, and for the hardest version of
 * that reason: the assigned worker holds the tracking code (rule 4), and a
 * worker who could open a dispute against their own job in the client's name
 * could bury a real complaint by pre-empting it with a frivolous one.
 *
 * NOTHING HERE MOVES MONEY. It opens a case. Refunds are made by a person,
 * by hand — see controllers/clientReportController.js.
 */
const reportLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 10,
  message: { status: 'fail', message: 'Too many reports. Please call EBUTECH support.' },
  standardHeaders: true,
  legacyHeaders: false,
});
router.get('/track/:code/report-kinds', trackLimiter, clientReportController.getReportKinds);
router.post('/track/:code/reports', reportLimiter, clientReportController.raiseReport);

/* The client's answer to a worker's capped price adjustment. Email-checked for
   the hardest version of the usual reason: the assigned worker holds the
   tracking code, so a code-only caller here would be a worker accepting their
   own price rise. Shares `chooseLimiter` — this is the same kind of act, a
   client deciding something about a booking they have open. */
router.post('/track/:code/adjustment', chooseLimiter, priceAdjustmentController.decide);

// Register a client device for push against this booking. The tracking code is
// what authorises this, so it's rate-limited and capped per booking.
const deviceLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 20,
  message: { status: 'fail', message: 'Too many attempts. Please try again in a few minutes.' },
  standardHeaders: true,
  legacyHeaders: false,
});
router.post('/track/:code/devices', deviceLimiter, deviceController.registerBookingDevice);

/**
 * Recover bookings by email. Always answers 202 with the same message and never
 * returns booking data in the body — otherwise this would be an endpoint for
 * enumerating customers by guessing addresses. The list goes to the inbox.
 */
const recoverLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 5,
  message: { status: 'fail', message: 'Too many requests. Please try again later.' },
  standardHeaders: true,
  legacyHeaders: false,
});
router.post('/my-bookings', recoverLimiter, contactController.myBookings);

module.exports = router;
