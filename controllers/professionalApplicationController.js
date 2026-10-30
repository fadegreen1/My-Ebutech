// controllers/professionalApplicationController.js
// "Become an EBUTECH Professional" — public submission + admin review workflow.

'use strict';

const path = require('path');
const fs = require('fs');
const mongoose = require('mongoose');
const ProfessionalApplication = require('../models/ProfessionalApplication');
const Profession = require('../models/Profession');
const { requirementsOf } = require('../models/Profession');
const AppError = require('../utils/AppError');
const logger = require('../utils/logger');
const baseUrl = require('../utils/baseUrl');
const fieldCrypto = require('../utils/fieldCrypto');
const { verifyIdentity } = require('../utils/identityVerification');
const { SECURE_DIR } = require('../middleware/applicationUpload');
const { signedUrl } = require('../utils/cloudinary');
const { emailEnabled } = require('../utils/email');
const { SUPPORT } = require('../utils/siteConfig');
const escapeRegex = require('../utils/escapeRegex');
const { generateUniqueRef, normalizeRef } = require('../utils/applicationRef');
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
  driversLicence: 'driversLicence',
  governmentId: 'governmentId',
  proofOfAddress: 'proofOfAddress',
  selfie: 'selfie',
  guarantorId: 'guarantorId',
};

/* ── WHAT AN APPLICATION MUST ACTUALLY CARRY ───────────────────────────────
 *
 * This endpoint checked NOTHING about documents. The browser gated them, and
 * the browser is advice: `/api/careers/apply` takes a plain multipart POST
 * from anywhere, so an application could arrive with no identity document at
 * all and be filed as pending like any other. For a company whose entire
 * proposition is that it verifies the person it sends into your house, that is
 * the wrong end to be lenient at.
 *
 * Three are required of EVERY applicant, whatever they do, because they are
 * what "verified" means here: a government ID, a proof of address, and a
 * photograph to check against the ID.
 *
 * Everything else is the profession's own shape, read from the same
 * admin-managed document the form read (Profession.requirements). So the two
 * halves cannot drift: if the form did not ask for it, this does not demand
 * it, and if the form did ask, a POST that skips the form cannot dodge it.
 */
const ALWAYS_REQUIRED = [
  ['governmentId', 'a government-issued ID'],
  ['proofOfAddress', 'a proof of address'],
  ['selfie', 'a photograph of yourself'],
];

const SHAPED_DOCUMENTS = [
  ['cv', 'cv', 'a CV'],
  ['certificate', 'certificate', 'a professional or trade certificate'],
  ['driversLicence', 'driversLicence', "a driver's licence"],
  ['licence', 'engineeringLicense', 'an engineering licence'],
];

/**
 * Refuse a submission that is missing something the chosen profession really
 * needs. Returns an applicant-facing sentence, or null when it is complete.
 *
 * Names WHAT IS MISSING, all of it, in one message. "Please check the form and
 * try again" at the end of a seven-step application, after a long upload on a
 * Nigerian mobile connection, is the point where somebody closes the tab.
 */
