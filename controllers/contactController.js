// controllers/contactController.js
// Handles Service Request Form submissions from the EBUTECH website

const crypto = require('crypto');
const ContactInquiry = require('../models/ContactInquiry');
const Worker = require('../models/Worker');
const AppError = require('../utils/AppError');
const logger = require('../utils/logger');
const baseUrl = require('../utils/baseUrl');
const { emailEnabled } = require('../utils/email');
const {
  sendContactFormEmail,
  sendClientAutoReply,
  sendClientAssignmentEmail,
  sendWorkerAssignmentEmail,
} = require('../utils/email');
const { resolveSelection } = require('./serviceCatalogController');

// Human-friendly tracking code, e.g. "EBU-K7M2QP". Ambiguous characters
// (0/O, 1/I/L) are omitted so it's easy to read out and type.
const TRACK_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
function makeTrackingCode() {
  let s = '';
  for (let i = 0; i < 6; i++) s += TRACK_ALPHABET[crypto.randomInt(TRACK_ALPHABET.length)];
  return `EBU-${s}`;
}

/**
 * POST /api/contact
 * Public – process Service Request Form submission. Default status: pending (per spec)
 * Cross-checks the chosen Category/Group/Specific Service against the live
 * catalogue so disabled/renamed/deleted items can never be submitted, then
 * snapshots the names onto the request for accurate job assignment & tracking.
 */
exports.submitContactForm = async (req, res, next) => {
  try {
    const {
      name, email, phone,
      serviceCategoryId, serviceGroupId, specificServiceId,
      state, address, propertyType, preferredDate,
      message, consent, segment,
    } = req.body;

    if (!propertyType || !String(propertyType).trim()) {
      return next(new AppError('Please select a property type.', 400));
    }
    const allowedSegments = ['residential', 'commercial', 'institutions', 'general'];
    const bookingSegment = allowedSegments.includes(segment) ? segment : 'general';

    let selection;
    try {
      selection = await resolveSelection({
        categoryId: serviceCategoryId,
        groupId: serviceGroupId,
        serviceId: specificServiceId,
      });
    } catch (selectionErr) {
      return next(selectionErr);
    }

    const attachments = (req.files || []).map((f) => ({
      filename: f.originalname,
      // Cloudinary gives a permanent secure_url; local storage serves from /uploads.
      url: f.provider === 'cloudinary' ? f.url : `/uploads/service-requests/${f.filename}`,
      mimeType: f.mimetype,
      size: f.size,
      provider: f.provider || 'local',
      publicId: f.publicId, // undefined for local files
    }));

    const baseDoc = {
      name,
      email,
      phone,
      serviceCategory: selection.serviceCategory,
      serviceGroup: selection.serviceGroup,
      specificService: selection.specificService,
      state,
      address,
      segment: bookingSegment,
      propertyType: String(propertyType).trim(),
      preferredDate: preferredDate || undefined,
      message,
      attachments,
      consent: consent === true || consent === 'true' || consent === 'on',
      status: 'pending', // Always starts as Pending per workflow spec
      ipAddress: req.ip,
    };

    // Create with a unique tracking code, retrying on the (very rare) collision.
    let inquiry;
    for (let attempt = 0; attempt < 5; attempt++) {
      try {
        inquiry = await ContactInquiry.create({ ...baseDoc, trackingCode: makeTrackingCode() });
        break;
      } catch (e) {
        if (e && e.code === 11000 && e.keyPattern && e.keyPattern.trackingCode && attempt < 4) continue;
        throw e;
      }
    }

    const serviceLabel = `${selection.serviceCategory.name} › ${selection.serviceGroup.name} › ${selection.specificService.name}`;
    const portalUrl = `${baseUrl(req)}/admin-dashboard.html`;
    const trackUrl = `${baseUrl(req)}/track?code=${inquiry.trackingCode}`;

    // Fire-and-forget emails
    if (emailEnabled()) {
      Promise.all([
        sendContactFormEmail({
          name, email, phone, serviceLabel, message, state, address, propertyType, preferredDate,
          segment: bookingSegment,
          serviceCategoryName: selection.serviceCategory.name,
          specificServiceName: selection.specificService.name,
          submittedAt: inquiry.createdAt,
          trackingCode: inquiry.trackingCode,
          portalUrl,
        })
          .then(() => ContactInquiry.findByIdAndUpdate(inquiry._id, { emailNotificationSent: true }))
          .catch((err) => logger.error(`Admin email failed: ${err.message}`)),
        sendClientAutoReply({
          name, email, serviceLabel,
          serviceCategoryName: selection.serviceCategory.name,
          specificServiceName: selection.specificService.name,
          trackingCode: inquiry.trackingCode,
          trackUrl,
        })
          .then(() => ContactInquiry.findByIdAndUpdate(inquiry._id, { autoReplySent: true }))
          .catch((err) => logger.error(`Auto-reply failed: ${err.message}`)),
      ]);
    }

    logger.info(`New service request #${inquiry._id} (${inquiry.trackingCode}) from ${name} (${email}) – ${serviceLabel} [status: pending]`);

    res.status(201).json({
      status: 'success',
      message: "Thank you! We'll be in touch shortly.",
      data: {
        id: inquiry._id,
        name: inquiry.name,
        trackingCode: inquiry.trackingCode,
        trackUrl: `/track?code=${inquiry.trackingCode}`,
        serviceCategory: inquiry.serviceCategory,
        serviceGroup: inquiry.serviceGroup,
        specificService: inquiry.specificService,
        status: inquiry.status,
        createdAt: inquiry.createdAt,
      },
    });
  } catch (err) {
    next(err);
  }
};

