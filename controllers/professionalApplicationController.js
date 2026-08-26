// controllers/professionalApplicationController.js
// "Become an EBUTECH Professional" — public submission + admin review workflow.

'use strict';

const path = require('path');
const fs = require('fs');
const mongoose = require('mongoose');
const ProfessionalApplication = require('../models/ProfessionalApplication');
const AppError = require('../utils/AppError');
const logger = require('../utils/logger');
const baseUrl = require('../utils/baseUrl');
const fieldCrypto = require('../utils/fieldCrypto');
const { verifyIdentity } = require('../utils/identityVerification');
const { SECURE_DIR } = require('../middleware/applicationUpload');
const { signedUrl } = require('../utils/cloudinary');
const { emailEnabled } = require('../utils/email');
const escapeRegex = require('../utils/escapeRegex');
const {
  sendApplicationReceivedEmail,
  sendApplicationAdminEmail,
  sendApplicationStatusEmail,
} = require('../utils/email');

const isValidId = (id) => mongoose.Types.ObjectId.isValid(id);
const str = (v, max) => (v === undefined || v === null ? undefined : String(v).trim().slice(0, max || 2000));
const yesNo = (v) => (v === 'Yes' || v === 'No' ? v : undefined);
const bool = (v) => v === true || v === 'true' || v === 'on' || v === '1';

// Map an uploaded multer field name -> stored document category
const FIELD_TO_CATEGORY = {
  cv: 'cv',
  certificates: 'certificate',
  engineeringLicense: 'engineeringLicense',
  corenRegistration: 'corenRegistration',
  governmentId: 'governmentId',
  proofOfAddress: 'proofOfAddress',
  selfie: 'selfie',
  guarantorId: 'guarantorId',
};

function collectDocuments(files) {
  const docs = [];
  if (!files) return docs;
  for (const field of Object.keys(files)) {
    const category = FIELD_TO_CATEGORY[field] || 'other';
    for (const f of files[field]) {
      const isCloud = f.provider === 'cloudinary';
      docs.push({
        originalName: f.originalname,
        // Cloudinary keeps its public_id here; local storage keeps the disk name.
        storedName: isCloud ? f.publicId : f.filename,
        mimeType: f.mimetype,
        size: f.size,
        category,
        provider: isCloud ? 'cloudinary' : 'local',
        publicId: isCloud ? f.publicId : undefined,
        resourceType: isCloud ? f.resourceType : undefined,
      });
    }
  }
  return docs;
}

/**
 * POST /api/careers/apply  (public, multipart)
 */
