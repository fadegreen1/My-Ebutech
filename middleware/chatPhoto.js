// middleware/chatPhoto.js
// One photo on an EBUCHAT message: read it, send it to Cloudinary, keep the link.
//
// WHERE THE PICTURE LIVES. On Cloudinary, never in MongoDB and never on the
// server's disk. Atlas's free tier is 512MB; a single phone photo is 2 to 5MB,
// so a few hundred of them would fill the database that holds every booking.
// What the message stores is the link and the size, about 150 bytes. Render's
// disk is wiped on restart, so a disk fallback would be photos that vanish:
// with Cloudinary not configured, a photo is refused with a plain sentence and
// text keeps working.
//
// SMALLER ON THE WAY IN. The upload carries an incoming transformation
// (utils/cloudinary.js uploadBuffer): the longest edge is limited to 1280px
// and the quality chosen by Cloudinary ("auto:good"), and THAT is what is
// stored, not the original. A 4MB phone photo is kept at roughly 150 to 300KB.
// Delivery then shrinks it again per screen (f_auto: WebP/AVIF; a thumbnail
// for the bubble). The app also compresses before sending, so less crosses a
// Nigerian mobile connection in the first place.
//
// ONLY IMAGES. The type is checked here, and the upload is made as
// resource_type 'image', so Cloudinary itself refuses anything that is not a
// picture whatever it claims to be. No video: the owner's call, for storage.
//
// MULTIPART ONLY WHEN THERE IS A PHOTO. A text message is still JSON; this
// passes it straight through, so nothing about sending text changed.

'use strict';

const multer = require('multer');
const AppError = require('../utils/AppError');
const { cloudinaryEnabled, uploadBuffer } = require('../utils/cloudinary');
const logger = require('../utils/logger');

const PHOTO_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif']);
const MAX_INPUT_BYTES = 10 * 1024 * 1024;   // what a phone may send before it is reduced
const MAX_EDGE = 1280;                       // what is kept

const parse = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_INPUT_BYTES, files: 1, fields: 5 },
  fileFilter: (req, file, cb) => {
    if (PHOTO_TYPES.has(String(file.mimetype).toLowerCase())) return cb(null, true);
    cb(new AppError('Only photos can be sent here (JPG, PNG, WEBP or HEIC).', 415));
  },
}).single('photo');

/**
 * Express middleware: READS the photo, uploads nothing. On a multipart request
 * it leaves the file on `req.file`; anything else passes through untouched.
 *
 * THE UPLOAD WAITS FOR THE CONTROLLER (storeChatPhoto below), after it has
 * proved the booking is this person's and the thread is open. Uploading here,
 * first, let anyone signed in put pictures on EBUTECH's Cloudinary by naming
 * somebody else's booking: the message was refused, the photo already stored.
 */
module.exports = function chatPhoto(req, res, next) {
  if (!req.is('multipart/form-data')) return next();
  parse(req, res, (err) => {
    if (!err) return next();
    if (err instanceof multer.MulterError) {
      return next(new AppError(err.code === 'LIMIT_FILE_SIZE'
        ? 'That photo is too large. Try a smaller one.'
        : 'Send one photo at a time.', 413));
    }
    return next(err);
  });
};

/**
 * Upload the photo read by the middleware, once the caller is allowed to post.
 * Sets and returns `req.chatPhoto = { url, publicId, width, height }`, or null
 * when the message has no photo.
 */
async function storeChatPhoto(req) {
  if (!req.file) return null;
  if (!cloudinaryEnabled()) {
    throw new AppError('Photos cannot be sent right now. Your message can still go as text.', 503);
  }
  let r;
  try {
    r = await uploadBuffer(req.file.buffer, {
      folder: 'ebutech/chat', resourceType: 'image', mimetype: req.file.mimetype, maxEdge: MAX_EDGE,
    });
  } catch (e) {
    logger.warn(`EBUCHAT photo upload failed: ${e.message}`);
    throw new AppError('The photo did not upload. Try again.', 502);
  }
  req.file.buffer = null; // let the original go now it is stored
  req.chatPhoto = { url: r.secure_url, publicId: r.public_id, width: r.width || null, height: r.height || null };
  return req.chatPhoto;
}
module.exports.storeChatPhoto = storeChatPhoto;

/* A PHOTO COSTS STORAGE, text does not: 30 photos in 10 minutes per account
   is generous for a real job and stops a script filling the Cloudinary plan.
   Text messages are not counted (the limiter skips anything not multipart). */
const rateLimit = require('express-rate-limit');
module.exports.photoLimiter = rateLimit({
  windowMs: 10 * 60 * 1000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  skip: (req) => !req.is('multipart/form-data'),
  keyGenerator: (req) => (req.client ? `c:${req.client._id}` : req.worker ? `w:${req.worker._id}` : req.ip),
  message: { status: 'fail', message: 'That is a lot of photos at once. Wait a few minutes and try again.' },
});

module.exports.MAX_EDGE = MAX_EDGE;
module.exports.PHOTO_TYPES = PHOTO_TYPES;