/**
 * GET /api/contact/track/:code
 * Public — look up a booking by its tracking code and return a SAFE subset
 * (status, service, dates, and the assigned worker's contact once matched).
 * The code is random and unguessable, so possession authorises the lookup;
 * no personal data of the client is echoed back.
 */
exports.trackInquiry = async (req, res, next) => {
  try {
    const code = String(req.params.code || '').trim().toUpperCase();
    if (!/^EBU-[A-Z0-9]{6}$/.test(code)) {
      return next(new AppError('Please enter a valid booking code, e.g. EBU-K7M2QP.', 400));
    }

    const inquiry = await ContactInquiry.findOne({ trackingCode: code });
    if (!inquiry) {
      return next(new AppError('No booking found with that code. Please check it and try again.', 404));
    }

    let worker = null;
    if (inquiry.assignedWorker && inquiry.assignedWorker.id) {
      worker = {
        name: inquiry.assignedWorker.name,
        profession: inquiry.assignedWorker.profession,
        phone: inquiry.assignedWorker.phone,
        // The client's half of the on-site anti-impostor check: the code the
        // real worker will state/show on arrival must match this.
        verificationCode: inquiry.assignedWorker.verificationCode || null,
        // Live reputation, looked up from the worker (not frozen at assignment).
        rating: null,
      };
      // Pull the current rating so the tracker can show ★4.9 etc. Best-effort:
      // a missing/never-rated worker just shows no rating rather than failing.
      try {
        const w = await Worker.findById(inquiry.assignedWorker.id).select('rating').lean();
        if (w && w.rating && w.rating.count > 0) {
          worker.rating = { avg: w.rating.avg, count: w.rating.count };
        }
      } catch (_) { /* non-fatal: tracker still renders without a rating */ }
    }

    res.status(200).json({
      status: 'success',
      data: {
        code: inquiry.trackingCode,
        status: inquiry.status,
        stage: inquiry.stage || 'requested',
        serviceCategory: inquiry.serviceCategory && inquiry.serviceCategory.name,
        service: inquiry.specificService && inquiry.specificService.name,
        state: inquiry.state,
        createdAt: inquiry.createdAt,
        updatedAt: inquiry.updatedAt,
        appointmentDate: inquiry.appointmentDate || null,
        assignedWorker: worker,
        // Payment (safe subset) so the tracker can show the pay screen.
        payment: inquiry.payment && inquiry.payment.status && inquiry.payment.status !== 'none' ? {
          status: inquiry.payment.status,
          amount: inquiry.payment.amount,
          checkoutUrl: inquiry.payment.checkoutUrl || null,
          virtualAccount: inquiry.payment.virtualAccount || null,
        } : null,
        // Rating: whether this job can be / has been rated (client-facing form).
        // Only offer the rating once the job is paid (or closed), so the pay
        // step comes first.
        rateable: ['paid', 'closed'].includes(inquiry.stage) ||
          (['completed', 'awaiting_payment'].includes(inquiry.stage) && (!inquiry.payment || inquiry.payment.status === 'none')),
        rated: !!(inquiry.review && inquiry.review.ratedAt),
        reviewStars: inquiry.review && inquiry.review.ratedAt ? inquiry.review.stars : null,
      },
    });
  } catch (err) {
    next(err);
  }
};

/**
 * POST /api/contact/track/:code/rate
 * Public — the client rates the worker after the job. One review per job.
 * Red flags update the worker's fraud/quality signals; the star rating updates
 * their running average (which drives smart ranking at assignment time).
 */