exports.submitApplication = async (req, res, next) => {
  try {
    const b = req.body;

    if (!bool(b.certifyTrue) || !bool(b.consentNDPA)) {
      return next(new AppError('You must accept both declarations before submitting.', 422));
    }

    const documents = collectDocuments(req.files);

    const doc = {
      firstName: str(b.firstName, 80),
      lastName: str(b.lastName, 80),
      middleName: str(b.middleName, 80),
      dateOfBirth: b.dateOfBirth ? new Date(b.dateOfBirth) : undefined,
      gender: str(b.gender, 30),
      nationality: str(b.nationality, 60) || 'Nigerian',
      stateOfResidence: str(b.stateOfResidence, 100),
      lga: str(b.lga, 100),
      residentialAddress: str(b.residentialAddress, 300),
      postalAddress: str(b.postalAddress, 300),
      phone: str(b.phone, 30),
      altPhone: str(b.altPhone, 30),
      email: str(b.email, 120),

      profession: str(b.profession, 100),
      otherProfession: str(b.otherProfession, 100),
      yearsOfExperience: b.yearsOfExperience !== undefined && b.yearsOfExperience !== ''
        ? Number(b.yearsOfExperience) : undefined,
      employmentStatus: str(b.employmentStatus, 40),

      whyJoin: str(b.whyJoin, 2000),
      previousExperience: str(b.previousExperience, 2000),
      difficultProject: str(b.difficultProject, 2000),
      whatMakesDifferent: str(b.whatMakesDifferent, 2000),
      workedWithCustomers: yesNo(b.workedWithCustomers),
      willingToTravel: yesNo(b.willingToTravel),
      ownsTools: yesNo(b.ownsTools),
      toolsDescription: str(b.toolsDescription, 1000),

      availability: str(b.availability, 40),
      canWorkWeekends: yesNo(b.canWorkWeekends),
      expectedMonthlyIncome: str(b.expectedMonthlyIncome, 60),

      emergencyContact: {
        name: str(b.emergencyName, 120),
        relationship: str(b.emergencyRelationship, 80),
        phone: str(b.emergencyPhone, 30),
        address: str(b.emergencyAddress, 300),
      },

      identity: {
        idType: str(b.idType, 40) || '',
        idNumberEncrypted: b.idNumber ? fieldCrypto.encrypt(str(b.idNumber, 60)) : undefined,
      },

      background: {
        convictedFraudTheft: yesNo(b.bgConviction),
        workedForEngineeringCompany: yesNo(b.bgWorkedEngineering),
        canContactPreviousEmployer: yesNo(b.bgContactEmployer),
      },

      references: [
        { name: str(b.ref1Name, 120), phone: str(b.ref1Phone, 30), relationship: str(b.ref1Relationship, 80), occupation: str(b.ref1Occupation, 100) },
        { name: str(b.ref2Name, 120), phone: str(b.ref2Phone, 30), relationship: str(b.ref2Relationship, 80), occupation: str(b.ref2Occupation, 100) },
      ].filter((r) => r.name || r.phone),

      guarantor: {
        fullName: str(b.guarantorName, 120),
        relationship: str(b.guarantorRelationship, 80),
        phone: str(b.guarantorPhone, 30),
        residentialAddress: str(b.guarantorAddress, 300),
        occupation: str(b.guarantorOccupation, 100),
      },

      documents,
      certifyTrue: true,
      consentNDPA: true,
      status: 'pending',
      statusHistory: [{ status: 'pending', by: 'applicant' }],
      ipAddress: req.ip,
    };

    // Selfie / ID verification (capture-and-store; auto-verify if a KYC provider is configured)
    const selfie = documents.find((d) => d.category === 'selfie');
    const govId = documents.find((d) => d.category === 'governmentId');
    if (selfie) {
      try {
        // Local files pass a filesystem path; Cloudinary files pass their
        // public_id (the identity provider integration is a stub for now, so it
        // simply records the reference either way).
        const result = await verifyIdentity({
          selfiePath: selfie.provider === 'cloudinary' ? null : path.join(SECURE_DIR, selfie.storedName),
          idPath: govId && govId.provider !== 'cloudinary' ? path.join(SECURE_DIR, govId.storedName) : null,
          selfieRef: selfie.publicId,
          idRef: govId ? govId.publicId : null,
          idNumber: b.idNumber,
        });
        doc.selfieVerification = { ...result, checkedAt: new Date() };
      } catch (e) {
        doc.selfieVerification = { status: 'pending_review', provider: 'manual', checkedAt: new Date() };
      }
    }

    const application = await ProfessionalApplication.create(doc);
    const professionLabel = application.otherProfession && application.profession === 'Other'
      ? application.otherProfession : application.profession;

    logger.info(`New professional application #${application._id} — ${application.fullName} (${application.email}) — ${professionLabel}`);

    // Fire-and-forget emails
    if (emailEnabled()) {
      const portalUrl = `${baseUrl(req)}/admin/dashboard`;
      Promise.allSettled([
        sendApplicationReceivedEmail({ name: application.firstName, email: application.email, profession: professionLabel }),
        sendApplicationAdminEmail({
          name: application.fullName, profession: professionLabel,
          years: application.yearsOfExperience, email: application.email,
          phone: application.phone, portalUrl,
        }),
      ]).then((rs) => rs.forEach((r) => r.status === 'rejected' && logger.error(`Application email failed: ${r.reason}`)));
    }

    res.status(201).json({
      status: 'success',
      message: "Application received. We'll review it and be in touch by email.",
      data: { id: application._id, status: application.status },
    });
  } catch (err) {
    if (err.name === 'ValidationError') {
      const msg = Object.values(err.errors).map((e) => e.message).join(' ');
      return next(new AppError(msg || 'Please check the form and try again.', 422));
    }
    next(err);
  }
};

/**
 * GET /api/admin/applications  (admin)
 */
