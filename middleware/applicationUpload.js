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

/**
 * The canonical extension for each accepted type — derived from the MIME, never
 * from the uploaded filename.
 *
 * THE BUG THIS REPLACES was an unauthenticated path to running script in the
 * admin panel. The old filter accepted a file when the mime OR the extension
 * was allowed, and then took the stored extension from `originalname`. So a
 * part declaring `Content-Type: text/html` with `filename="cv.pdf"` was
 * accepted on the strength of the extension, and the DB recorded
 * `mimeType: 'text/html'` — which the admin download route then echoed back as
 * the Content-Type, inline. The document executed on the admin panel's own
 * origin, with the admin's session, and the CSP allows 'unsafe-inline'.
 * /api/careers/apply needs no login, so anyone on the internet could plant it.
 */
const MIME_EXT = {
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
  'application/pdf': '.pdf',
  'application/msword': '.doc',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': '.docx',
};

// When Cloudinary is on we keep files in memory to stream them up; otherwise we
// write to the secure (non-public) directory. Decided once at boot from the env.
const storage = cloudinaryEnabled()
  ? multer.memoryStorage()
  : multer.diskStorage({
      destination: (req, file, cb) => cb(null, SECURE_DIR),
      filename: (req, file, cb) => {
        const unique = crypto.randomBytes(12).toString('hex');
        // From the MIME, which the filter has already checked against the
        // allowlist — not from the filename, which the uploader chose.
        const ext = MIME_EXT[file.mimetype] || '.bin';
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
  // BOTH, not either. This was `okMime || okExt`, which let a part through on
  // the strength of whichever half the uploader chose to make look innocent —
  // and the two halves are independently attacker-controlled, so an OR here
  // means no check at all.
  const okMime = IMAGE_MIMES.includes(file.mimetype) || DOC_MIMES.includes(file.mimetype);
  const okExt = DOC_EXTS.includes(ext);
  if (okMime && okExt) return cb(null, true);
  cb(new Error('Only PDF, DOC, DOCX, JPG, PNG or WEBP files are allowed.'));
};

const FIELDS = [
  { name: 'cv', maxCount: 1 },
  { name: 'certificates', maxCount: 6 },
  { name: 'engineeringLicense', maxCount: 1 },
  { name: 'corenRegistration', maxCount: 1 },
  /* Asked of a Driver, and of nobody else. Multer rejects the whole upload on
     an unexpected field name, so a field the form can send has to be declared
     here or the submission fails with a message about nothing an applicant
     did. */
  { name: 'driversLicence', maxCount: 1 },
  { name: 'governmentId', maxCount: 1 },
  { name: 'proofOfAddress', maxCount: 1 },
  { name: 'selfie', maxCount: 1 },
  { name: 'guarantorId', maxCount: 1 },
];

/* 6MB, not 10, and the reason is memory rather than storage.
 *
 * When Cloudinary is on, multer buffers the WHOLE multipart body in RAM before
 * the handler runs. Thirteen parts at 10MB is 130MB per concurrent request on a
 * 512MB instance — three applicants at once and the process is killed, taking
 * the entire site with it, not just the form.
 *
 * 6MB is still generous for what is actually being asked for: a CV, photos of
 * an ID and a utility bill. The page now re-encodes every image before it is
 * sent (public/apply.js), so a phone photo arrives at roughly 300KB and this
 * ceiling is only ever reached by a PDF.
 */
const upload = multer({
  storage,
  fileFilter,
  limits: { fileSize: 6 * 1024 * 1024, files: 14 },
}).fields(FIELDS);

exports.SECURE_DIR = SECURE_DIR;

exports.uploadApplicationFiles = (req, res, next) => {
  upload(req, res, async (err) => {
    if (err) {
      if (err instanceof multer.MulterError) {
        const messages = {
          LIMIT_FILE_SIZE: 'Each file must be smaller than 6MB. Photos are compressed automatically — a PDF this large usually needs re-saving.',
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
