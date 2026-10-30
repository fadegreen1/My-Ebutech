// models/ProfessionalApplication.js
// "Become an EBUTECH Professional" — worker recruitment application.
//
// Security notes:
//  • Uploaded documents (CV, certificates, government ID, proof of address,
//    selfie, guarantor ID) are stored OUTSIDE the public web root and are
//    NEVER served statically. They are streamed only through an authenticated,
//    role-checked, access-logged admin route (see professionalApplicationController).
//  • The government ID number is encrypted at rest (AES-256-GCM, utils/fieldCrypto).
//  • Every access to a sensitive document is appended to `accessLog`.

'use strict';

const mongoose = require('mongoose');

// Profession list = the client-supplied list + roles drawn from the Master
// Service Catalogue, kept in sync with the public dropdown and the admin filter.
const PROFESSIONS = [
  'Electrical Engineer', 'Solar Engineer', 'CCTV Technician', 'Network Engineer',
  'Mechanical Engineer', 'Civil Engineer', 'Plumber', 'HVAC Technician',
  'Air Conditioning Technician', 'Carpenter', 'Welder', 'Fabricator',
  'Generator Technician', 'Painter', 'POP Installer', 'Tiler', 'Mason',
  'Borehole Technician', 'Furniture Installer', 'Facility Manager',
  'Industrial Technician', 'Instrumentation Technician', 'Automation Technician',
  'Heavy Equipment Operator', 'Marine Technician', 'Safety Officer (HSE)',
  'Cleaner', 'Security Personnel', 'Driver', 'General Technician', 'Other',
];

const YES_NO = ['Yes', 'No'];

const fileSchema = new mongoose.Schema(
  {
    originalName: String,
    storedName: String,           // random on-disk name, or Cloudinary public_id
    mimeType: String,
    size: Number,
    category: String,             // cv | certificate | governmentId | proofOfAddress | selfie | guarantorId | engineeringLicense
    // Where the file lives: 'local' (secure-uploads dir) or 'cloudinary'.
    provider: { type: String, default: 'local' },
    // Cloudinary private-asset identifiers (present only for provider 'cloudinary').
    publicId: String,
    resourceType: String,         // 'image' | 'raw' — needed to sign the delivery URL
    uploadedAt: { type: Date, default: Date.now },
  },
  { _id: true }
);

const referenceSchema = new mongoose.Schema(
  { name: String, phone: String, relationship: String, occupation: String },
  { _id: false }
);

const APPLICATION_STATUSES = ['pending', 'screening', 'interview', 'approved', 'rejected', 'hired'];

