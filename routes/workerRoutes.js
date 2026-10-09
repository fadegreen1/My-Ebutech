// routes/workerRoutes.js
// Worker-portal API: auth (set-PIN via link, login, me, logout) + job lifecycle.

const express = require('express');
const rateLimit = require('express-rate-limit');
const router = express.Router();

const authController = require('../controllers/workerAuthController');
const jobController = require('../controllers/workerJobController');
const jobMessages = require('../controllers/jobMessageController');
const payoutController = require('../controllers/payoutController');
const payoutAccount = require('../controllers/workerPayoutAccountController');
const notifications = require('../controllers/notificationController');
const deviceController = require('../controllers/deviceController');
const { uploadWorkerAvatar } = require('../middleware/avatarUpload');
const { protectWorker } = require('../middleware/workerAuth');

/* ── Brute-force protection, split three ways and keyed by WORKER ──────────
 *
 * One limiter used to cover sign-in, PIN setup and "email me a link", all
 * sharing a single 15-per-15-minutes bucket keyed by IP. Two things wrong with
 * that, and a worker setting up their account hits both at once:
 *
 *   · EBUTECH's workers are in Nigeria, on carriers that put thousands of
 *     subscribers behind a handful of NAT addresses. IP-keyed, the sixteenth
 *     person to try signing in from that address in a quarter of an hour is
 *     refused because fifteen strangers went first — a lockout nobody can
 *     reproduce and everybody blames on the network.
 *   · ONE BUCKET FOR THREE DIFFERENT ACTS. A worker who mistypes their PIN a
 *     few times has spent part of the budget they need to ask for a new link,
 *     which is the one thing that would get them out of it.
 *
 * Keyed by the worker number where the request carries one, which is the thing
 * being protected. Guessing a PIN across many accounts is what the per-worker
 * lockout in workerAuthController is for — LOCK_AFTER failures and the account
 * shuts regardless of where the attempts came from.
 */
const byWorker = (req) => {
  const n = String((req.body && req.body.workerNumber) || '').trim().toUpperCase();
  return /^EBW-[A-Z0-9]{8}$/.test(n) ? `w:${n}` : `ip:${req.ip}`;
};

/** Signing in. The per-worker lockout is the real defence; this is the ceiling. */
const workerAuthLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 15,
  keyGenerator: byWorker,
  message: { status: 'fail', message: 'Too many attempts. Please try again in 15 minutes.' },
  standardHeaders: true,
  legacyHeaders: false,
});

/* Asking for a setup link. It costs an email and reveals nothing, so it is
   tighter than sign-in — but on its OWN budget, so a worker who has just
   fumbled their PIN can still ask for the link that fixes it. */
const workerSetupRequestLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 6,
  keyGenerator: byWorker,
  message: { status: 'fail', message: 'Too many requests. Please try again in a little while.' },
  standardHeaders: true,
  legacyHeaders: false,
});

/* SETTING the PIN from the link. It carries no worker number — only a 32-byte
   token — so this one is keyed by address of necessity. It is also the least
   guessable thing here, which is why the ceiling is generous: somebody typing
   a new PIN, mistyping the confirmation, and typing it again must not be told
   to come back in fifteen minutes. */
const workerSetupPinLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 30,
  message: { status: 'fail', message: 'Too many attempts. Please try again in 15 minutes.' },
  standardHeaders: true,
  legacyHeaders: false,
});

// ── Email gate (app only reveals the worker section after this passes) ───────
// Sending costs an email and reveals nothing, so it gets its own tighter limit.
const emailGateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 6,
  message: { status: 'fail', message: 'Too many requests. Please try again in a few minutes.' },
  standardHeaders: true,
  legacyHeaders: false,
});
router.post('/auth/verify-email/request', emailGateLimiter, authController.requestEmailVerification);
router.post('/auth/verify-email/confirm', workerAuthLimiter, authController.confirmEmailVerification);

// ── Auth ────────────────────────────────────────────────────────────────────
router.post('/auth/setup-pin', workerSetupPinLimiter, authController.setupPin);
router.post('/auth/request-setup', workerSetupRequestLimiter, authController.requestSetup);
router.post('/auth/login', workerAuthLimiter, authController.login);
router.get('/auth/me', protectWorker, authController.getMe);
// The worker's own profile photo (multipart, field "photo").
router.post('/me/photo', protectWorker, uploadWorkerAvatar, authController.updatePhoto);
router.patch('/me/notifications', protectWorker, authController.updateNotificationPrefs);
// The worker's own "can I take a job today". Only the worker sets it.
router.patch('/me/availability', protectWorker, authController.updateAvailability);
router.post('/auth/logout', protectWorker, authController.logout);

