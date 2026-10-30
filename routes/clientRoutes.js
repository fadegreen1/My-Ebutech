// routes/clientRoutes.js
// Client accounts for the EBUTECH app: phone + OTP sign-in, booking history,
// saved addresses, and account-wide push devices.

const express = require('express');
const chatPhoto = require('../middleware/chatPhoto');
const rateLimit = require('express-rate-limit');
const router = express.Router();

const auth = require('../controllers/clientAuthController');
const client = require('../controllers/clientController');
const jobMessages = require('../controllers/jobMessageController');
const notifications = require('../controllers/notificationController');
const wallet = require('../controllers/walletController');
const transfers = require('../controllers/transferController');
const support = require('../controllers/supportController');
const { supportWrite } = require('../utils/supportLimits');
/* THE PILOT GATE: EBUPAY is open only to EBUPAY_ALLOWED_EMAILS (Render).
   See utils/ebupayAccess.js. Card payments are not behind it. */
const { requireEbupay } = require('../utils/ebupayAccess');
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
// The profile header's figures (bookings, store orders), as counts.
router.get('/me/summary', protectClient, client.mySummary);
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
// Same as the worker's: { ids?, code?, types? }, answering with what is left.
router.post('/notifications/read', protectClient, notifications.clientMarkRead);
router.delete('/notifications/:id', protectClient, notifications.clientRemove);

// One thread. Signed-in only, and matched to the account by the same rule the
// bookings list uses — the booking's tracking code is not enough, because the
// assigned worker is given that code too.
router.get('/bookings/:code/messages', protectClient, jobMessages.clientList);
// A message may carry one photo (multipart `photo`): middleware/chatPhoto.js.
router.post('/bookings/:code/messages', protectClient, chatPhoto.photoLimiter, chatPhoto, jobMessages.clientSend);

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

/* ── KEYED BY ACCOUNT, NOT BY IP, AND THAT MATTERS HERE ────────────────────
 *
 * EBUTECH's clients are in Nigeria, on mobile carriers that put thousands of
 * subscribers behind a handful of NAT addresses. An IP-keyed limiter on this
 * surface means the twentieth MTN customer to open Add money that hour is told
 * to come back later because nineteen strangers went first — and a limiter that
 * locks out honest people at random is worse than none, because nobody can
 * reproduce it.
 *
 * The IP key was also buying very little. Every route below is behind
 * protectClient, so to try a wallet's PIN you need a live session for THAT
 * account, which means you already hold it; the "one attacker, a hundred
 * wallets" case it was written for needs a hundred stolen sessions. The real
 * brute-force defence is the wallet's own lockout — 5 wrong tries and it shuts
 * for 15 minutes (utils/wallet.js), per wallet, regardless of where from.
 *
 * So the limiters go AFTER protectClient and key on the account. `req.client`
 * is guaranteed by then; the fallback exists only so a future route that
 * forgets protectClient degrades to one shared bucket rather than to none.
 */
const byClient = (req) => (req.client && req.client._id
  ? `c:${req.client._id}`
  : 'anon');

/* A PIN is four digits: ten thousand possibilities, which an unthrottled
   endpoint hands over in under a minute. This is the belt to the wallet's own
   braces, and it also covers the case the lockout does not — somebody hammering
   `pay` on a wallet whose PIN they DO know. */
const walletPinLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 20,
  keyGenerator: byClient,
  message: { status: 'fail', message: 'Too many attempts. Please try again in a few minutes.' },
  standardHeaders: true,
  legacyHeaders: false,
});

/* Creating a funding account calls Paystack twice. It is idempotent, so the
   limit is about not hammering a third party rather than about correctness. */
const walletSetupLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 10,
  keyGenerator: byClient,
  message: { status: 'fail', message: 'Please try again in a little while.' },
  standardHeaders: true,
  legacyHeaders: false,
});

/* THE CARD RAIL GETS ITS OWN, LOOSER BUDGET. It shared the setup limiter, and
   sharing it made the whole feature fragile: opening Add money can spend one
   funding-account call and every attempt to pay spends a topup, so somebody
   whose card is declining twice runs out of "add money" for an hour on a
   perfectly ordinary afternoon. Starting a checkout credits nothing — the
   webhook does that — so the only thing this protects is Paystack's rate
   limits, and 30 an hour is far past what a real person does. */
const walletTopUpLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 30,
  keyGenerator: byClient,
  message: { status: 'fail', message: 'Please try again in a little while.' },
  standardHeaders: true,
  legacyHeaders: false,
});

