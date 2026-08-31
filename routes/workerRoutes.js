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

// Brute-force protection for worker sign-in + PIN setup.
const workerAuthLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 15,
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
router.post('/auth/setup-pin', workerAuthLimiter, authController.setupPin);
router.post('/auth/request-setup', workerAuthLimiter, authController.requestSetup);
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
router.patch('/jobs/:id/decline', protectWorker, jobController.decline);
router.patch('/jobs/:id/on-my-way', protectWorker, jobController.onMyWay);
// Refresh the distance/ETA mid-journey. Changes no stage — see the controller.
router.patch('/jobs/:id/position', protectWorker, jobController.updatePosition);
router.patch('/jobs/:id/arrived', protectWorker, jobController.arrived);
router.post('/jobs/:id/validate', protectWorker, jobController.validateArrival);
router.post('/jobs/:id/complete', protectWorker, jobController.complete);

// ── EBUCHAT ─────────────────────────────────────────────────────────────────
// The inbox. Declared before the :id route below so it cannot be captured as
// a job id.
router.get('/conversations', protectWorker, jobMessages.workerConversations);

// ── The notification feed ───────────────────────────────────────────────────
// The record of what EBUTECH told this worker. Listing it marks it read; the
// /unread route is the badge and deliberately does not.
router.get('/notifications', protectWorker, notifications.workerList);
router.get('/notifications/unread', protectWorker, notifications.workerUnread);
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
