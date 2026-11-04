// routes/workerRoutes.js
// Worker-portal API: auth (set-PIN via link, login, me, logout) + job lifecycle.

const express = require('express');
const chatPhoto = require('../middleware/chatPhoto');
const rateLimit = require('express-rate-limit');
const router = express.Router();

const authController = require('../controllers/workerAuthController');
const jobController = require('../controllers/workerJobController');
const jobIssues = require('../controllers/jobIssueController');
const paymentRequests = require('../controllers/paymentRequestController');
const priceAdjustments = require('../controllers/priceAdjustmentController');
const jobMessages = require('../controllers/jobMessageController');
const payoutController = require('../controllers/payoutController');
const payoutAccount = require('../controllers/workerPayoutAccountController');
const notifications = require('../controllers/notificationController');
const deviceController = require('../controllers/deviceController');
const { uploadWorkerAvatar } = require('../middleware/avatarUpload');
const { protectWorker } = require('../middleware/workerAuth');
const support = require('../controllers/supportController');
const { supportWrite } = require('../utils/supportLimits');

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
// The currency the earnings page is shown in (display only; owed in USD).
router.patch('/me/preferences', protectWorker, authController.updatePreferences);
// The worker's own "can I take a job today". Only the worker sets it.
router.patch('/me/availability', protectWorker, authController.updateAvailability);
// Change the PIN from inside the panel (current PIN or an email code), or ask
// a person at EBUTECH to reset a forgotten one. See workerAuthController.
const pinChangeLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 20,
  // Behind protectWorker, so the signed-in worker is the key.
  keyGenerator: (req) => (req.worker ? `w:${req.worker._id}` : `ip:${req.ip}`),
  message: { status: 'fail', message: 'Too many attempts. Please try again in 15 minutes.' },
  standardHeaders: true,
  legacyHeaders: false,
});
router.get('/me/pin', protectWorker, authController.pinOptions);
router.post('/me/pin/code', protectWorker, pinChangeLimiter, authController.sendPinCode);
router.post('/me/pin', protectWorker, pinChangeLimiter, authController.changePin);
router.post('/me/pin/forgot', protectWorker, pinChangeLimiter, authController.forgotPin);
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

/* ── Report an issue ─────────────────────────────────────────────────────────
 * The worker's only way to say something went wrong. Six of the seven kinds
 * are operational reports an admin needs to see; `missed_service` is a REQUEST
 * for an additional charge, reviewed by a human before any client is billed.
 * See controllers/jobIssueController.js for why that middle step is the whole
 * design.
 *
 * Rate-limited: a report costs an admin's attention, and a worker hammering
 * this is either a bug or somebody trying to bury a decision in noise. Generous
 * enough that a bad day on site never hits it.
 */
const issueLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 20,
  message: { status: 'fail', message: 'Too many reports. Please contact EBUTECH support.' },
  standardHeaders: true,
  legacyHeaders: false,
});
router.get('/jobs/:id/issue-kinds', protectWorker, jobIssues.getIssueKinds);
router.post('/jobs/:id/issues', protectWorker, issueLimiter, jobIssues.raiseIssue);

/* ── Ask the client for money, during the job ────────────────────────────────
 *
 * Materials and equipment, workmanship, extra work agreed on site, or a balance
 * that was not collected. The client pays EBUTECH directly and nothing is ever
 * taken automatically; a request far outside EBUTECH's own band for the job, or
 * on a job already settled, reaches an admin first. See
 * controllers/paymentRequestController.js for why an admin is NOT on every one.
 *
 * Its own limiter, tighter than reports: this one puts a figure in front of a
 * client, and a worker sending ten in an hour is a situation a person should
 * look at rather than a flow to keep serving. Still well clear of a real day —
 * materials once, workmanship once, and a correction is three.
 */
const paymentRequestLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 10,
  message: {
    status: 'fail',
    message: 'Too many payment requests. Please contact EBUTECH support. We will sort this out '
      + 'with you rather than over the client.',
  },
  standardHeaders: true,
  legacyHeaders: false,
});
router.get('/jobs/:id/payment-purposes', protectWorker, paymentRequests.getPurposes);
router.post('/jobs/:id/payment-requests', protectWorker, paymentRequestLimiter, paymentRequests.raiseRequest);
/* Cancelling shares the limiter deliberately: "ask, cancel, ask, cancel" is the
   same pressure on a client as asking repeatedly, and should meet the same
   ceiling. */
router.post('/jobs/:id/payment-requests/:requestId/cancel', protectWorker, paymentRequestLimiter, paymentRequests.cancelRequest);

/* ── "This job is smaller than the trip to it." ───────────────────────────────
 * One capped proposal per job, at `assigned` only, with a reason the client
 * reads. Nobody travels until the client accepts — enforced in `on-my-way`,
 * not merely hidden in a UI. See controllers/priceAdjustmentController.js.
 *
 * Shares the payment-request limiter: both put a figure in front of a client,
 * and should meet the same ceiling.
 */
router.post('/jobs/:id/adjustment', protectWorker, paymentRequestLimiter, priceAdjustments.propose);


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
// A message may carry one photo (multipart `photo`): middleware/chatPhoto.js.
router.post('/jobs/:id/messages', protectWorker, chatPhoto.photoLimiter, chatPhoto, jobMessages.workerSend);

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

/* ── EBUTECH Support, for professionals (controllers/supportController.js) ──
   The same handlers as the client's; the session decides whose
   conversations these are. */
router.get('/me/support/conversations', protectWorker, support.list);
router.post('/me/support/conversations', protectWorker, ...supportWrite, support.create);
router.get('/me/support/conversations/:id/messages', protectWorker, support.messages);
router.post('/me/support/conversations/:id/messages', protectWorker, ...supportWrite, support.send);
router.post('/me/support/conversations/:id/read', protectWorker, support.read);
router.post('/me/support/conversations/:id/human', protectWorker, support.human);
router.post('/me/support/conversations/:id/resolve', protectWorker, support.resolve);
router.post('/me/support/conversations/:id/rate', protectWorker, support.rate);

module.exports = router;