router.get('/wallet', protectClient, requireEbupay, wallet.getWallet);
/* THE HISTORY, AND ITS TWO COMPANIONS.
 *
 * `/entries` takes filters (period, from/to, kind, status, a prefix search on
 * the reference) and pages by cursor rather than offset — a `skip` on a ledger
 * that is still being written to skips ROWS, which on this collection means a
 * transaction that quietly appears on no page at all.
 *
 * `/summary` answers "what did August come to" from the database, over the
 * same window the list uses, so the total and the list can never disagree.
 *
 * `/entries/:id` is the receipt. DECLARED AFTER `/entries`, and it has to be:
 * Express matches in order and `/wallet/entries` would otherwise be read as an
 * id by the route above it if that one carried a parameter. */
router.get('/wallet/entries', protectClient, requireEbupay, wallet.getEntries);
router.get('/wallet/summary', protectClient, requireEbupay, wallet.getSummary);
router.get('/wallet/entries/:id', protectClient, requireEbupay, wallet.getEntry);
router.post('/wallet/funding-account', protectClient, requireEbupay, walletSetupLimiter, wallet.createFundingAccount);
/* The card rail. It only ever hands back a checkout URL — nothing is credited
   until Paystack's signed webhook confirms the money actually arrived — so the
   limit here is about not hammering Paystack, not about correctness. */
router.post('/wallet/topup', protectClient, requireEbupay, walletTopUpLimiter, wallet.startTopUp);
router.post('/wallet/pin', protectClient, requireEbupay, walletPinLimiter, wallet.setPin);
/* FORGOT THE PIN. Asking for the link sends an email, so it gets the tightest
   budget on the wallet: a handful an hour is every honest use of it, and more
   than that is either a loop in a client or somebody using our mail server to
   post at an inbox. Spending the link is throttled with the other PIN routes —
   the token is 32 random bytes and cannot be guessed, but the endpoint that
   sets a PIN belongs in the same bucket as the rest of them. */
const walletPinResetLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 5,
  keyGenerator: byClient,
  message: { status: 'fail', message: 'Please try again in a little while.' },
  standardHeaders: true,
  legacyHeaders: false,
});
router.post('/wallet/pin/forgot', protectClient, requireEbupay, walletPinResetLimiter, wallet.forgotPin);
router.post('/wallet/pin/reset', protectClient, requireEbupay, walletPinLimiter, wallet.resetPin);
router.post('/wallet/pay', protectClient, requireEbupay, walletPinLimiter, wallet.payJob);

/* ── PAY BY TRANSFER, INSIDE THE APP ──────────────────────────────────────
 * A one-off account number from Paystack for a top-up, a shop order or a
 * booking, drawn on its own page in the app and on the website, so nobody is
 * sent to a payment link (controllers/transferController.js). Starting one
 * spends the card rail's budget: it costs a Paystack call and credits nothing
 * until the signed webhook, or the page's own check, says money arrived. */
router.post('/transfers', protectClient, walletTopUpLimiter, transfers.startTransfer);
router.get('/transfers', protectClient, transfers.listTransfers);
router.get('/transfers/:ref', protectClient, transfers.getTransfer);
/* "I have sent it" on a manual payment emails staff, so it is limited like
   starting one. */
router.post('/transfers/:ref/sent', protectClient, walletTopUpLimiter, transfers.markSent);

// ── Push devices ────────────────────────────────────────────────────────────
router.post('/devices', protectClient, client.registerDevice);
router.delete('/devices/:token', protectClient, client.unregisterDevice);
router.delete('/devices', protectClient, client.unregisterDevice);

/* ── EBUTECH Support (controllers/supportController.js) ────────────────────
   The client's own conversations with the team and the assistant. Anything
   that is not theirs answers 404. */
router.get('/support/conversations', protectClient, support.list);
router.post('/support/conversations', protectClient, ...supportWrite, support.create);
router.get('/support/conversations/:id/messages', protectClient, support.messages);
router.post('/support/conversations/:id/messages', protectClient, ...supportWrite, support.send);
router.post('/support/conversations/:id/read', protectClient, support.read);
router.post('/support/conversations/:id/human', protectClient, support.human);
router.post('/support/conversations/:id/resolve', protectClient, support.resolve);
router.post('/support/conversations/:id/rate', protectClient, support.rate);

module.exports = router;
