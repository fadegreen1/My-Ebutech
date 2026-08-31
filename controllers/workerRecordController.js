// controllers/workerRecordController.js
// Everything EBUTECH holds about one worker, on one page.
//
// The use this was built for is not a happy one: a worker is accused of
// something, or a payout went somewhere it should not have, and somebody needs
// the whole picture in a form they can print, sign and hand to a lawyer, a
// bank or the police. Before this, answering "tell me everything about this
// person" meant an admin opening four screens and a database shell, and the
// answer was different every time.
//
// So the layout follows an investigation rather than a database:
//
//   conduct flags first, when there are any — burying them under eight
//     sections of contact details would defeat the point of the document
//   who they are, and how to reach them
//   their standing: rating, jobs, flags
//   where their money goes, and EVERY TIME THAT CHANGED — the table that
//     answers "did the account change before or after the missing payout"
//   what they have been paid (USD only; the NGN internals and the payout
//     signals are confidential and this document leaves the building)
//   every job, with the client's own words where they left them
//   the application they came in on
//
// Two rules carried over from the application record. The bank account is
// MASKED by default for everyone including a main admin — a printed sheet
// gets left on desks and photographed — and revealing it is one deliberate
// act, restricted, and written to the audit log. And the page is
// self-contained: inline CSS, the photograph embedded, so a saved copy still
// renders on a machine that has never seen this site.

'use strict';

const mongoose = require('mongoose');
const Worker = require('../models/Worker');
const Payout = require('../models/Payout');
const ContactInquiry = require('../models/ContactInquiry');
const ProfessionalApplication = require('../models/ProfessionalApplication');
const AppError = require('../utils/AppError');
const logger = require('../utils/logger');
const fieldCrypto = require('../utils/fieldCrypto');
const { SUPPORT } = require('../utils/siteConfig');

const isValidId = (id) => mongoose.Types.ObjectId.isValid(id);

// The most recent slice. A worker three years in has hundreds of jobs, and a
// record that runs to forty pages is one nobody reads.
const JOB_LIMIT = 40;

const escHtml = (s) => String(s == null ? '' : s)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/'/g, '&#39;');

const fmtDay = (d) => (d ? new Date(d).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }) : '');
const fmt = (d) => (d ? new Date(d).toLocaleString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '');

const PAYOUT_STATUS = {
  not_started: 'No account set up',
  pending_review: 'Awaiting review — the name did not match',
  verified: 'Verified',
  on_hold: 'On hold',
  rejected: 'Rejected — no payout may go here',
};

const STAGE_WORDS = {
  requested: 'Requested', assigned: 'Assigned', en_route: 'On the way',
  arrived: 'Arrived', in_progress: 'In progress', completed: 'Completed',
  awaiting_payment: 'Awaiting payment', paid: 'Paid', closed: 'Closed',
  cancelled: 'Cancelled',
};

/**
 * GET /api/admin/workers/:id/record   (admin)
 *   ?download=1   save as a self-contained file
 *   ?reveal=1     show the bank account number (main admin only, audited)
 */
