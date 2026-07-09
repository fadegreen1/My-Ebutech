// controllers/workerController.js
// Admin CRUD for the Worker roster used by the Worker Assignment Workflow.

const Worker = require('../models/Worker');
const AppError = require('../utils/AppError');
const logger = require('../utils/logger');
const { generateUniqueVerificationCode } = require('../utils/generateVerificationCode');

/**
 * GET /api/admin/workers
 * Admin – list workers, filterable by profession/state/isActive, searchable by name/email/phone.
 * Used both by the Workers tab and by the "Assign Worker" picker on a service request.
 */
exports.getAllWorkers = async (req, res, next) => {
  try {
    const { profession, state, isActive, search } = req.query;

    const filter = {};
    if (profession) filter.profession = profession;
    if (state) filter.state = state;
    if (isActive !== undefined) filter.isActive = isActive === 'true';

    if (search) {
      filter.$or = [
        { fullName: { $regex: search, $options: 'i' } },
        { email: { $regex: search, $options: 'i' } },
        { phone: { $regex: search, $options: 'i' } },
        { verificationCode: { $regex: search, $options: 'i' } },
      ];
    }

    const workers = await Worker.find(filter).sort({ fullName: 1 });
    res.status(200).json({ status: 'success', results: workers.length, data: workers });
  } catch (err) {
    next(err);
  }
};

/**
 * GET /api/admin/workers/:id
 */
exports.getWorker = async (req, res, next) => {
  try {
    const worker = await Worker.findById(req.params.id);
    if (!worker) return next(new AppError('Worker not found', 404));
    res.status(200).json({ status: 'success', data: worker });
  } catch (err) {
    next(err);
  }
};

/**
 * POST /api/admin/workers
 * Admin – add a new worker. Verification code is always generated server-side.
 */
exports.createWorker = async (req, res, next) => {
  try {
    const { fullName, phone, email, state, profession, notes } = req.body;

    const verificationCode = await generateUniqueVerificationCode();

    const worker = await Worker.create({
      fullName,
      phone,
      email,
      state,
      profession,
      notes,
      verificationCode,
    });

    logger.info(`Worker created: ${worker.fullName} (${worker.verificationCode}) by admin ${req.admin.email}`);
    res.status(201).json({ status: 'success', data: worker });
  } catch (err) {
    if (err.code === 11000) return next(new AppError('A worker with this email already exists.', 409));
    next(err);
  }
};

/**
 * PATCH /api/admin/workers/:id
 * Admin – edit worker details. Verification code and _id are never editable here.
 */
exports.updateWorker = async (req, res, next) => {
  try {
    const { fullName, phone, email, state, profession, notes, isActive } = req.body;

    const updateFields = {};
    if (fullName !== undefined) updateFields.fullName = fullName;
    if (phone !== undefined) updateFields.phone = phone;
    if (email !== undefined) updateFields.email = email;
    if (state !== undefined) updateFields.state = state;
    if (profession !== undefined) updateFields.profession = profession;
    if (notes !== undefined) updateFields.notes = notes;
    if (isActive !== undefined) updateFields.isActive = isActive;

    const worker = await Worker.findByIdAndUpdate(req.params.id, updateFields, {
      new: true,
      runValidators: true,
    });

    if (!worker) return next(new AppError('Worker not found', 404));

    logger.info(`Worker updated: ${worker.fullName} (${worker._id}) by admin ${req.admin.email}`);
    res.status(200).json({ status: 'success', data: worker });
  } catch (err) {
    if (err.code === 11000) return next(new AppError('A worker with this email already exists.', 409));
    next(err);
  }
};

/**
 * DELETE /api/admin/workers/:id
 * Superadmin only – permanently removes a worker. Safe to hard-delete: any
 * past assignment already has a name/phone/profession/code snapshot on the
 * ContactInquiry record, so historical job records are unaffected.
 */
exports.deleteWorker = async (req, res, next) => {
  try {
    const worker = await Worker.findByIdAndDelete(req.params.id);
    if (!worker) return next(new AppError('Worker not found', 404));
    logger.info(`Worker deleted: ${worker.fullName} (${worker._id}) by admin ${req.admin.email}`);
    res.status(200).json({ status: 'success', data: null });
  } catch (err) {
    next(err);
  }
};
