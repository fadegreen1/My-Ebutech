// utils/supportLimits.js
// How fast one account may write to EBUTECH Support. Keyed by the ACCOUNT,
// not the IP: a family on one phone network should not share a budget, and a
// script on many IPs should not get many. So these run after protectClient /
// protectWorker, which is what puts the account on the request.
//
// Generous for a person typing (a message every few seconds is fine) and a
// wall for a script, which matters more once an AI engine costs per turn.

'use strict';

const rateLimit = require('express-rate-limit');

const byAccount = (req) => (req.client ? `c:${req.client._id}` : req.worker ? `w:${req.worker._id}` : `ip:${req.ip}`);

const supportBurst = rateLimit({
  windowMs: 60 * 1000,
  max: 12,
  keyGenerator: byAccount,
  message: { status: 'fail', message: 'You are sending messages very quickly. Wait a moment and try again.' },
  standardHeaders: true,
  legacyHeaders: false,
});

const supportDaily = rateLimit({
  windowMs: 24 * 60 * 60 * 1000,
  max: 200,
  keyGenerator: byAccount,
  message: { status: 'fail', message: 'You have reached today\'s message limit. Please try again tomorrow, or call EBUTECH.' },
  standardHeaders: true,
  legacyHeaders: false,
});

module.exports = { supportWrite: [supportBurst, supportDaily] };
