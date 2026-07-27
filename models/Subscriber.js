// models/Subscriber.js
// Newsletter subscribers captured from the site footer signup.

const mongoose = require('mongoose');

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const subscriberSchema = new mongoose.Schema(
  {
    email: {
      type: String,
      required: [true, 'Email is required'],
      unique: true,
      lowercase: true,
      trim: true,
      maxlength: [200, 'Email is too long'],
      match: [EMAIL_RE, 'Please provide a valid email address'],
    },
    // Which side of the site they signed up from.
    source: {
      type: String,
      enum: ['personal', 'business'],
      default: 'personal',
    },
    isActive: {
      type: Boolean,
      default: true,
    },
  },
  { timestamps: true }
);

module.exports = mongoose.model('Subscriber', subscriberSchema);
