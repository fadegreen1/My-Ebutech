// routes/clientRoutes.js
// Client accounts for the EBUTECH app: phone + OTP sign-in, booking history,
// saved addresses, and account-wide push devices.

const express = require('express');
const rateLimit = require('express-rate-limit');
const router = express.Router();

const auth = require('../controllers/clientAuthController');
const client = require('../controllers/clientController');
const { protectClient } = require('../middleware/clientAuth');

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

// ── Auth ────────────────────────────────────────────────────────────────────
router.post('/auth/request-otp', otpRequestLimiter, auth.requestOtp);
router.post('/auth/verify-otp', otpVerifyLimiter, auth.verifyOtp);
router.post('/auth/google', googleSignInLimiter, auth.googleSignIn);
router.get('/auth/me', protectClient, auth.getMe);
router.post('/auth/logout', protectClient, auth.logout);

// ── Profile ─────────────────────────────────────────────────────────────────
router.patch('/me', protectClient, auth.updateMe);
router.delete('/me', protectClient, auth.deleteMe);   // Apple requires this path

// ── Bookings ────────────────────────────────────────────────────────────────
router.get('/bookings', protectClient, client.myBookings);

// ── Saved addresses ─────────────────────────────────────────────────────────
router.post('/addresses', protectClient, client.addAddress);
router.delete('/addresses/:id', protectClient, client.deleteAddress);
router.patch('/addresses/:id/default', protectClient, client.setDefaultAddress);

// ── Push devices ────────────────────────────────────────────────────────────
router.post('/devices', protectClient, client.registerDevice);
router.delete('/devices/:token', protectClient, client.unregisterDevice);
router.delete('/devices', protectClient, client.unregisterDevice);

module.exports = router;