exports.submitRating = async (req, res, next) => {
  try {
    const code = String(req.params.code || '').trim().toUpperCase();
    if (!/^EBU-[A-Z0-9]{6}$/.test(code)) {
      return next(new AppError('Invalid booking code.', 400));
    }

    const inquiry = await ContactInquiry.findOne({ trackingCode: code });
    if (!inquiry) return next(new AppError('No booking found with that code.', 404));

    // Rating is available once paid/closed, or once completed when no payment
    // gateway is in play (so the pay step always comes first when it applies).
    const paymentPending = inquiry.payment && ['pending'].includes(inquiry.payment.status);
    const rateable = ['paid', 'closed'].includes(inquiry.stage) ||
      (['completed', 'awaiting_payment'].includes(inquiry.stage) && !paymentPending);
    if (!rateable) return next(new AppError('Please complete payment before rating the job.', 409));
    if (inquiry.review && inquiry.review.ratedAt) {
      return next(new AppError('You have already rated this job. Thank you!', 409));
    }

    const b = req.body || {};
    const stars = Number(b.stars);
    if (!Number.isInteger(stars) || stars < 1 || stars > 5) {
      return next(new AppError('Please give a star rating from 1 to 5.', 400));
    }
    const asBool = (v) => v === true || v === 'true' || v === 'on' || v === 1 || v === '1';
    const review = {
      stars,
      completedJob: b.completedJob !== undefined ? asBool(b.completedJob) : undefined,
      satisfied: b.satisfied !== undefined ? asBool(b.satisfied) : undefined,
      paymentDiversion: asBool(b.paymentDiversion),
      impolite: asBool(b.impolite),
      comment: b.comment ? String(b.comment).trim().slice(0, 1000) : undefined,
      ratedAt: new Date(),
    };

    inquiry.review = review;
    // Rating closes out the job lifecycle.
    if (inquiry.stage !== 'cancelled') {
      inquiry.stage = 'closed';
      inquiry.stageTimes = inquiry.stageTimes || {};
      inquiry.stageTimes.closedAt = new Date();
    }
    await inquiry.save();

    // Update the worker's running average + flags (feeds smart ranking).
    const workerId = inquiry.assignedWorker && inquiry.assignedWorker.id;
    if (workerId) {
      const worker = await Worker.findById(workerId);
      if (worker) {
        const prevCount = (worker.rating && worker.rating.count) || 0;
        const prevAvg = (worker.rating && worker.rating.avg) || 0;
        const newCount = prevCount + 1;
        const newAvg = (prevAvg * prevCount + stars) / newCount;
        worker.rating = { avg: Math.round(newAvg * 100) / 100, count: newCount };
        worker.flags = worker.flags || { paymentDiversion: 0, impolite: 0 };
        if (review.paymentDiversion) worker.flags.paymentDiversion += 1;
        if (review.impolite) worker.flags.impolite += 1;
        await worker.save({ validateBeforeSave: false });
        if (review.paymentDiversion) {
          logger.warn(`FRAUD FLAG: worker ${worker.workerNumber} (${worker.fullName}) flagged for payment diversion on job ${inquiry.trackingCode}`);
        }
      }
    }

    logger.info(`Job ${inquiry.trackingCode} rated ${stars}★${review.paymentDiversion ? ' [payment-diversion flag]' : ''}`);
    res.status(200).json({ status: 'success', message: 'Thank you for your feedback!' });
  } catch (err) {
    next(err);
  }
};

/**
 * GET /api/admin/inquiries
 * Admin – list all service requests with filtering, sorting & pagination
 */
exports.getAllInquiries = async (req, res, next) => {
  try {
    const {
      status,
      category,   // filter by serviceCategory.id
      page = 1,
      limit = 20,
      sort = '-createdAt',
      search,
    } = req.query;

    const filter = {};
    if (status)   filter.status = status;
    if (category) filter['serviceCategory.id'] = category;
    if (search) {
      filter.$or = [
        { name:    { $regex: search, $options: 'i' } },
        { email:   { $regex: search, $options: 'i' } },
        { message: { $regex: search, $options: 'i' } },
        { 'specificService.name': { $regex: search, $options: 'i' } },
      ];
    }

    const skip  = (parseInt(page) - 1) * parseInt(limit);
    const total = await ContactInquiry.countDocuments(filter);

    const inquiries = await ContactInquiry.find(filter)
      .sort(sort)
      .skip(skip)
      .limit(parseInt(limit))
      .select('-__v');

    res.status(200).json({
      status: 'success',
      results: inquiries.length,
      pagination: {
        total,
        page:  parseInt(page),
        pages: Math.ceil(total / parseInt(limit)),
        limit: parseInt(limit),
      },
      data: inquiries,
    });
  } catch (err) {
    next(err);
  }
};

