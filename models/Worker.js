// models/Worker.js
// Schema for EBUTECH's verified worker/technician roster.
// Workers are assigned to service requests (ContactInquiry) via the
// admin dashboard's Worker Assignment workflow — see controllers/contactController.js
// (assignWorker) and utils/email.js (assignment email templates).

const mongoose = require('mongoose');

// Kept in sync with the "Available Professionals" list shown on the public
// Workforce page (views/pages/workforce.ejs) so the profession a worker is
// tagged with always matches something a client can actually request.
const PROFESSIONS = [
  'Electrical Engineers', 'Solar Engineers', 'Mechanical Engineers', 'Civil Engineers',
  'Industrial Technicians', 'Electricians', 'Plumbers', 'AC Technicians',
  'CCTV Installers', 'Generator Engineers', 'Painters', 'Carpenters',
  'Furniture Installers', 'POP Installers', 'Tile Installers', 'Welders',
  'Fabricators', 'Facility Managers', 'Cleaners', 'Security Personnel',
  'Drivers', 'Heavy Equipment Operators', 'Industrial Safety Officers',
  'Maintenance Technicians', 'Construction Workers', 'General Labour',
];

const workerSchema = new mongoose.Schema(
  {
    fullName: {
      type: String,
      required: [true, 'Full name is required'],
      trim: true,
      minlength: [2, 'Full name must be at least 2 characters'],
      maxlength: [100, 'Full name cannot exceed 100 characters'],
    },
    phone: {
      type: String,
      required: [true, 'Phone number is required'],
      trim: true,
      match: [/^[\+]?[\d\s\-\(\)]{7,20}$/, 'Please provide a valid phone number'],
    },
    email: {
      type: String,
      required: [true, 'Email address is required'],
      trim: true,
      lowercase: true,
      match: [/^[^\s@]+@[^\s@]+\.[^\s@]+$/, 'Please provide a valid email address'],
    },
    state: {
      type: String,
      required: [true, 'State is required'],
      trim: true,
      maxlength: [100, 'State name cannot exceed 100 characters'],
    },
    profession: {
      type: String,
      required: [true, 'Profession / sector is required'],
      trim: true,
      enum: { values: PROFESSIONS, message: 'Please select a valid profession/sector' },
    },

    // Bolt-style unique verification code — clients verify this against the
    // technician who arrives on-site. Format: EBT-XXXXXX (uppercase alphanumeric,
    // ambiguous characters like O/0/I/1 excluded). Generated server-side, never
    // user-editable after creation.
    verificationCode: {
      type: String,
      required: true,
      unique: true,
      uppercase: true,
      trim: true,
    },

    isActive: {
      type: Boolean,
      default: true, // inactive workers are hidden from the assignment picker but kept for records
    },

    notes: {
      type: String,
      trim: true,
      maxlength: [500, 'Notes cannot exceed 500 characters'],
    },
  },
  { timestamps: true }
);

workerSchema.index({ profession: 1, isActive: 1 });
workerSchema.index({ state: 1 });

workerSchema.statics.PROFESSIONS = PROFESSIONS;

const Worker = mongoose.model('Worker', workerSchema);
module.exports = Worker;