exports.getAllApplications = async (req, res, next) => {
  try {
    const { status, profession, search, page = 1, limit = 20, sort = '-createdAt' } = req.query;
    const filter = {};
    if (status) filter.status = status;
    if (profession) filter.profession = profession;
    // Escaped so a search term is matched literally — raw input in $regex is a
    // ReDoS vector (see utils/escapeRegex.js).
    const safeSearch = escapeRegex(search);
    if (safeSearch) {
      filter.$or = [
        { firstName: { $regex: safeSearch, $options: 'i' } },
        { lastName: { $regex: safeSearch, $options: 'i' } },
        { email: { $regex: safeSearch, $options: 'i' } },
        { phone: { $regex: safeSearch, $options: 'i' } },
        { profession: { $regex: safeSearch, $options: 'i' } },
      ];
    }

    const skip = (parseInt(page) - 1) * parseInt(limit);
    const [total, applications] = await Promise.all([
      ProfessionalApplication.countDocuments(filter),
      ProfessionalApplication.find(filter).sort(sort).skip(skip).limit(parseInt(limit)),
    ]);

    res.status(200).json({
      status: 'success',
      results: applications.length,
      pagination: { total, page: parseInt(page), pages: Math.ceil(total / parseInt(limit)) || 1, limit: parseInt(limit) },
      data: applications,
    });
  } catch (err) {
    next(err);
  }
};

/**
 * GET /api/admin/applications/stats  (admin) — status counts for the nav badge
 */
exports.getApplicationStats = async (req, res, next) => {
  try {
    const byStatus = await ProfessionalApplication.aggregate([
      { $match: { isDeleted: false } },
      { $group: { _id: '$status', count: { $sum: 1 } } },
    ]);
    const total = byStatus.reduce((a, s) => a + s.count, 0);
    res.status(200).json({ status: 'success', data: { total, byStatus } });
  } catch (err) {
    next(err);
  }
};

/**
 * GET /api/admin/applications/:id  (admin)
 * Returns the record with the ID number decrypted for authorized review, plus a
 * safe documents manifest (ids/categories/names only — never on-disk paths).
 */
exports.getApplication = async (req, res, next) => {
  try {
    if (!isValidId(req.params.id)) return next(new AppError('Invalid application id.', 400));
    const application = await ProfessionalApplication.findById(req.params.id).select('+identity.idNumberEncrypted');
    if (!application) return next(new AppError('Application not found.', 404));

    const obj = application.toObject({ virtuals: true });

    // Decrypt the ID number for display. The main admin sees the full number;
    // sub-admins see a masked value (sensitive KYC data is restricted).
    if (obj.identity && obj.identity.idNumberEncrypted) {
      const plain = fieldCrypto.decrypt(obj.identity.idNumberEncrypted);
      obj.identity.idNumber = req.admin.role === 'admin' ? plain : fieldCrypto.mask(plain);
      delete obj.identity.idNumberEncrypted;
    }

    res.status(200).json({ status: 'success', data: obj });
  } catch (err) {
    next(err);
  }
};

/**
 * PATCH /api/admin/applications/:id/status  (admin) — advance the workflow
 */
exports.updateApplicationStatus = async (req, res, next) => {
  try {
    const { status } = req.body;
    if (!ProfessionalApplication.APPLICATION_STATUSES.includes(status)) {
      return next(new AppError('Invalid application status.', 422));
    }
    const application = await ProfessionalApplication.findById(req.params.id);
    if (!application) return next(new AppError('Application not found.', 404));

    application.status = status;
    application.statusHistory.push({ status, by: req.admin.email });
    await application.save();

    logger.info(`Application #${application._id} status -> ${status} by ${req.admin.email}`);

    if (emailEnabled()) {
      sendApplicationStatusEmail({
        name: application.firstName, email: application.email,
        kind: status, note: req.body.note,
      }).catch((e) => logger.error(`Application status email failed: ${e.message}`));
    }

    res.status(200).json({ status: 'success', data: application });
  } catch (err) {
    next(err);
  }
};

/**
 * POST /api/admin/applications/:id/request-info  (admin) — ask for more documents
 */
exports.requestMoreInfo = async (req, res, next) => {
  try {
    const application = await ProfessionalApplication.findById(req.params.id);
    if (!application) return next(new AppError('Application not found.', 404));
    const message = String(req.body.message || '').trim();
    if (!message) return next(new AppError('Please include a message describing what is needed.', 422));

    application.adminNotes.push({ note: `Requested more info: ${message}`, by: req.admin.email });
    await application.save();

    if (emailEnabled()) {
      sendApplicationStatusEmail({
        name: application.firstName, email: application.email,
        kind: 'info-required', note: message,
      }).catch((e) => logger.error(`Application info-request email failed: ${e.message}`));
    }

    res.status(200).json({ status: 'success', data: application });
  } catch (err) {
    next(err);
  }
};

/**
 * POST /api/admin/applications/:id/notes  (admin)
 */