/**
 * GET /api/admin/inquiries/:id
 */
exports.getInquiry = async (req, res, next) => {
  try {
    const inquiry = await ContactInquiry.findById(req.params.id).select('+ipAddress');
    if (!inquiry) return next(new AppError('Service request not found', 404));
    res.status(200).json({ status: 'success', data: inquiry });
  } catch (err) {
    next(err);
  }
};

/**
 * PATCH /api/admin/inquiries/:id
 * Admin – update service request: status, notes, technician, appointment
 */
exports.updateInquiry = async (req, res, next) => {
  try {
    const { status, adminNotes, technician, appointmentDate, jobPrice } = req.body;

    const updateFields = {};
    if (status !== undefined)          updateFields.status          = status;
    if (adminNotes !== undefined)      updateFields.adminNotes      = adminNotes;
    if (technician !== undefined)      updateFields.technician      = technician;
    if (appointmentDate !== undefined) updateFields.appointmentDate = appointmentDate || null;
    if (jobPrice !== undefined)        updateFields.jobPrice        = jobPrice === '' ? null : Number(jobPrice);

    const inquiry = await ContactInquiry.findByIdAndUpdate(
      req.params.id,
      updateFields,
      { new: true, runValidators: true }
    );

    if (!inquiry) return next(new AppError('Service request not found', 404));

    logger.info(`Request #${inquiry._id} updated – status: "${status}" – by admin ${req.admin.email}`);
    res.status(200).json({ status: 'success', data: inquiry });
  } catch (err) {
    next(err);
  }
};

/**
 * DELETE /api/admin/inquiries/:id
 * Superadmin only – soft-delete
 */
exports.deleteInquiry = async (req, res, next) => {
  try {
    const inquiry = await ContactInquiry.findByIdAndUpdate(
      req.params.id,
      { isDeleted: true },
      { new: true }
    );
    if (!inquiry) return next(new AppError('Service request not found', 404));
    logger.info(`Request #${inquiry._id} soft-deleted by admin ${req.admin.email}`);
    res.status(200).json({ status: 'success', data: null });
  } catch (err) {
    next(err);
  }
};

/**
 * POST /api/admin/inquiries/:id/assign
 * Admin – assign a verified worker to a service request. This is the core of
 * the Worker Assignment Workflow: snapshots the worker onto the request,
 * moves status to "in-progress", then fires the client + worker assignment
 * emails simultaneously.
 */
exports.assignWorker = async (req, res, next) => {
  try {
    const { workerId } = req.body;

    const inquiry = await ContactInquiry.findById(req.params.id);
    if (!inquiry) return next(new AppError('Service request not found', 404));

    const worker = await Worker.findById(workerId);
    if (!worker) return next(new AppError('Worker not found', 404));
    if (!worker.isActive) return next(new AppError('This worker is inactive and cannot be assigned', 400));

    const assignedAt = new Date();

    inquiry.assignedWorker = {
      id: worker._id,
      name: worker.fullName,
      phone: worker.phone,
      email: worker.email,
      profession: worker.profession,
      verificationCode: worker.verificationCode,
    };
    inquiry.assignedAt = assignedAt;
    // Assigning a worker means the job is underway — but don't reopen a job
    // that's already been marked completed or cancelled by mistake.
    if (inquiry.status === 'pending') inquiry.status = 'in-progress';
    // Move the granular lifecycle to 'assigned' so the worker can act on it
    // from their portal (On my way → Arrived → Validate → Complete).
    if (['requested', 'assigned'].includes(inquiry.stage) || !inquiry.stage) {
      inquiry.stage = 'assigned';
      inquiry.stageTimes = inquiry.stageTimes || {};
      inquiry.stageTimes.assignedAt = assignedAt;
    }

    await inquiry.save();

    logger.info(`Worker ${worker.fullName} (${worker.verificationCode}) assigned to request #${inquiry._id} by admin ${req.admin.email}`);

    // Fire both notification emails simultaneously (per spec)
    if (emailEnabled()) {
      Promise.all([
        sendClientAssignmentEmail({
          name: inquiry.name,
          email: inquiry.email,
          worker: {
            name: worker.fullName,
            phone: worker.phone,
            profession: worker.profession,
            verificationCode: worker.verificationCode,
          },
        }).catch((err) => logger.error(`Client assignment email failed: ${err.message}`)),
        sendWorkerAssignmentEmail({
          worker: { name: worker.fullName, email: worker.email, verificationCode: worker.verificationCode },
          job: {
            clientName: inquiry.name,
            clientPhone: inquiry.phone,
            address: inquiry.address,
            state: inquiry.state,
            propertyType: inquiry.propertyType,
            serviceCategoryName: inquiry.serviceCategory.name,
            specificServiceName: inquiry.specificService.name,
            preferredDate: inquiry.preferredDate,
            message: inquiry.message,
            assignedAt,
          },
        }).catch((err) => logger.error(`Worker assignment email failed: ${err.message}`)),
      ]);
    }

    res.status(200).json({ status: 'success', data: inquiry });
  } catch (err) {
    next(err);
  }
};

