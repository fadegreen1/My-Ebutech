// models/Admin.js
// Admin user for the dashboard (manage enquiries, view stats)

const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');

const adminSchema = new mongoose.Schema(
  {
    name: {
      type: String,
      required: [true, 'Admin name is required'],
      trim: true,
      maxlength: [100, 'Name cannot exceed 100 characters'],
    },
    email: {
      type: String,
      required: [true, 'Email is required'],
      unique: true,
      lowercase: true,
      trim: true,
      match: [/^[^\s@]+@[^\s@]+\.[^\s@]+$/, 'Please provide a valid email'],
    },
    password: {
      type: String,
      required: [true, 'Password is required'],
      minlength: [8, 'Password must be at least 8 characters'],
      select: false, // never returned in queries unless explicitly requested
    },
    // Two-tier access model:
    //  - 'admin'    → the main administrator. Full, unrestricted access.
    //  - 'subadmin' → a restricted operator. Can run day-to-day actions
    //                 (assign/add workers, update statuses) but cannot delete
    //                 anything, edit the Website Editor / Service Catalogue, or
    //                 send test emails. Up to 3 sub-admin accounts are intended.
    //  - 'support'  → support staff: the Support inbox only (middleware/auth.js
    //                 refuses every other admin route). Payment references are
    //                 masked for them, as for sub-admins.
    role: {
      type: String,
      enum: ['admin', 'subadmin', 'support'],
      default: 'subadmin',
    },
    isActive: {
      type: Boolean,
      default: true,
    },
    // Active login sessions (one entry per signed-in device). Each JWT carries a
    // matching `sid`; middleware/auth.js rejects tokens whose sid is no longer
    // listed here — that's how "log out the other device" works. The main admin
    // is capped at 1 concurrent session, a sub-admin at 3 (enforced on login).
    sessions: [
      {
        _id: false,
        sid: String,
        ip: String,
        device: String,
        location: String,
        userAgent: String,
        createdAt: { type: Date, default: Date.now },
        lastSeen: { type: Date, default: Date.now },
      },
    ],
    lastLogin: Date,
    lastLoginIp: String,
    passwordChangedAt: Date,
    /* The reset token's HASH, and its expiry. select:false: /auth/me read the
       whole document and sent both to the browser. */
    passwordResetToken: { type: String, select: false },
    passwordResetExpires: { type: Date, select: false },
    /* TWO-STEP VERIFICATION (an authenticator app: Google Authenticator,
       Microsoft Authenticator, Authy). utils/totp.js. Every secret is stored
       encrypted (utils/fieldCrypto.js) and none is ever selected by default;
       backup codes are SHA-256 hashes, each struck off once used. */
    twoFactor: {
      enabled: { type: Boolean, default: false },
      secret: { type: String, select: false },          // encrypted base32
      pendingSecret: { type: String, select: false },   // set up but not yet confirmed
      backupCodes: { type: [String], select: false, default: undefined },
      lastStep: { type: Number, select: false },        // the last 30s step used: no code twice
      failures: { type: Number, default: 0, select: false },
      lockedUntil: { type: Date, select: false },
      enabledAt: Date,
    },
  },
  {
    timestamps: true,
  }
);

// Hash password before saving
adminSchema.pre('save', async function (next) {
  if (!this.isModified('password')) return next();
  this.password = await bcrypt.hash(this.password, 12);
  next();
});

// Set passwordChangedAt when password changes (not on first save)
adminSchema.pre('save', function (next) {
  if (!this.isModified('password') || this.isNew) return next();
  // Subtract 1s to ensure token issued after this timestamp
  this.passwordChangedAt = Date.now() - 1000;
  next();
});

// Instance method to verify password
adminSchema.methods.correctPassword = async function (candidatePassword, storedHash) {
  return bcrypt.compare(candidatePassword, storedHash);
};

// Check if password was changed after JWT was issued
adminSchema.methods.changedPasswordAfter = function (JWTTimestamp) {
  if (this.passwordChangedAt) {
    const changedTimestamp = parseInt(this.passwordChangedAt.getTime() / 1000, 10);
    return JWTTimestamp < changedTimestamp;
  }
  return false;
};

const Admin = mongoose.model('Admin', adminSchema);
module.exports = Admin;
