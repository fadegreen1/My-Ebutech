// middleware/avatarUpload.js
// One profile photo, uploaded by the account holder themselves — either a
// worker or a client. Both go through the same parser; only the Cloudinary
// folder differs.
//
// This image is deliberately PUBLIC: the client sees the worker's photo on the
// booking tracker before someone knocks on their door, which is the single
// biggest trust signal in the whole journey, and the worker sees the client's
// when they arrive. So it uses the same public delivery as booking
// attachments — not the private, signed-URL path that identity documents use.
//
// Two things are enforced here rather than trusted from the client:
//   - the mime type must be a real image type we allow, and
//   - on the disk fallback the extension is derived from that mime map, never
//     from the uploaded filename. A file claiming to be an image but named
//     ".html" must never be written somewhere express.static would later serve
//     it as a script-carrying page.

'use strict';

const multer = require('multer');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const AppError = require('../utils/AppError');
const { cloudinaryEnabled, attachUploads } = require('../utils/cloudinary');

const AVATAR_DIR = path.join(__dirname, '..', 'uploads', 'avatars');
if (!fs.existsSync(AVATAR_DIR)) fs.mkdirSync(AVATAR_DIR, { recursive: true });

// Canonical extension per allowed type. SVG is excluded on purpose — it can
// carry script and is rendered as a document by browsers.
const MIME_EXT = {
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
};
const ALLOWED = Object.keys(MIME_EXT);

const storage = cloudinaryEnabled()
  ? multer.memoryStorage()
  : multer.diskStorage({
      destination: (req, file, cb) => cb(null, AVATAR_DIR),
      filename: (req, file, cb) => {
        const unique = crypto.randomBytes(8).toString('hex');
        cb(null, `${Date.now()}-${unique}${MIME_EXT[file.mimetype] || '.bin'}`);
      },
    });

const upload = multer({
  storage,
  fileFilter: (req, file, cb) =>
    ALLOWED.includes(file.mimetype)
      ? cb(null, true)
      : cb(new Error('Your photo must be a JPG, PNG or WEBP image.')),
  // A profile photo has no business being large, and phones send big files.
  limits: { fileSize: 5 * 1024 * 1024, files: 1 },
}).single('photo');

/**
 * Parses the upload and, when Cloudinary is on, streams it up.
 * @param {string} folder Cloudinary folder to store the image in.
 * @param {number} [maxEdge=640] longest edge kept, in pixels.
 */
function avatarParser(folder, maxEdge = 640) {
  return (req, res, next) => {
    upload(req, res, async (err) => {
      if (err) {
        if (err.code === 'LIMIT_FILE_SIZE') {
          return next(new AppError('That photo is too large. Please use one under 5MB.', 400));
        }
        return next(new AppError(err.message || 'Could not read that photo.', 400));
      }
      if (!req.file) return next(new AppError('Please choose a photo to upload.', 400));

      if (cloudinaryEnabled()) {
        try {
          // An avatar is drawn at 96px in a profile and a phone's width in
          // the photo viewer. 640 is sharp at both, and it is what the app and
          // the web account already shrink to before sending, so nothing is
          // thrown away twice. A 6MB phone photo becomes tens of KB.
          // A product photograph is shown edge to edge, so it keeps more.
          await attachUploads([req.file], { folder, maxEdge });
        } catch (e) {
          return next(new AppError('Could not store that photo. Please try again.', 502));
        }
      }
      next();
    });
  };
}

exports.uploadWorkerAvatar = avatarParser('ebutech/worker-avatars');
exports.uploadClientAvatar = avatarParser('ebutech/client-avatars');
/* A SHOP PRODUCT'S PHOTOGRAPH, uploaded by an admin. The same parser and the
   same rules (JPG, PNG or WEBP, under 5MB, extension from the type), public
   for the same reason an avatar is: it is shown to everybody. 1600 on the
   long edge, because it fills the width of a phone and a desktop column. */
exports.uploadProductPhoto = avatarParser('ebutech/products', 1600);

exports.AVATAR_DIR = AVATAR_DIR;