/**
 * GET /api/admin/inquiries/stats
 * Summary stats: counts by status (active only), service category, top specific
 * services, trend over 30 days, all-time total (including archived)
 */
exports.getInquiryStats = async (req, res, next) => {
  try {
    const ContactInquiryRaw = require('mongoose').model('ContactInquiry');

    // Aggregations bypass the pre(/^find/) soft-delete hook, so exclude deleted
    // docs explicitly to keep these "active" figures accurate.
    const activeOnly = { isDeleted: { $ne: true } };
    const [statusBreakdown, categoryBreakdown, topServices, recentTrend, allTimeTotal] = await Promise.all([
      // Active (non-deleted) counts by status
      ContactInquiry.aggregate([
        { $match: activeOnly },
        { $group: { _id: '$status', count: { $sum: 1 } } },
        { $sort:  { count: -1 } },
      ]),
      ContactInquiry.aggregate([
        { $match: activeOnly },
        { $group: { _id: '$serviceCategory.name', count: { $sum: 1 } } },
        { $sort:  { count: -1 } },
      ]),
      ContactInquiry.aggregate([
        { $match: activeOnly },
        { $group: { _id: '$specificService.name', count: { $sum: 1 } } },
        { $sort:  { count: -1 } },
        { $limit: 10 },
      ]),
      ContactInquiry.aggregate([
        { $match: { ...activeOnly, createdAt: { $gte: new Date(Date.now() - 30 * 24 * 60 * 60 * 1000) } } },
        { $group: { _id: { $dateToString: { format: '%Y-%m-%d', date: '$createdAt' } }, count: { $sum: 1 } } },
        { $sort:  { _id: 1 } },
      ]),
      // All-time total INCLUDING soft-deleted (for historical accuracy)
      ContactInquiryRaw.countDocuments({}),
    ]);

    const activeTotal = statusBreakdown.reduce((acc, s) => acc + s.count, 0);

    res.status(200).json({
      status: 'success',
      data: {
        total: allTimeTotal,
        activeTotal,
        byStatus: statusBreakdown,
        byService: categoryBreakdown, // kept as "byService" for admin-dashboard.js backward-compat
        topSpecificServices: topServices,
        last30Days: recentTrend,
      },
    });
  } catch (err) {
    next(err);
  }
};

/**
 * GET /api/admin/inquiries/report?month=6&year=2026
 * Monthly report: all jobs in period (active + archived), revenue total
 */
exports.getMonthlyReport = async (req, res, next) => {
  try {
    const ContactInquiryRaw = require('mongoose').model('ContactInquiry');

    const now = new Date();
    const month = parseInt(req.query.month) || (now.getMonth() + 1);
    const year  = parseInt(req.query.year)  || now.getFullYear();

    const start = new Date(year, month - 1, 1);
    const end   = new Date(year, month, 1);

    const jobs = await ContactInquiryRaw.find({
      createdAt: { $gte: start, $lt: end },
    }).sort({ createdAt: -1 }).lean();

    const totalRevenue   = jobs.reduce((sum, j) => sum + (j.jobPrice || 0), 0);
    const completedJobs  = jobs.filter(j => j.status === 'completed');
    const pendingJobs    = jobs.filter(j => j.status === 'pending');
    const inProgressJobs = jobs.filter(j => j.status === 'in-progress');
    const cancelledJobs  = jobs.filter(j => j.status === 'cancelled');
    const revenueEarned  = completedJobs.reduce((sum, j) => sum + (j.jobPrice || 0), 0);

    res.status(200).json({
      status: 'success',
      data: {
        period: { month, year, label: start.toLocaleDateString('en-NG', { month: 'long', year: 'numeric' }) },
        summary: {
          total:      jobs.length,
          completed:  completedJobs.length,
          inProgress: inProgressJobs.length,
          pending:    pendingJobs.length,
          cancelled:  cancelledJobs.length,
          totalRevenue,
          revenueEarned,
        },
        jobs,
      },
    });
  } catch (err) {
    next(err);
  }
};
