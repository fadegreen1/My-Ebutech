// controllers/clientAuthController.js
// Client accounts for the EBUTECH app: phone + one-time code.
//
// Design notes worth knowing before changing anything here:
//
//  • Accounts are optional. Nothing in the booking flow requires one — this
//    only adds a synced history, saved addresses, and account-wide push.
//  • No passwords. Identity is a phone number verified by OTP.
//  • `requestOtp` always answers the same way whether or not the number has an
//    account, so it can't be used to test which numbers are EBUTECH customers.
//  • Existing bookings are claimed by *phone number match*, which is the same
//    number we just proved the user controls. This is why the OTP matters: it
//    is what stops someone typing a stranger's number and inheriting their
//    booking history.

'use strict';

const jwt = require('jsonwebtoken');
const Client = require('../models/Client');
const ContactInquiry = require('../models/ContactInquiry');
const AppError = require('../utils/AppError');
const logger = require('../utils/logger');
const { sendSms, normalizeNgPhone, smsEnabled } = require('../utils/sms');

const COOKIE = 'cjwt';               // separate from admin 'jwt' and worker 'wjwt'
const OTP_TTL_MIN = 10;
const MAX_OTP_ATTEMPTS = 5;
const RESEND_COOLDOWN_MS = 60 * 1000;
const MAX_SENDS_PER_HOUR = 5;