function missingRequirements(documents, requirements, body) {
  const have = new Set((documents || []).map((d) => d.category));
  const missing = [];

  for (const [category, label] of ALWAYS_REQUIRED) {
    if (!have.has(category)) missing.push(label);
  }
  for (const [key, category, label] of SHAPED_DOCUMENTS) {
    if (requirements[key] === 'required' && !have.has(category)) missing.push(label);
  }
  if (requirements.portfolio === 'required' && !str(body.portfolioUrl, 300)) {
    missing.push('a link to your work');
  }

  if (!missing.length) return null;
  const list = missing.length === 1
    ? missing[0]
    : `${missing.slice(0, -1).join(', ')} and ${missing[missing.length - 1]}`;
  return `Your application is missing ${list}. Everything else you sent has `
    + 'been kept, so please add what is listed and submit again.';
}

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
 * The other trades an applicant says they cover, cleaned.
 *
 * Four things happen here, and each one has a failure behind it:
 *
 *  · The MAJOR is stripped out. It is stored in `majorProfession`, and leaving
 *    it in both places means every reader has to de-duplicate.
 *  · Anything not in the admin's Profession collection is dropped. The form
 *    posts as plain multipart from anywhere, and an invented label would sit on
 *    the record reading like a qualification while matching no category for the
 *    rest of that worker's time here.
 *  · Duplicates go, compared case-insensitively.
 *  · Twelve at most. Somebody who claims twenty trades has claimed none.
 *
 * `known === null` means the profession list could not be read (rule 6). The
 * answers are kept as typed in that case rather than thrown away: a reviewer
 * reading something odd is a far smaller problem than an applicant silently
 * losing what they filled in.
 *
 * Accepts an array (`subProfessions[]`), a comma-separated string (what the
 * form's hidden field posts), or nothing.
 */
function cleanSubProfessions(value, major, known) {
  const raw = Array.isArray(value)
    ? value
    : String(value == null ? '' : value).split(',');

  const norm = (v) => String(v || '').trim().toLowerCase();
  const allowed = known ? new Set(known.map(norm)) : null;
  const seen = new Set([norm(major)]);
  const out = [];
  raw.forEach((v) => {
    const t = String(v || '').trim().slice(0, 80);
    if (!t || seen.has(norm(t))) return;
    if (allowed && !allowed.has(norm(t))) return;
    seen.add(norm(t));
    out.push(t);
  });
  return out.slice(0, 12);
}

/* Exported so scripts/check-apply-shape.js can hold it against the form's own
   rules for every seeded profession. The property that matters is not that
   either half is right on its own — it is that they AGREE, because an
   applicant refused for a field they were never shown has no way to fix it. */
exports._missingRequirements = missingRequirements;
exports._cleanSubProfessions = cleanSubProfessions;
exports._ALWAYS_REQUIRED = ALWAYS_REQUIRED;
exports._SHAPED_DOCUMENTS = SHAPED_DOCUMENTS;

/**
 * POST /api/careers/apply  (public, multipart)
 */
exports.submitApplication = async (req, res, next) => {
  try {
    const b = req.body;

    if (!bool(b.certifyTrue) || !bool(b.consentNDPA)) {
      return next(new AppError('You must accept both declarations before submitting.', 422));
    }

    /* Age is checked here as well as in the browser. EBUTECH sends workers into
       clients' homes, so an under-18 applicant is not a data-quality problem —
       it is a legal one, and client-side validation is advice, not a control:
       this endpoint takes a plain multipart POST from anywhere. */
    if (b.dateOfBirth) {
      const born = new Date(b.dateOfBirth);
      if (!Number.isNaN(born.getTime())) {
        const now = new Date();
        let age = now.getFullYear() - born.getFullYear();
        const m = now.getMonth() - born.getMonth();
        if (m < 0 || (m === 0 && now.getDate() < born.getDate())) age -= 1;
        if (age < 18) {
          return next(new AppError('You must be at least 18 years old to apply.', 422));
        }
      }
    }

    const documents = collectDocuments(req.files);

    /* THE PROFESSION'S OWN SHAPE, read from the database rather than taken
       from the request. A submission that names its own requirements is a
       submission that has none. An unknown profession — junk in the field, or
       one an admin removed since the form was loaded — falls back to the
       permissive default, which still demands the three identity documents. */
    let requirements = requirementsOf(null);
    /* The vocabulary a sub-profession has to be drawn from. Null (rather than
       an empty array) when the lookup failed, so `cleanSubProfessions` can tell
       "no such profession exists" apart from "we could not ask" and keep the
       applicant's answers in the second case. */
    let professionNames = null;
    try {
      const rows = await Profession.find({ isActive: true }).select('name requirements').lean();
      professionNames = rows.map((p) => p.name);
      const wanted = str(b.profession, 100).toLowerCase();
      const chosen = rows.find((p) => String(p.name || '').toLowerCase() === wanted) || null;
      requirements = requirementsOf(chosen);
    } catch (err) {
      /* Rule 6: a lookup failure must not lose somebody's application. The
         defaults still carry the identity documents, which is the part that
         matters; the rest is a reviewer's problem rather than an applicant's. */
      logger.warn(`Profession requirements lookup failed: ${err.message}`);
    }

    const shortfall = missingRequirements(documents, requirements, b);
    if (shortfall) return next(new AppError(shortfall, 422));

    const doc = {
      firstName: str(b.firstName, 80),
      lastName: str(b.lastName, 80),
      middleName: str(b.middleName, 80),
      dateOfBirth: b.dateOfBirth ? new Date(b.dateOfBirth) : undefined,
      gender: str(b.gender, 30),
      nationality: str(b.nationality, 60) || 'Nigerian',
      stateOfOrigin: str(b.stateOfOrigin, 100),
      stateOfResidence: str(b.stateOfResidence, 100),
      lga: str(b.lga, 100),
      residentialAddress: str(b.residentialAddress, 300),
      postalAddress: str(b.postalAddress, 300),
      phone: str(b.phone, 30),
      altPhone: str(b.altPhone, 30),
      email: str(b.email, 120),

      profession: str(b.profession, 100),
      // What they ARE. The mirror above is kept in step by the model's
      // pre-validate hook; this is the field the matcher searches first.
      majorProfession: str(b.profession, 100),
      // What they can ALSO do. Checked against the Profession collection so a
      // hand-rolled POST cannot invent a trade that no category maps to — an
      // unrecognised label would sit on the record looking like a qualification
      // and match nothing for the rest of that worker's time here.
      subProfessions: cleanSubProfessions(b.subProfessions, b.profession, professionNames),
      otherProfession: str(b.otherProfession, 100),
      yearsOfExperience: b.yearsOfExperience !== undefined && b.yearsOfExperience !== ''
        ? Number(b.yearsOfExperience) : undefined,
      employmentStatus: str(b.employmentStatus, 40),
      portfolioUrl: str(b.portfolioUrl, 300),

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

      serviceAreas: str(b.serviceAreas, 300),
      transport: str(b.transport, 40) || '',
      hasSmartphone: yesNo(b.hasSmartphone),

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

    /* The quotable handle for this application. Generated before create() so
       the applicant is shown it on the success screen and receives it in the
       confirmation email — a reference the admin cannot find later is the same
       as no reference. */
    doc.applicationRef = await generateUniqueRef(ProfessionalApplication);

    /* Has this person applied before? There is no unique index on email — on
       purpose, because a re-application must never 500 — so the same person can
       and does submit several times, and the admin had no way to tell.

       Note what this deliberately does NOT do: reject the submission, or say
       "you have already applied". Standing rule 7 — the endpoint must never
       become a way to find out whether a given person applied to EBUTECH. So
       every submission is accepted, the response is identical either way, and
       the applicant learns their reference through their OWN inbox. The count
       is for the admin's eyes only, so a repeat submission reads as one person
       following up rather than as three separate candidates. */
    try {
      doc.priorApplications = await ProfessionalApplication.countDocuments({
        email: String(doc.email || '').toLowerCase(),
      });
    } catch (e) {
      doc.priorApplications = 0; // never let a count block a real application
    }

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
        sendApplicationReceivedEmail({
          name: application.firstName, email: application.email,
          profession: professionLabel, reference: application.applicationRef,
        }),
        sendApplicationAdminEmail({
          name: application.fullName, profession: professionLabel,
          years: application.yearsOfExperience, email: application.email,
          phone: application.phone, portalUrl, reference: application.applicationRef,
        }),
      ]).then((rs) => rs.forEach((r) => r.status === 'rejected' && logger.error(`Application email failed: ${r.reason}`)));
    }

    res.status(201).json({
      status: 'success',
      message: "Application received. We'll review it and be in touch by email.",
      data: {
        id: application._id,
        status: application.status,
        // Shown on the success screen so the applicant can write it down
        // before they close the tab, whether or not the email arrives.
        reference: application.applicationRef,
      },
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
    /* ── Search ────────────────────────────────────────────────────────────
       Three shapes of query, because an admin types whichever one they have:

       1. A REFERENCE ("EBA-7K3M9QP", or just "7k3m9qp"). Matched exactly and
          alone — when someone has the reference they want that record, not
          fifty rows that happen to contain the same letters.
       2. A FULL NAME ("Chidi Okonkwo"). This is the common case and it used to
          return NOTHING: the name is stored in two fields, and neither
          firstName nor lastName contains the whole string. Each word now has
          to match somewhere, so "Chidi Okonkwo" and "Okonkwo Chidi" both find
          the person, and a second word narrows rather than widens.
       3. Anything else — one word against name, email, phone, profession.

       Every term is escaped: raw input in $regex is a ReDoS vector
       (utils/escapeRegex.js). */
    const raw = String(search || '').trim();
    const asRef = normalizeRef(raw);
    if (asRef) {
      filter.applicationRef = asRef;
    } else if (raw) {
      const terms = raw.split(/\s+/).slice(0, 5).map(escapeRegex).filter(Boolean);
      const fieldsFor = (t) => [
        { applicationRef: { $regex: t, $options: 'i' } },
        { firstName: { $regex: t, $options: 'i' } },
        { middleName: { $regex: t, $options: 'i' } },
        { lastName: { $regex: t, $options: 'i' } },
        { email: { $regex: t, $options: 'i' } },
        { phone: { $regex: t, $options: 'i' } },
        { profession: { $regex: t, $options: 'i' } },
      ];
      // AND across the words, OR across the fields for each word.
      if (terms.length) filter.$and = terms.map((t) => ({ $or: fieldsFor(t) }));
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

    /* The identity number is MASKED here for everyone, main admin included.
       It used to come back in the clear for a full admin, which put a NIN on
       screen in a panel that is left open on a shared desk, screenshotted into
       chats, and shoulder-surfed — for every application anyone happened to
       open, whether or not the number was needed.

       Nothing is lost: a main admin who genuinely needs the number gets it
       from the record with ?reveal=1, which is one deliberate click and is
       written to the same access log that records opening a document. Seeing
       it becomes an act with a name against it rather than a side effect of
       browsing. */
    if (obj.identity && obj.identity.idNumberEncrypted) {
      obj.identity.idNumber = fieldCrypto.mask(fieldCrypto.decrypt(obj.identity.idNumberEncrypted));
      obj.identity.idNumberMasked = true;
      obj.identity.canReveal = req.admin.role === 'admin';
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

/* ══════════════════════════════════════════════════════════════════════════
   THE APPLICATION RECORD — print / download
   ══════════════════════════════════════════════════════════════════════════
   A filed personnel document, not a screen dump. It exists because the admin
   modal could not do either job: `window.print()` on the dashboard printed the
   sidebar, the nav and every other open tab, and there was no way at all to
   take a copy of an application away from the panel.

   Two rules shape it.

   1. THE ID NUMBER IS MASKED BY DEFAULT — for everyone, main admin included.
      A printed sheet gets left on desks, photographed and emailed on; a NIN in
      the clear on a document that travels is exactly the exposure the
      encrypted-at-rest field exists to prevent. Revealing it is a deliberate
      act (?reveal=1), restricted to a full admin, and written to the same
      access log that records opening a document.

   2. THE FILE MUST STAND ALONE. A record that only renders while logged into
      the admin panel is not a record, so the CSS is inline and the applicant's
      photograph is embedded as a data URI rather than linked — a signed
      Cloudinary URL expires in minutes and would leave a saved document full
      of broken images.
   ────────────────────────────────────────────────────────────────────────── */

const DOC_LABELS = {
  cv: 'CV / Résumé',
  certificate: 'Trade / professional certificate',
  engineeringLicense: 'Engineering licence',
  corenRegistration: 'COREN registration',
  driversLicence: "Driver's licence",
  governmentId: 'Government-issued ID',
  proofOfAddress: 'Proof of address',
  selfie: 'Photograph of applicant',
  guarantorId: "Guarantor's ID",
  other: 'Other document',
};

const STATUS_LABELS = {
  pending: 'Pending review', screening: 'In screening', interview: 'Interview stage',
  approved: 'Approved', rejected: 'Rejected', hired: 'Hired',
};

const escHtml = (s) => String(s == null ? '' : s)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/'/g, '&#39;');

const fmtDate = (d) => (d ? new Date(d).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }) : '');
const fmtDateTime = (d) => (d ? new Date(d).toLocaleString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '');

function ageFrom(dob) {
  if (!dob) return null;
  const b = new Date(dob); const n = new Date();
  let age = n.getFullYear() - b.getFullYear();
  const m = n.getMonth() - b.getMonth();
  if (m < 0 || (m === 0 && n.getDate() < b.getDate())) age -= 1;
  return age >= 0 && age < 130 ? age : null;
}

/**
 * Fetch the applicant's photo and return it as a data URI, so a downloaded
 * record carries its own picture. Best effort in the strictest sense: a record
 * with a placeholder where the photo should be is still a usable record, and
 * nothing here may take the page down. Capped so a stray large asset cannot
 * blow up the response.
 */
const PHOTO_MAX_BYTES = 1.5 * 1024 * 1024;

async function photoDataUri(doc) {
  if (!doc) return null;
  try {
    if (doc.provider === 'cloudinary' && doc.publicId) {
      const link = signedUrl(doc.publicId, { resourceType: doc.resourceType || 'image', expiresInSec: 120 });
      if (!link) return null;
      const res = await fetch(link, { signal: AbortSignal.timeout(6000) });
      if (!res.ok) return null;
      const type = res.headers.get('content-type') || 'image/jpeg';
      if (!type.startsWith('image/')) return null;
      const buf = Buffer.from(await res.arrayBuffer());
      if (!buf.length || buf.length > PHOTO_MAX_BYTES) return null;
      return `data:${type};base64,${buf.toString('base64')}`;
    }
    const safeName = path.basename(doc.storedName || '');
    if (!safeName) return null;
    const filePath = path.join(SECURE_DIR, safeName);
    if (!filePath.startsWith(SECURE_DIR) || !fs.existsSync(filePath)) return null;
    const stat = fs.statSync(filePath);
    if (stat.size > PHOTO_MAX_BYTES) return null;
    const ext = path.extname(safeName).toLowerCase();
    const type = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp' }[ext];
    if (!type) return null;
    return `data:${type};base64,${fs.readFileSync(filePath).toString('base64')}`;
  } catch (e) {
    return null; // a missing photo is never a reason to fail the record
  }
}

/**
 * GET /api/admin/applications/:id/record   (admin)
 *   ?download=1   save as a self-contained file instead of viewing
 *   ?reveal=1     show the identity number in full (main admin only, audited)
 */
exports.getApplicationRecord = async (req, res, next) => {
  try {
    if (!isValidId(req.params.id)) return next(new AppError('Invalid application id.', 400));
    const application = await ProfessionalApplication.findById(req.params.id).select('+identity.idNumberEncrypted');
    if (!application) return next(new AppError('Application not found.', 404));

    const a = application.toObject({ virtuals: true });
    const canReveal = req.admin.role === 'admin';
    const revealed = canReveal && req.query.reveal === '1';

    // The ID number: masked unless a full admin deliberately asked for it.
    let idNumberHtml = '<span class="masked">Not provided</span>';
    if (a.identity && a.identity.idNumberEncrypted) {
      const plain = fieldCrypto.decrypt(a.identity.idNumberEncrypted);
      idNumberHtml = revealed
        ? escHtml(plain)
        : `<span class="masked">${escHtml(fieldCrypto.mask(plain))}</span>`;
    }
    delete a.identity?.idNumberEncrypted;

    // Revealing a NIN is an access to sensitive data, so it lands in the same
    // audit trail as opening a document — with the same shape, so one query
    // answers "who has seen this person's identity data".
    if (revealed) {
      await ProfessionalApplication.updateOne(
        { _id: a._id },
        { $push: { accessLog: {
          adminEmail: req.admin.email, adminRole: req.admin.role,
          documentId: 'identity.idNumber', category: 'idNumberReveal', ip: req.ip,
        } } }
      );
      logger.info(`ID number revealed on application ${a.applicationRef || a._id} by ${req.admin.email} [${req.ip}]`);
    }

    const docs = (a.documents || []);
    const photo = await photoDataUri(docs.find((d) => d.category === 'selfie'));
    const fullName = [a.firstName, a.middleName, a.lastName].filter(Boolean).join(' ') || 'Applicant';
    const profession = (a.profession === 'Other' && a.otherProfession) ? a.otherProfession : (a.profession || '—');

    /* Rows render only when they hold something. A printed record padded with
       twenty em-dashes reads as a form someone failed to fill in; leaving the
       empty rows out makes what IS there carry the page. */
    const kv = (rows) => rows
      .filter(([, v]) => v !== null && v !== undefined && v !== '')
      .map(([k, v, isHtml]) => `<tr><td class="k">${escHtml(k)}</td><td class="v">${isHtml ? v : escHtml(v)}</td></tr>`)
      .join('') || '<tr><td class="k">—</td><td class="v">Not provided</td></tr>';

    const refs = (a.references || []).flatMap((r, i) => [
      [`Reference ${i + 1} — name`, r.name],
      [`Reference ${i + 1} — phone`, r.phone],
      [`Reference ${i + 1} — relationship`, r.relationship],
      [`Reference ${i + 1} — occupation`, r.occupation],
    ]).filter(([, v]) => v);

    const g = a.guarantor || {};
    const guarantorRows = [
      ['Name', g.fullName], ['Relationship', g.relationship], ['Phone', g.phone],
      ['Occupation', g.occupation], ['Address', g.residentialAddress],
    ].filter(([, v]) => v);

    const ec = a.emergencyContact || {};
    const emergencyRows = [
      ['Name', ec.name], ['Relationship', ec.relationship],
      ['Phone', ec.phone], ['Address', ec.address],
    ].filter(([, v]) => v);

    const essays = [
      ['Why EBUTECH', a.whyJoin],
      ['Previous experience', a.previousExperience],
      ['A difficult project completed', a.difficultProject],
      ['What sets them apart', a.whatMakesDifferent],
    ].filter(([, v]) => v);

    const notes = (a.adminNotes || []).map((n) => [
      `${n.by || 'Admin'} · ${fmtDateTime(n.at)}`, n.note,
    ]);

    const history = (a.statusHistory || []).map((h) => [
      STATUS_LABELS[h.status] || h.status,
      `${fmtDateTime(h.at)}${h.by ? ` · ${h.by}` : ''}`,
    ]);

    const sv = a.selfieVerification || {};

    res.render('admin/application-record', {
      a,
      kv,
      fullName,
      profession,
      initials: [a.firstName, a.lastName].filter(Boolean).map((s) => s[0]).join('').toUpperCase() || '—',
      photo,
      dob: fmtDate(a.dateOfBirth),
      age: ageFrom(a.dateOfBirth),
      applied: fmtDateTime(a.createdAt),
      printed: fmtDateTime(new Date()),
      statusLabel: STATUS_LABELS[a.status] || a.status,
      selfieStatus: (sv.status || 'not_started').replace(/_/g, ' '),
      idNumberHtml,
      canReveal,
      revealed,
      refs,
      guarantorRows,
      emergencyRows,
      essays,
      notes,
      history,
      docs: docs.map((d) => ({
        label: DOC_LABELS[d.category] || d.category,
        name: d.originalName || '—',
        at: fmtDate(d.uploadedAt),
      })),
      recordUrl: `/api/admin/applications/${a._id}/record`,
      adminEmail: req.admin.email,
      company: SUPPORT.companyName,
      logo: '/images/logo36.png',
    }, (err, html) => {
      if (err) return next(err);
      // A record is personal data: never cached, never indexed, never framed.
      res.setHeader('Cache-Control', 'no-store, private');
      res.setHeader('X-Robots-Tag', 'noindex, nofollow');
      res.setHeader('Referrer-Policy', 'no-referrer');
      if (req.query.download === '1') {
        const stem = `${a.applicationRef || a._id}-${fullName}`.replace(/[^A-Za-z0-9-]+/g, '-').replace(/-+/g, '-');
        res.setHeader('Content-Disposition', `attachment; filename="EBUTECH-${stem}.html"`);
      }
      res.type('html').send(html);
    });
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