const applicationSchema = new mongoose.Schema(
  {
    // ── Reference ─────────────────────────────────────────────────────────
    // The application's public handle: quoted back to the applicant on the
    // confirmation screen and in their email, printed on the record, and what
    // an admin searches by. Format "EBA-XXXXXXX" (utils/applicationRef.js).
    //
    // Deliberately NOT the worker number. `Worker.workerNumber` ("EBW-…") is a
    // SECRET — it is half of the worker's portal login, paired with a PIN — so
    // it must never be printed on a document, emailed, or quoted over the
    // phone. This one is safe to say out loud, which is the whole point of it.
    //
    // `sparse` because applications that predate this field have none, and a
    // plain unique index would treat all of those as duplicate nulls.
    applicationRef: { type: String, unique: true, sparse: true, uppercase: true, trim: true, index: true },

    // ── Personal ──────────────────────────────────────────────────────────
    firstName:  { type: String, required: [true, 'First name is required'], trim: true, maxlength: 80 },
    lastName:   { type: String, required: [true, 'Last name is required'], trim: true, maxlength: 80 },
    middleName: { type: String, trim: true, maxlength: 80 },
    dateOfBirth:{ type: Date, required: [true, 'Date of birth is required'] },
    gender:     { type: String, enum: ['Male', 'Female', 'Other', 'Prefer not to say'], required: true },
    nationality:{ type: String, trim: true, default: 'Nigerian' },
    // Where they are FROM. Distinct from stateOfResidence (where they can
    // work) — in Nigeria the two are routinely different and both appear on a
    // personnel record, so the printed record carries each of them.
    stateOfOrigin: { type: String, trim: true, maxlength: 100 },
    stateOfResidence: { type: String, required: [true, 'State of residence is required'], trim: true, maxlength: 100 },
    lga:        { type: String, trim: true, maxlength: 100 },
    residentialAddress: { type: String, required: [true, 'Residential address is required'], trim: true, maxlength: 300 },
    postalAddress: { type: String, trim: true, maxlength: 300 },
    phone:      { type: String, required: [true, 'Phone number is required'], trim: true, maxlength: 30 },
    altPhone:   { type: String, trim: true, maxlength: 30 },
    email: {
      type: String, required: [true, 'Email is required'], trim: true, lowercase: true,
      match: [/^[^\s@]+@[^\s@]+\.[^\s@]+$/, 'Please provide a valid email address'],
    },

    // ── Professional ──────────────────────────────────────────────────────
    /* THE MIRROR, NOT THE SOURCE.
       `majorProfession` below is what this field means now. `profession` is
       kept populated as a copy of it because a great many things still read it
       — the admin list filter, the search, the application record, the
       confirmation email, `workerRecordController`'s email join — and renaming
       a field in place is how you find the fourth caller in production. Write
       either one; the pre-validate hook keeps them in step. */
    profession:      { type: String, required: [true, 'Profession is required'], trim: true },
    otherProfession: { type: String, trim: true, maxlength: 100 },

    /* ── ONE MAJOR PROFESSION, SEVERAL SUB-PROFESSIONS ────────────────────
     *
     * EBUTECH is short-staffed and one person routinely covers more than one
     * trade. A CCTV technician who is also a plumber and an electrician is ONE
     * record with one major and two subs — not three applications, and not one
     * application with a guess in it.
     *
     * The distinction is load-bearing rather than descriptive: the matcher
     * searches MAJOR first and only falls back to SUB when the major pass
     * returns nobody (utils/candidateMatcher.js). So "what they are" and "what
     * they can also do" have to be two fields, because ranking somebody's
     * second trade alongside somebody's first is how a client booking an
     * electrical fault gets sent a carpenter who once did some wiring.
     */
    majorProfession: {
      type: String,
      required: [true, 'Profession is required'],
      trim: true,
      maxlength: 100,
    },
    subProfessions: {
      type: [{ type: String, trim: true, maxlength: 80 }],
      default: [],
    },
    yearsOfExperience: { type: Number, min: 0, max: 70 },
    employmentStatus: { type: String, enum: ['Self-employed', 'Freelancer', 'Company Employee', 'Unemployed'] },
    /* Where the work IS the proof. A developer or a designer assessed on a CV
       alone is one nobody can assess, and the form had nowhere to put a
       repository — so the most useful thing about a software applicant was the
       one thing they could not send. Only asked where the profession says so
       (Profession.requirements.portfolio). Stored as typed and never rendered
       as a live link in the admin without the usual escaping. */
    portfolioUrl:    { type: String, trim: true, maxlength: 300 },

    // ── Screening ─────────────────────────────────────────────────────────
    whyJoin:            { type: String, trim: true, maxlength: 2000 },
    previousExperience: { type: String, trim: true, maxlength: 2000 },
    difficultProject:   { type: String, trim: true, maxlength: 2000 },
    whatMakesDifferent: { type: String, trim: true, maxlength: 2000 },
    workedWithCustomers:{ type: String, enum: YES_NO },
    willingToTravel:    { type: String, enum: YES_NO },
    ownsTools:          { type: String, enum: YES_NO },
    toolsDescription:   { type: String, trim: true, maxlength: 1000 },

    // ── Availability ──────────────────────────────────────────────────────
    availability:       { type: String, enum: ['Full Time', 'Part Time', 'Contract'] },
    canWorkWeekends:    { type: String, enum: YES_NO },
    expectedMonthlyIncome: { type: String, trim: true, maxlength: 60 },

    /* ── Where and how they can actually work ─────────────────────────────
       EBUTECH dispatches by location. Until these existed the form told us
       where an applicant LIVED and never where they would WORK, which is the
       thing an assignment actually turns on — and left two facts to be
       discovered in an interview that a single question settles.

       `hasSmartphone` in particular: the whole job lifecycle — accepting a
       job, "on my way", the arrival code, marking it done — happens in the
       app. An applicant without a smartphone cannot work here, and finding
       that out after screening wastes their time and ours. */
    serviceAreas: { type: String, trim: true, maxlength: 300 },
    transport: { type: String, enum: ['Own car', 'Motorcycle', 'Public transport', 'On foot', ''] },
    hasSmartphone: { type: String, enum: YES_NO },

    // ── Emergency contact ─────────────────────────────────────────────────
    emergencyContact: {
      name: { type: String, trim: true, maxlength: 120 },
      relationship: { type: String, trim: true, maxlength: 80 },
      phone: { type: String, trim: true, maxlength: 30 },
      address: { type: String, trim: true, maxlength: 300 },
    },

    // ── Identity verification ─────────────────────────────────────────────
    identity: {
      idType: { type: String, enum: ['NIN Slip', 'National ID Card', "Driver's License", 'International Passport', "Voter's Card", ''] },
      // Encrypted at rest via utils/fieldCrypto — never store a raw ID number.
      idNumberEncrypted: { type: String, select: false },
    },
    selfieVerification: {
      status: { type: String, enum: ['not_started', 'captured', 'pending_review', 'verified', 'failed'], default: 'not_started' },
      provider: { type: String, default: 'manual' },   // manual | smileid | prembly | verifyme | youverify
      reference: { type: String },                     // provider job/reference id
      matchScore: { type: Number },                    // 0–100 when a provider returns one
      checkedAt: { type: Date },
    },

    // ── Background ────────────────────────────────────────────────────────
    background: {
      convictedFraudTheft:      { type: String, enum: YES_NO },
      workedForEngineeringCompany: { type: String, enum: YES_NO },
      canContactPreviousEmployer:  { type: String, enum: YES_NO },
    },

    // ── References ────────────────────────────────────────────────────────
    references: { type: [referenceSchema], default: [] },

    // ── Guarantor (Nigerian field-work best practice) ─────────────────────
    guarantor: {
      fullName: { type: String, trim: true, maxlength: 120 },
      relationship: { type: String, trim: true, maxlength: 80 },
      phone: { type: String, trim: true, maxlength: 30 },
      residentialAddress: { type: String, trim: true, maxlength: 300 },
      occupation: { type: String, trim: true, maxlength: 100 },
    },

    // ── Uploaded documents (stored outside the public web root) ───────────
    documents: { type: [fileSchema], default: [] },

    // ── Consents (NDPA) ───────────────────────────────────────────────────
    certifyTrue:  { type: Boolean, required: true },
    consentNDPA:  { type: Boolean, required: true },

    // ── Workflow ──────────────────────────────────────────────────────────
    // How many applications this email had already submitted when this one
    // arrived. There is no unique index on email (a re-application must never
    // 500), so the same person does submit more than once; this lets the admin
    // list read a repeat as one person following up rather than as several
    // candidates. Admin-facing only — never returned to an applicant.
    priorApplications: { type: Number, default: 0 },
    status: { type: String, enum: APPLICATION_STATUSES, default: 'pending' },
    statusHistory: [
      { status: String, at: { type: Date, default: Date.now }, by: String },
    ],
    adminNotes: [
      { note: String, by: String, at: { type: Date, default: Date.now } },
    ],

    // ── Sensitive-document access audit trail ─────────────────────────────
    accessLog: {
      type: [
        {
          adminEmail: String,
          adminRole: String,
          documentId: String,
          category: String,
          ip: String,
          at: { type: Date, default: Date.now },
        },
      ],
      default: [],
      select: false, // keep the audit trail out of normal list/detail payloads
    },

    ipAddress: { type: String, select: false },
    isDeleted: { type: Boolean, default: false, select: false },
  },
  { timestamps: true }
);

