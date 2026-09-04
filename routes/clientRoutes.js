// routes/clientRoutes.js
// Client accounts for the EBUTECH app: phone + OTP sign-in, booking history,
// saved addresses, and account-wide push devices.

const express = require('express');
const rateLimit = require('express-rate-limit');
const router = express.Router();

const auth = require('../controllers/clientAuthController');
const client = require('../controllers/clientController');
const jobMessages = require('../controllers/jobMessageController');
const notifications = require('../controllers/notificationController');
const wallet = require('../controllers/walletController');
const { protectClient } = require('../middleware/clientAuth');
const { uploadClientAvatar } = require('../middleware/avatarUpload');

// Requesting a code sends an SMS, which costs money and lands on someone's
// phone — so this is the tightest limit in the app. The controller applies a
// second, per-number throttle on top of this IP one.
const otpRequestLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 5,
  message: { status: 'fail', message: 'Too many code requests. Please try again in a few minutes.' },
  standardHeaders: true,
  legacyHeaders: false,
});

// Verifying is cheap but brute-forcible, so it's limited too (the account also
// locks after 5 wrong attempts on a given code).
const otpVerifyLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 15,
  message: { status: 'fail', message: 'Too many attempts. Please try again in a few minutes.' },
  standardHeaders: true,
  legacyHeaders: false,
});

// Google sign-in verifies the ID token remotely on every call (a network round
// trip to Google's public keys, cached by the library) and can create an
// account, so it gets the same window as OTP verify.
const googleSignInLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 15,
  message: { status: 'fail', message: 'Too many attempts. Please try again in a few minutes.' },
  standardHeaders: true,
  legacyHeaders: false,
});

// Email + password. Login/reset are brute-forcible (guessing a password or a
// 6-digit code), so they get the tighter verify-style window; register/forgot
// each send an email, so they get the tightest request-style window.
const emailAuthLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 20,
  message: { status: 'fail', message: 'Too many attempts. Please try again in a few minutes.' },
  standardHeaders: true,
  legacyHeaders: false,
});
// Deliberately not tiny. Nigerian mobile networks put large numbers of
// subscribers behind carrier-grade NAT, so one IP can represent hundreds of
// real customers — a limit of a handful per window would lock out genuine
// sign-ups during any busy period. Per-account throttles (one reset email per
// minute, one verification email per minute) are what actually stop email
// flooding; this IP limit is only a coarse backstop.
const emailSendLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 40,
  message: { status: 'fail', message: 'Too many attempts. Please try again in a few minutes.' },
  standardHeaders: true,
  legacyHeaders: false,
});

// ── Auth ────────────────────────────────────────────────────────────────────
// Email + password — the primary identity for app accounts.
router.post('/auth/register', emailSendLimiter, auth.register);
router.post('/auth/login', emailAuthLimiter, auth.login);
router.post('/auth/forgot-password', emailSendLimiter, auth.forgotPassword);
router.post('/auth/reset-password', emailAuthLimiter, auth.resetPassword);

// Email verification: request/confirm are for the signed-in client; the magic
// link is public (it's opened straight from the email in a browser).
router.post('/auth/verify-email/request', emailSendLimiter, protectClient, auth.requestEmailVerify);
router.post('/auth/verify-email/confirm', emailAuthLimiter, protectClient, auth.confirmEmailVerify);
router.get('/auth/verify-email/link', auth.verifyEmailLink);

// Phone + OTP — legacy, kept for older builds; the app no longer uses it.
router.post('/auth/request-otp', otpRequestLimiter, auth.requestOtp);
router.post('/auth/verify-otp', otpVerifyLimiter, auth.verifyOtp);
router.post('/auth/google', googleSignInLimiter, auth.googleSignIn);

