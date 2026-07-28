// middleware/applicationUpload.js
// Multipart handling for "Become an EBUTECH Professional" applications.
//
// SECURITY: these are sensitive identity documents (IDs, selfies, CVs). They are
// NEVER served from a public path. When Cloudinary is configured they are stored
// as private 'authenticated' assets and can only be opened through a short-lived
// signed URL that the authenticated, role-checked, access-logged admin download
// route generates. On the disk fallback they are written to
// `secure-uploads/applications/` (also never passed to express.static). On-disk /
// Cloudinary names are random; the original filename is only kept in the DB record.

'use strict';

const multer = require('multer');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const AppError = require('../utils/AppError');
const { cloudinaryEnabled, attachUploads } = require('../utils/cloudinary');

const SECURE_DIR = path.join(__dirname, '..', 'secure-uploads', 'applications');
if (!fs.existsSync(SECURE_DIR)) fs.mkdirSync(SECURE_DIR, { recursive: true });

const IMAGE_MIMES = ['image/jpeg', 'image/png', 'image/webp'];
const DOC_MIMES = [
  'application/pdf',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
];
const DOC_EXTS = ['.pdf', '.doc', '.docx', '.jpg', '.jpeg', '.png', '.webp'];

// When Cloudinary is on we keep files in memory to stream them up; otherwise we
// write to the secure (non-public) directory. Decided once at boot from the env.
const storage = cloudinaryEnabled()
  ? multer.memoryStorage()
  : multer.diskStorage({
      destination: (req, file, cb) => cb(null, SECURE_DIR),
      filename: (req, file, cb) => {
        const unique = crypto.randomBytes(12).toString('hex');
        const ext = path.extname(file.originalname).toLowerCase();
        cb(null, `${Date.now()}-${unique}${ext}`);
      },
    });

const fileFilter = (req, file, cb) => {
  const ext = path.extname(file.originalname).toLowerCase();
  // Selfie must be an image (it comes from the live camera capture).
  if (file.fieldname === 'selfie') {
    return IMAGE_MIMES.includes(file.mimetype)
      ? cb(null, true)
      : cb(new Error('The selfie must be an image (JPG or PNG).'));
  }
  const okMime = IMAGE_MIMES.includes(file.mimetype) || DOC_MIMES.includes(file.mimetype);
  const okExt = DOC_EXTS.includes(ext);
  if (okMime || okExt) return cb(null, true);
  cb(new Error('Only PDF, DOC, DOCX, JPG, PNG or WEBP files are allowed.'));
};

const FIELDS = [
  { name: 'cv', maxCount: 1 },
  { name: 'certificates', maxCount: 6 },
  { name: 'engineeringLicense', maxCount: 1 },
  { name: 'corenRegistration', maxCount: 1 },
  { name: 'governmentId', maxCount: 1 },
  { name: 'proofOfAddress', maxCount: 1 },
  { name: 'selfie', maxCount: 1 },
  { name: 'guarantorId', maxCount: 1 },
];

const upload = multer({
  storage,
  fileFilter,
  limits: { fileSize: 10 * 1024 * 1024, files: 14 }, // 10MB per file
}).fields(FIELDS);

exports.SECURE_DIR = SECURE_DIR;

exports.uploadApplicationFiles = (req, res, next) => {
  upload(req, res, async (err) => {
    if (err) {
      if (err instanceof multer.MulterError) {
        const messages = {
          LIMIT_FILE_SIZE: 'Each file must be smaller than 10MB.',
          LIMIT_FILE_COUNT: 'Too many files uploaded.',
          LIMIT_UNEXPECTED_FILE: 'Unexpected file field in the upload.',
        };
        return next(new AppError(messages[err.code] || err.message, 422));
      }
      return next(new AppError(err.message, 422));
    }
    if (cloudinaryEnabled() && req.files) {
      try {
        // 'authenticated' → private; retrievable only via a signed URL.
        await attachUploads(req.files, { folder: 'ebutech/applications', type: 'authenticated' });
      } catch (e) {
        return next(new AppError('Could not upload your documents. Please try again.', 502));
      }
    }
    next();
  });
};
