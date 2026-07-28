// middleware/upload.js
// Handles optional photo/document uploads attached to a Service Request Form submission.
//
// Storage is durable-first: when Cloudinary is configured (CLOUDINARY_* env vars)
// files are uploaded there and the DB keeps a permanent secure_url. Otherwise
// they fall back to local disk under /uploads/service-requests, served statically
// (see app.js) so the admin dashboard can still preview/download them. These are
// low-sensitivity attachments, so they use Cloudinary's public 'upload' delivery
// (unguessable URL) to keep the dashboard preview simple.

const multer = require('multer');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const AppError = require('../utils/AppError');
const { cloudinaryEnabled, attachUploads } = require('../utils/cloudinary');

const UPLOAD_DIR = path.join(__dirname, '..', 'uploads', 'service-requests');
if (!fs.existsSync(UPLOAD_DIR)) fs.mkdirSync(UPLOAD_DIR, { recursive: true });

// Map each allowed mime type to a safe, canonical extension. On the disk
// fallback the stored file's extension is ALWAYS derived from this map — never
// from the user's filename — so a file that spoofs its mime type to something
// like text/html or image/svg+xml (script-carrying) can never be written with an
// executable extension and later served/rendered as HTML from /uploads.
const MIME_EXT = {
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
  'image/gif': '.gif',
  'application/pdf': '.pdf',
};
const ALLOWED_MIME_TYPES = Object.keys(MIME_EXT);

// When Cloudinary is on we keep the file in memory to stream it up; otherwise we
// write straight to disk. Decided once at boot from the env.
const storage = cloudinaryEnabled()
  ? multer.memoryStorage()
  : multer.diskStorage({
      destination: (req, file, cb) => cb(null, UPLOAD_DIR),
      filename: (req, file, cb) => {
        const unique = crypto.randomBytes(8).toString('hex');
        const ext = MIME_EXT[file.mimetype] || '.bin';
        cb(null, `${Date.now()}-${unique}${ext}`);
      },
    });

const fileFilter = (req, file, cb) => {
  if (ALLOWED_MIME_TYPES.includes(file.mimetype)) return cb(null, true);
  cb(new Error('Only JPG, PNG, WEBP, GIF images or PDF documents are allowed.'));
};

const upload = multer({
  storage,
  fileFilter,
  limits: {
    fileSize: 8 * 1024 * 1024, // 8MB per file
    files: 5,
  },
});

// Service Request Form sends files under the field name "attachments"
const uploadMiddleware = upload.array('attachments', 5);

/** Wraps multer so file-size/type/count errors surface as friendly AppError(422)
 *  responses, then pushes the files to Cloudinary when enabled. */
exports.uploadAttachments = (req, res, next) => {
  uploadMiddleware(req, res, async (err) => {
    if (err) {
      if (err instanceof multer.MulterError) {
        const messages = {
          LIMIT_FILE_SIZE: 'Each file must be smaller than 8MB.',
          LIMIT_FILE_COUNT: 'You can attach up to 5 files.',
          LIMIT_UNEXPECTED_FILE: 'Unexpected file field.',
        };
        return next(new AppError(messages[err.code] || err.message, 422));
      }
      return next(new AppError(err.message, 422));
    }
    if (cloudinaryEnabled() && req.files && req.files.length) {
      try {
        await attachUploads(req.files, { folder: 'ebutech/service-requests', type: 'upload' });
      } catch (e) {
        return next(new AppError('Could not upload your attachment. Please try again.', 502));
      }
    }
    next();
  });
};