// Browser-mediated Google OAuth (what the app uses). `start` and `callback` are
// GETs because a browser follows them as redirects; only the final code-for-
// token swap is a POST from the app. The limiter guards the swap, which is the
// one that mints a session.
router.get('/auth/google/start', auth.googleStart);
router.get('/auth/google/callback', auth.googleCallback);
router.post('/auth/google/exchange', googleSignInLimiter, auth.googleExchange);

router.get('/auth/me', protectClient, auth.getMe);
router.post('/auth/logout', protectClient, auth.logout);

// ── Profile ─────────────────────────────────────────────────────────────────
router.patch('/me', protectClient, auth.updateMe);
// The client's own profile photo (multipart, field "photo").
router.post('/me/photo', protectClient, uploadClientAvatar, auth.updatePhoto);
router.patch('/me/notifications', protectClient, auth.updateNotificationPrefs);
router.delete('/me', protectClient, auth.deleteMe);   // Apple requires this path

// ── Bookings ────────────────────────────────────────────────────────────────
router.get('/bookings', protectClient, client.myBookings);

// ── EBUCHAT ─────────────────────────────────────────────────────────────────
// The inbox: every conversation with its last message and unread count.
// Declared before the :code route below so 'conversations' can never be read
// as a booking code.
router.get('/conversations', protectClient, jobMessages.clientConversations);

// ── The notification feed ───────────────────────────────────────────────────
// Declared here, above the /:code route, for the same reason 'conversations'
// is: otherwise 'notifications' is read as a booking code.
router.get('/notifications', protectClient, notifications.clientList);
router.get('/notifications/unread', protectClient, notifications.clientUnread);
router.delete('/notifications/:id', protectClient, notifications.clientRemove);

// One thread. Signed-in only, and matched to the account by the same rule the
// bookings list uses — the booking's tracking code is not enough, because the
// assigned worker is given that code too.
router.get('/bookings/:code/messages', protectClient, jobMessages.clientList);
router.post('/bookings/:code/messages', protectClient, jobMessages.clientSend);

// ── Saved addresses ─────────────────────────────────────────────────────────
router.post('/addresses', protectClient, client.addAddress);
router.delete('/addresses/:id', protectClient, client.deleteAddress);
router.patch('/addresses/:id/default', protectClient, client.setDefaultAddress);

/* ── EBUPAY ──────────────────────────────────────────────────────────────────
 *
 * The client's prepaid balance. Every route is behind protectClient — there is
 * no such thing as an anonymous wallet — and the two that move money or guess
 * at a PIN carry their own limiter on top.
 *
 * DECLARED ABOVE `/:code`, like the notification feed above it, or "wallet" is
 * read as a booking code.
 */

/* A PIN is four digits: ten thousand possibilities, which an unthrottled
   endpoint hands over in under a minute. The wallet locks itself after 5 wrong
   tries (utils/wallet.js), and this stops the same attacker walking a hundred
   wallets in parallel from one address. */
const walletPinLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 20,
  message: { status: 'fail', message: 'Too many attempts. Please try again in a few minutes.' },
  standardHeaders: true,
  legacyHeaders: false,
});

/* Creating a funding account calls Paystack twice. It is idempotent, so the
   limit is about not hammering a third party rather than about correctness. */
const walletSetupLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 10,
  message: { status: 'fail', message: 'Please try again in a little while.' },
  standardHeaders: true,
  legacyHeaders: false,
});

router.get('/wallet', protectClient, wallet.getWallet);
router.get('/wallet/entries', protectClient, wallet.getEntries);
router.post('/wallet/funding-account', walletSetupLimiter, protectClient, wallet.createFundingAccount);
router.post('/wallet/pin', walletPinLimiter, protectClient, wallet.setPin);
router.post('/wallet/pay', walletPinLimiter, protectClient, wallet.payJob);

// ── Push devices ────────────────────────────────────────────────────────────
router.post('/devices', protectClient, client.registerDevice);
router.delete('/devices/:token', protectClient, client.unregisterDevice);
router.delete('/devices', protectClient, client.unregisterDevice);

module.exports = router;