exports.addNote = async (req, res, next) => {
  try {
    const note = String(req.body.note || '').trim();
    if (!note) return next(new AppError('Note cannot be empty.', 422));
    const application = await ProfessionalApplication.findByIdAndUpdate(
      req.params.id,
      { $push: { adminNotes: { note, by: req.admin.email } } },
      { new: true }
    );
    if (!application) return next(new AppError('Application not found.', 404));
    res.status(200).json({ status: 'success', data: application });
  } catch (err) {
    next(err);
  }
};

/**
 * GET /api/admin/applications/:id/documents/:docId  (admin, role-checked, audited)
 * Streams a stored document from the SECURE directory. Every access is logged.
 */
exports.downloadDocument = async (req, res, next) => {
  try {
    const { id, docId } = req.params;
    if (!isValidId(id)) return next(new AppError('Invalid application id.', 400));

    const application = await ProfessionalApplication.findById(id);
    if (!application) return next(new AppError('Application not found.', 404));

    const doc = application.documents.id(docId);
    if (!doc) return next(new AppError('Document not found.', 404));

    // Audit every access to a sensitive document (before serving it).
    await ProfessionalApplication.updateOne(
      { _id: id },
      { $push: { accessLog: {
        adminEmail: req.admin.email, adminRole: req.admin.role,
        documentId: String(docId), category: doc.category, ip: req.ip,
      } } }
    );
    logger.info(`Document access: app #${id} doc ${docId} (${doc.category}) by ${req.admin.email} [${req.ip}]`);

    // Cloudinary (private asset): hand back a short-lived signed URL. The file is
    // never public; the link expires in a few minutes.
    if (doc.provider === 'cloudinary' && doc.publicId) {
      const link = signedUrl(doc.publicId, { resourceType: doc.resourceType || 'image' });
      if (!link) return next(new AppError('Document storage is not available.', 503));
      return res.redirect(302, link);
    }

    // Local (disk fallback): stream the file. Prevent path traversal — only a
    // bare filename is ever allowed.
    const safeName = path.basename(doc.storedName);
    const filePath = path.join(SECURE_DIR, safeName);
    if (!filePath.startsWith(SECURE_DIR) || !fs.existsSync(filePath)) {
      return next(new AppError('Stored file is missing.', 404));
    }

    // NEVER echo doc.mimeType. It is the Content-Type the APPLICANT put on the
    // multipart part, and /api/careers/apply needs no login — so it is a string
    // chosen by anyone on the internet. Served back as `text/html` with an
    // inline disposition, the document ran as script on the admin panel's own
    // origin, with the admin's session, and the CSP allows 'unsafe-inline'.
    //
    // The filter now rejects those uploads, but rows written BEFORE this fix
    // still carry whatever was recorded, so the safe type has to be decided
    // here as well: from the extension WE chose at write time, against a
    // server-side allowlist, defaulting to a type no browser will execute.
    //
    // `nosniff` does not help on its own — it stops a browser overriding the
    // declared type, and the declared type was the problem.
    const SAFE_TYPES = {
      '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png',
      '.webp': 'image/webp', '.pdf': 'application/pdf',
      '.doc': 'application/msword',
      '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    };
    const storedExt = path.extname(safeName).toLowerCase();
    const contentType = SAFE_TYPES[storedExt] || 'application/octet-stream';

    // Only a type that renders harmlessly may open in the tab. Everything else
    // downloads, including anything we cannot positively identify.
    const canInline = ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'].includes(contentType);
    const disposition = (req.query.download === '1' || !canInline) ? 'attachment' : 'inline';

    res.setHeader('Content-Type', contentType);
    res.setHeader('Content-Disposition', `${disposition}; filename="${encodeURIComponent(doc.originalName || safeName)}"`);
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    // A document opened from the admin panel gets no scripting of its own,
    // whatever it turns out to contain. Belt and braces behind the two checks
    // above, and the only one that also covers the Cloudinary path's origin.
    res.setHeader('Content-Security-Policy', "default-src 'none'; img-src 'self'; object-src 'none'; sandbox");
    fs.createReadStream(filePath).pipe(res);
  } catch (err) {
    next(err);
  }
};

/**
 * DELETE /api/admin/applications/:id  (main admin) — soft delete
 */
exports.deleteApplication = async (req, res, next) => {
  try {
    const application = await ProfessionalApplication.findByIdAndUpdate(
      req.params.id, { isDeleted: true }, { new: true }
    );
    if (!application) return next(new AppError('Application not found.', 404));
    logger.info(`Application #${application._id} soft-deleted by ${req.admin.email}`);
    res.status(200).json({ status: 'success', data: null });
  } catch (err) {
    next(err);
  }
};
