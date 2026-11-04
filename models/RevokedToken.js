// models/RevokedToken.js: worker sessions that have been signed out.
//
// WHY THIS EXISTS. Signing out used to clear the cookie and nothing else, so a
// worker token copied off a phone or out of a browser kept working for the
// rest of its seven days after its owner had pressed Sign out. A JWT cannot be
// "deleted"; the server has to remember that this one is over.
//
// One row per signed-out token, keyed by the token's `jti`, and the row deletes
// itself when the token would have expired anyway (the TTL index on `exp`), so
// the collection never holds more than a week of sign-outs.

'use strict';

const mongoose = require('mongoose');

const revokedTokenSchema = new mongoose.Schema({
  jti: { type: String, required: true, unique: true },
  kind: { type: String, default: 'worker' },
  // When the token stops being valid on its own; Mongo removes the row then.
  exp: { type: Date, required: true },
}, { timestamps: true });

revokedTokenSchema.index({ exp: 1 }, { expireAfterSeconds: 0 });

module.exports = mongoose.models.RevokedToken || mongoose.model('RevokedToken', revokedTokenSchema);
