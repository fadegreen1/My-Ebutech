// middleware/upload.js
// Handles optional photo/document uploads attached to a Service Request Form submission.
// Files are stored on disk under /uploads/service-requests and served statically
// (see app.js) so the admin dashboard can preview/download them.

const multer = require('multer');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const AppError = require('../utils/AppError');

const UPLOAD_DIR = path.join(__dirname, '..', 'uploads', 'service-requests');
if (!fs.existsSync(UPLOAD_DIR)) fs.mkdirSync(UPLOAD_DIR, { recursive: true });

// Map each allowed mime type to a safe, canonical extension. The stored file's
// extension is ALWAYS derived from this map — never from the user's filename —
// so a file that spoofs its mime type to something like text/html or image/svg+xml
// (script-carrying) can never be written with an executable extension and later
// served/rendered as HTML from the public /uploads path.
const MIME_EXT = {
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
  'image/gif': '.gif',
  'application/pdf': '.pdf',
};
const ALLOWED_MIME_TYPES = Object.keys(MIME_EXT);

const storage = multer.diskStorage({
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

/** Wraps multer so file-size/type/count errors surface as friendly AppError(422) responses */
exports.uploadAttachments = (req, res, next) => {
  uploadMiddleware(req, res, (err) => {
    if (!err) return next();
    if (err instanceof multer.MulterError) {
      const messages = {
        LIMIT_FILE_SIZE: 'Each file must be smaller than 8MB.',
        LIMIT_FILE_COUNT: 'You can attach up to 5 files.',
        LIMIT_UNEXPECTED_FILE: 'Unexpected file field.',
      };
      return next(new AppError(messages[err.code] || err.message, 422));
    }
    next(new AppError(err.message, 422));
  });
};