exports.getWorkerRecord = async (req, res, next) => {
  try {
    if (!isValidId(req.params.id)) return next(new AppError('Invalid worker id.', 400));

    const worker = await Worker.findById(req.params.id)
      .select('+payout.accountNumberEncrypted +payout.history +pinHash');
    if (!worker) return next(new AppError('Worker not found.', 404));

    const canReveal = req.admin.role === 'admin';
    const revealed = canReveal && req.query.reveal === '1';

    /* Everything else in parallel: four collections, and a record that takes
       four sequential round trips to build is one an admin gives up waiting
       for on a cold instance. Each is allowed to fail on its own — a missing
       payout history must not cost the whole document. */
    const [jobDocs, payoutDocs, application] = await Promise.all([
      ContactInquiry.find({ 'assignedWorker.id': worker._id })
        .sort('-createdAt').limit(JOB_LIMIT)
        .select('trackingCode createdAt stage state specificService serviceCategory review')
        .catch(() => []),
      Payout.find({ 'worker.id': worker._id }).sort('-createdAt').limit(30).catch(() => []),
      // Linked by email: it is what an application and a worker share.
      worker.email
        ? ProfessionalApplication.findOne({ email: String(worker.email).toLowerCase() })
          .sort('-createdAt')
          .select('applicationRef createdAt status guarantor emergencyContact')
          .catch(() => null)
        : null,
    ]);

    const payout = (worker.payout && worker.payout.toObject ? worker.payout.toObject() : worker.payout) || {};

    /* The bank account. Masked unless a main admin deliberately asked. */
    let accountHtml = '<span class="masked">No account on file</span>';
    if (payout.accountNumberEncrypted) {
      const plain = fieldCrypto.decrypt(payout.accountNumberEncrypted);
      accountHtml = revealed
        ? escHtml(plain)
        : `<span class="masked">${escHtml(fieldCrypto.mask(plain))}</span>`;
    } else if (payout.accountLast4) {
      accountHtml = `<span class="masked">••••••${escHtml(payout.accountLast4)}</span>`;
    }
    delete payout.accountNumberEncrypted;
    delete payout.recipientCode;

    /* Revealing a bank account is an access to sensitive data, so it lands in
       the same history the worker's own changes do — one table then answers
       both "who changed this" and "who has looked at it". */
    if (revealed && payout.accountLast4) {
      try {
        await Worker.updateOne({ _id: worker._id }, {
          $push: {
            'payout.history': {
              at: new Date(), action: 'viewed', by: req.admin.email,
              bankName: payout.bankName, accountLast4: payout.accountLast4,
              ip: req.ip, note: 'Account number revealed on the worker record',
            },
          },
        });
      } catch (e) {
        logger.error(`Could not log a payout reveal for ${worker.workerNumber}: ${e.message}`);
      }
      logger.info(`Bank account revealed on worker ${worker.workerNumber} by ${req.admin.email} [${req.ip}]`);
    }

    const kv = (rows) => rows
      .filter(([, v]) => v !== null && v !== undefined && v !== '')
      .map(([k, v, isHtml]) => `<tr><td class="k">${escHtml(k)}</td><td class="v">${isHtml ? v : escHtml(v)}</td></tr>`)
      .join('') || '<tr><td class="k">—</td><td class="v">Nothing recorded</td></tr>';

    const flags = worker.flags || {};
    const flagLines = [];
    if (flags.paymentDiversion) {
      flagLines.push(`${flags.paymentDiversion} client${flags.paymentDiversion === 1 ? '' : 's'} reported being asked to pay this worker directly, rather than through EBUTECH.`);
    }
    if (flags.impolite) {
      flagLines.push(`${flags.impolite} client${flags.impolite === 1 ? '' : 's'} reported the worker's conduct.`);
    }

    const jobs = (jobDocs || []).map((j) => {
      const r = j.review || {};
      return {
        trackingCode: j.trackingCode,
        createdAt: j.createdAt,
        state: j.state,
        service: (j.specificService && j.specificService.name)
          || (j.serviceCategory && j.serviceCategory.name) || 'Service',
        stage: STAGE_WORDS[j.stage] || j.stage || '—',
        stars: r.stars || null,
        paymentDiversion: !!r.paymentDiversion,
        impolite: !!r.impolite,
        comment: r.comment || null,
      };
    });

    const rating = worker.rating && worker.rating.count
      ? `${worker.rating.avg.toFixed(1)} from ${worker.rating.count} review${worker.rating.count === 1 ? '' : 's'}`
      : 'No reviews yet';

    const fullName = worker.fullName || 'Worker';

    res.render('admin/worker-record', {
      w: {
        workerNumber: worker.workerNumber,
        fullName,
        profession: worker.profession,
        professions: worker.professions || [],
        state: worker.state,
        phone: worker.phone,
        email: worker.email,
        emailVerifiedAt: worker.emailVerifiedAt,
        verificationCode: worker.verificationCode,
        isActive: worker.isActive,
        isAvailable: worker.isAvailable,
        jobsCompleted: worker.jobsCompleted,
        // Whether they CAN sign in — never the hash itself.
        hasPin: !!worker.pinHash,
        flags,
      },
      kv,
      fmt,
      fmtDay,
      flagCount: (wk, key) => ((wk.flags && wk.flags[key]) ? wk.flags[key] : 0),
      fullName,
      initials: fullName.split(/\s+/).slice(0, 2).map((s) => s[0]).join('').toUpperCase() || '—',
      // The worker's own profile photo is already a public URL (clients see it
      // before opening the door), so it needs no signing or embedding.
      photo: worker.photoUrl || null,
      joined: fmtDay(worker.createdAt),
      printed: fmt(new Date()),
      rating,
      flagLines,
      payout,
      payoutStatus: PAYOUT_STATUS[payout.status] || PAYOUT_STATUS.not_started,
      payoutHistory: (payout.history || []).slice().reverse(),
      accountHtml,
      payouts: payoutDocs || [],
      jobs,
      jobLimit: JOB_LIMIT,
      application,
      applicationUrl: application ? `/api/admin/applications/${application._id}/record` : null,
      canReveal,
      revealed,
      recordUrl: `/api/admin/workers/${worker._id}/record`,
      adminEmail: req.admin.email,
      company: SUPPORT.companyName,
      logo: '/images/logo36.png',
    }, (err, html) => {
      if (err) return next(err);
      res.setHeader('Cache-Control', 'no-store, private');
      res.setHeader('X-Robots-Tag', 'noindex, nofollow');
      res.setHeader('Referrer-Policy', 'no-referrer');
      if (req.query.download === '1') {
        const stem = `${worker.workerNumber || worker._id}-${fullName}`
          .replace(/[^A-Za-z0-9-]+/g, '-').replace(/-+/g, '-');
        res.setHeader('Content-Disposition', `attachment; filename="EBUTECH-${stem}.html"`);
      }
      res.type('html').send(html);
    });
  } catch (err) {
    next(err);
  }
};