// ── Jobs (assigned to the logged-in worker) ──────────────────────────────────
router.get('/jobs', protectWorker, jobController.getMyJobs);
router.get('/jobs/:id', protectWorker, jobController.getJob);
router.patch('/jobs/:id/accept', protectWorker, jobController.accept);
/* Turning a job down, on two methods. POST is the contract in
   docs/BACKEND-REQUESTS.md R-4; PATCH is what every shipped app build and the
   website's worker portal already send. Dropping PATCH would leave a worker on
   an old build with no way to decline — and a worker who cannot decline is a
   worker who simply does not turn up. */
router.post('/jobs/:id/decline', protectWorker, jobController.decline);
router.patch('/jobs/:id/decline', protectWorker, jobController.decline);
router.patch('/jobs/:id/on-my-way', protectWorker, jobController.onMyWay);
// Refresh the distance/ETA mid-journey. Changes no stage — see the controller.
router.patch('/jobs/:id/position', protectWorker, jobController.updatePosition);
router.patch('/jobs/:id/arrived', protectWorker, jobController.arrived);
router.post('/jobs/:id/validate', protectWorker, jobController.validateArrival);
router.post('/jobs/:id/complete', protectWorker, jobController.complete);

/* ── The private offer (M-3) ─────────────────────────────────────────────────
 * A client booked a specialty nobody holds and this worker holds the nearest
 * trade, so they are being ASKED. Declared before the `/jobs/:id/...` routes
 * above would matter only if it collided; it does not, because the path
 * segment is `offer` and a job id cannot be that.
 *
 * Accepting puts them on the client's ring. It does NOT assign the job — the
 * client still chooses — and the response says so, because "accept" means
 * assignment everywhere else in this product.
 */
router.get('/offers', protectWorker, jobController.getMyOffers);
router.post('/jobs/:id/offer/accept', protectWorker, jobController.acceptOffer);
router.post('/jobs/:id/offer/decline', protectWorker, jobController.declineOffer);

// ── EBUCHAT ─────────────────────────────────────────────────────────────────
// The inbox. Declared before the :id route below so it cannot be captured as
// a job id.
router.get('/conversations', protectWorker, jobMessages.workerConversations);

// ── The notification feed ───────────────────────────────────────────────────
// The record of what EBUTECH told this worker. Listing it marks it read; the
// /unread route is the badge and deliberately does not.
router.get('/notifications', protectWorker, notifications.workerList);
router.get('/notifications/unread', protectWorker, notifications.workerUnread);
// Tapping a notification is reading it, and that happens without the feed ever
// being opened. Takes { ids?, jobId?, types? } and answers with what is left.
router.post('/notifications/read', protectWorker, notifications.workerMarkRead);
router.delete('/notifications/:id', protectWorker, notifications.workerRemove);

// One thread. Matters most on remote jobs, where the worker and client never
// meet — but available on every job, because "what does the gate code look
// like" is a question worth having a record of on any of them.
router.get('/jobs/:id/messages', protectWorker, jobMessages.workerList);
router.post('/jobs/:id/messages', protectWorker, jobMessages.workerSend);

// ── Earnings & payout history (worker's own, USD only) ───────────────────────
router.get('/earnings', protectWorker, payoutController.workerEarnings);

// ── Payout account (where the worker's money lands) ──────────────────────────
// Collected only after approval — an applicant never hands over bank details.
// Saving one costs the PIN and starts a 48-hour hold; see the controller.
// The resolve + save endpoints reach Paystack, so they get their own limiter:
// account-number enumeration against the bank-resolve API is a real abuse, and
// it would be on EBUTECH's Paystack account.
const payoutSetupLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 20,
  message: { status: 'fail', message: 'Too many attempts. Please try again in a few minutes.' },
  standardHeaders: true,
  legacyHeaders: false,
});
router.get('/payout', protectWorker, payoutAccount.getPayoutAccount);
router.get('/payout/banks', protectWorker, payoutAccount.getBanks);
router.post('/payout/resolve', protectWorker, payoutSetupLimiter, payoutAccount.resolvePayoutAccount);
router.post('/payout', protectWorker, payoutSetupLimiter, payoutAccount.setPayoutAccount);

// ── Push devices ─────────────────────────────────────────────────────────────
// The token may be sent in the body on DELETE too — Expo tokens contain [ ],
// which are awkward to put in a URL path.
router.post('/devices', protectWorker, deviceController.registerWorkerDevice);
router.delete('/devices/:token', protectWorker, deviceController.unregisterWorkerDevice);
router.delete('/devices', protectWorker, deviceController.unregisterWorkerDevice);

module.exports = router;