applicationSchema.index({ status: 1, createdAt: -1 });
applicationSchema.index({ profession: 1 });
applicationSchema.index({ majorProfession: 1 });
applicationSchema.index({ email: 1 });

/**
 * Keep `majorProfession` and `profession` saying the same thing.
 *
 * A hook rather than two controller lines, because there are several write
 * paths — the public form, the admin status screens, the record — and a rule
 * that lives in one of them is a rule the others break. `majorProfession` wins
 * when both arrive and disagree: it is the field that means something now.
 *
 * This also makes `majorProfession: required` safe on a collection full of
 * records written before it existed. Anything saved through the model gets it
 * filled here; anything not being saved is handled once by
 * utils/ensureApplicationProfessions.js at boot.
 */
applicationSchema.pre('validate', function (next) {
  const major = String(this.majorProfession || '').trim();
  const legacy = String(this.profession || '').trim();
  if (major) this.profession = major;
  else if (legacy) this.majorProfession = legacy;

  // The major is what they ARE; it has no business also sitting in the list of
  // what they can also do. Compared case-insensitively so "Plumber" and
  // "plumber" cannot both be recorded.
  const norm = (v) => String(v || '').trim().toLowerCase();
  const seen = new Set([norm(this.majorProfession)]);
  const subs = [];
  (Array.isArray(this.subProfessions) ? this.subProfessions : []).forEach((v) => {
    const t = String(v || '').trim().slice(0, 80);
    if (!t || seen.has(norm(t))) return;
    seen.add(norm(t));
    subs.push(t);
  });
  this.subProfessions = subs.slice(0, 12);
  next();
});

applicationSchema.pre(/^find/, function (next) {
  if (!this.getFilter().hasOwnProperty('isDeleted')) this.where({ isDeleted: false });
  next();
});

// Virtual full name
applicationSchema.virtual('fullName').get(function () {
  return [this.firstName, this.middleName, this.lastName].filter(Boolean).join(' ');
});

applicationSchema.statics.PROFESSIONS = PROFESSIONS;
applicationSchema.statics.STATUSES = APPLICATION_STATUSES;

const ProfessionalApplication = mongoose.model('ProfessionalApplication', applicationSchema);
module.exports = ProfessionalApplication;
module.exports.PROFESSIONS = PROFESSIONS;
module.exports.APPLICATION_STATUSES = APPLICATION_STATUSES;
