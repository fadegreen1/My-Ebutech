// controllers/newsletterController.js
// Handles footer newsletter signups.

const Subscriber = require('../models/Subscriber');

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * POST /api/subscribe
 * Body: { email, source }
 * Stores a newsletter subscriber. An already-subscribed email is treated as a
 * success (never reveals whether an address is on file, avoids a dupe error).
 */
exports.subscribe = async (req, res) => {
  try {
    let { email, source } = req.body || {};
    email = typeof email === 'string' ? email.trim().toLowerCase() : '';
    source = source === 'business' ? 'business' : 'personal';

    if (!EMAIL_RE.test(email) || email.length > 200) {
      return res
        .status(400)
        .json({ status: 'fail', message: 'Please enter a valid email address.' });
    }

    const existing = await Subscriber.findOne({ email }).lean();
    if (existing) {
      return res
        .status(200)
        .json({ status: 'success', message: "You're already subscribed. Thank you!" });
    }

    await Subscriber.create({ email, source });
    return res
      .status(201)
      .json({ status: 'success', message: "You're subscribed. Thank you!" });
  } catch (err) {
    // Race on the unique index → treat as already subscribed.
    if (err && err.code === 11000) {
      return res
        .status(200)
        .json({ status: 'success', message: "You're already subscribed. Thank you!" });
    }
    return res
      .status(500)
      .json({ status: 'error', message: 'Could not subscribe right now. Please try again later.' });
  }
};