// normalizeNgPhone already guarantees digits-only, but this keeps the regex
// construction obviously safe if that ever changes.
function escapeRegex(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function signToken(id) {
  return jwt.sign({ id, kind: 'client' }, process.env.JWT_SECRET, {
    expiresIn: process.env.CLIENT_JWT_EXPIRES_IN || '90d', // long — it's a consumer app
  });
}

function sendToken(res, client) {
  const token = signToken(client._id);
  res.cookie(COOKIE, token, {
    expires: new Date(Date.now() + 90 * 24 * 60 * 60 * 1000),
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
  });
  return token;
}

function clientView(c) {
  return {
    id: c._id,
    phone: c.phone,
    fullName: c.fullName || null,
    email: c.email || null,
    addresses: (c.addresses || []).map((a) => ({
      id: a.id, label: a.label, address: a.address,
      state: a.state, propertyType: a.propertyType, isDefault: !!a.isDefault,
    })),
    createdAt: c.createdAt,
  };
}

/**
 * POST /api/client/auth/request-otp   { phone }
 * Always returns the same 200 — never reveals whether the number is known.
 */
exports.requestOtp = async (req, res, next) => {
  try {
    const phone = normalizeNgPhone((req.body && req.body.phone) || '');
    const generic = {
      status: 'success',
      message: 'If that number can receive SMS, we have sent you a 6-digit code.',
      data: { expiresInMinutes: OTP_TTL_MIN },
    };
    if (!phone) {
      return next(new AppError('Enter a valid Nigerian phone number.', 400));
    }

    let client = await Client.findOne({ phone })
      .select('+otpHash +otpExpires +otpAttempts +otpSentAt +otpSendCount');
    if (!client) client = new Client({ phone });

    // Per-number throttle, independent of the IP limiter on the route.
    const now = Date.now();
    const lastSent = client.otpSentAt ? client.otpSentAt.getTime() : 0;
    if (now - lastSent < RESEND_COOLDOWN_MS) {
      return next(new AppError('Please wait a moment before requesting another code.', 429));
    }
    if (now - lastSent < 60 * 60 * 1000 && (client.otpSendCount || 0) >= MAX_SENDS_PER_HOUR) {
      return next(new AppError('Too many codes requested. Please try again later.', 429));
    }
    client.otpSendCount = (now - lastSent < 60 * 60 * 1000) ? (client.otpSendCount || 0) + 1 : 1;
    client.otpSentAt = new Date();

    const code = client.setOtp(OTP_TTL_MIN);
    await client.save();

    await sendSms(phone, `EBUTECH: Your sign-in code is ${code}. It expires in ${OTP_TTL_MIN} minutes. Never share this code with anyone.`)
      .catch(() => {});

    // Without an SMS provider configured there is no way to receive the code,
    // so surface it in the server log for development only. Never in the body.
    if (!smsEnabled()) {
      logger.warn(`SMS not configured — OTP for ${phone} is ${code} (dev only)`);
    }

    logger.info(`Client OTP requested for ${phone.slice(0, 6)}****`);
    res.status(200).json(generic);
  } catch (err) {
    next(err);
  }
};

/**
 * POST /api/client/auth/verify-otp   { phone, code }
 * On success: creates the account if new, claims any existing bookings made
 * with this number, and returns a long-lived token.
 */
exports.verifyOtp = async (req, res, next) => {
  try {
    const phone = normalizeNgPhone((req.body && req.body.phone) || '');
    const code = String((req.body && req.body.code) || '').trim();
    if (!phone) return next(new AppError('Enter a valid Nigerian phone number.', 400));
    if (!/^\d{6}$/.test(code)) return next(new AppError('Enter the 6-digit code we sent you.', 400));

    const client = await Client.findOne({ phone })
      .select('+otpHash +otpExpires +otpAttempts');
    if (!client || !client.otpHash) {
      return next(new AppError('That code is not valid. Please request a new one.', 400));
    }
    if ((client.otpAttempts || 0) >= MAX_OTP_ATTEMPTS) {
      return next(new AppError('Too many incorrect attempts. Please request a new code.', 429));
    }
    if (!client.checkOtp(code)) {
      client.otpAttempts = (client.otpAttempts || 0) + 1;
      await client.save();
      return next(new AppError('That code is not valid or has expired.', 400));
    }

    const isNew = !client.phoneVerifiedAt;
    client.clearOtp();
    client.phoneVerifiedAt = client.phoneVerifiedAt || new Date();
    client.lastLogin = new Date();

    // Backfill the profile from the most recent booking on this number, so a
    // returning customer doesn't retype what we already know.
    if (!client.fullName || !client.email) {
      // Bookings store the number as the client typed it (0801…, +234801…),
      // so match on the last 10 digits, which are stable across formats.
      const last10 = escapeRegex(phone.slice(-10));
      const match = await ContactInquiry.findOne({ phone: new RegExp(last10 + '$') })
        .sort({ createdAt: -1 }).select('name email').lean().catch(() => null);
      if (match) {
        if (!client.fullName && match.name) client.fullName = match.name;
        if (!client.email && match.email) client.email = match.email;
      }
    }

    await client.save();
    const token = sendToken(res, client);

    logger.info(`Client ${isNew ? 'created' : 'signed in'}: ${phone.slice(0, 6)}****`);
    res.status(200).json({
      status: 'success',
      token,
      data: { client: clientView(client), isNewAccount: isNew },
    });
  } catch (err) {
    next(err);
  }
};

/** GET /api/client/auth/me */
exports.getMe = async (req, res) => {
  res.status(200).json({ status: 'success', data: clientView(req.client) });
};

/** POST /api/client/auth/logout */
exports.logout = async (req, res, next) => {
  try {
    // Drop this device's push token so a signed-out phone stops receiving
    // account notifications.
    const token = String((req.body && (req.body.expoPushToken || req.body.token)) || '').trim();
    if (token) {
      await Client.updateOne({ _id: req.client._id }, { $pull: { pushTokens: { token } } }).catch(() => {});
    }
    res.cookie(COOKIE, 'loggedout', { expires: new Date(Date.now() + 5000), httpOnly: true });
    res.status(200).json({ status: 'success', message: 'Signed out.' });
  } catch (err) {
    next(err);
  }
};

/** PATCH /api/client/me   { fullName?, email? } */
exports.updateMe = async (req, res, next) => {
  try {
    const { fullName, email } = req.body || {};
    if (fullName !== undefined) {
      const v = String(fullName || '').trim();
      if (v && v.length > 120) return next(new AppError('That name is too long.', 400));
      req.client.fullName = v || undefined;
    }
    if (email !== undefined) {
      const v = String(email || '').trim().toLowerCase();
      if (v && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v)) {
        return next(new AppError('Enter a valid email address.', 400));
      }
      req.client.email = v || undefined;
    }
    await req.client.save();
    res.status(200).json({ status: 'success', data: clientView(req.client) });
  } catch (err) {
    next(err);
  }
};

/**
 * DELETE /api/client/me
 * Apple requires an in-app account deletion path once accounts exist, and the
 * NDPA gives the right to erasure. Soft-deleted so the job and payment records
 * we're legally required to keep aren't orphaned — but the profile, addresses
 * and device tokens go, and the phone number is released.
 */
exports.deleteMe = async (req, res, next) => {
  try {
    const c = req.client;
    c.isDeleted = true;
    c.deletedAt = new Date();
    c.isActive = false;
    c.fullName = undefined;
    c.email = undefined;
    c.addresses = [];
    c.pushTokens = [];
    // Free the number so the person can sign up again later, while keeping the
    // row for referential integrity.
    c.phone = `deleted:${c._id}`;
    c.clearOtp();
    await c.save();

    res.cookie(COOKIE, 'loggedout', { expires: new Date(Date.now() + 5000), httpOnly: true });
    logger.info(`Client account deleted: ${c._id}`);
    res.status(200).json({
      status: 'success',
      message: 'Your account has been deleted. Records of completed jobs are retained where the law requires it.',
    });
  } catch (err) {
    next(err);
  }
};

module.exports.COOKIE = COOKIE;
module.exports.clientView = clientView;
