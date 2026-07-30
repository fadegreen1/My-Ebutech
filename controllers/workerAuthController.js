// controllers/workerAuthController.js
// Worker-portal authentication: set-PIN (first login via emailed link), login
// with Worker Number + PIN, me, logout.

'use strict';

const jwt = require('jsonwebtoken');
const Worker = require('../models/Worker');
const AppError = require('../utils/AppError');
const logger = require('../utils/logger');
const baseUrl = require('../utils/baseUrl');
const { hashToken, provisionWorkerLogin } = require('../utils/workerCredentials');
const { emailEnabled, sendWorkerLoginSetupEmail } = require('../utils/email');

const COOKIE = 'wjwt'; // separate from the admin 'jwt' cookie

function signToken(id) {
  return jwt.sign({ id, kind: 'worker' }, process.env.JWT_SECRET, {
    expiresIn: process.env.JWT_EXPIRES_IN || '7d',
  });
}

function sendToken(worker, statusCode, res) {
  const token = signToken(worker._id);
  res.cookie(COOKIE, token, {
    expires: new Date(Date.now() + parseInt(process.env.JWT_COOKIE_EXPIRES_IN || 7, 10) * 24 * 60 * 60 * 1000),
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'strict',
  });
  const safe = {
    id: worker._id,
    fullName: worker.fullName,
    workerNumber: worker.workerNumber,
    profession: worker.profession,
    state: worker.state,
    verificationCode: worker.verificationCode,
    rating: worker.rating,
    jobsCompleted: worker.jobsCompleted,
  };
  res.status(statusCode).json({ status: 'success', token, data: { worker: safe } });
}

const PIN_RE = /^[A-Za-z0-9]{4,12}$/;

/**
 * POST /api/worker/auth/setup-pin   { token, pin, confirmPin }
 * First-time PIN set (or reset) via the emailed link.
 */
exports.setupPin = async (req, res, next) => {
  try {
    const { token, pin, confirmPin } = req.body;
    if (!token) return next(new AppError('This setup link is invalid.', 400));
    if (!pin || !PIN_RE.test(pin)) {
      return next(new AppError('Your PIN must be 4–12 letters or numbers.', 400));
    }
    if (confirmPin !== undefined && pin !== confirmPin) {
      return next(new AppError('The two PINs do not match.', 400));
    }

    const worker = await Worker.findOne({
      setupTokenHash: hashToken(token),
      setupTokenExpires: { $gt: Date.now() },
    }).select('+setupTokenHash +setupTokenExpires');

    if (!worker) {
      return next(new AppError('This setup link is invalid or has expired. Please ask EBUTECH to resend it.', 400));
    }
    if (!worker.isActive) {
      return next(new AppError('This worker account is inactive. Please contact EBUTECH.', 403));
    }

    await worker.setPin(pin);
    worker.setupTokenHash = undefined;
    worker.setupTokenExpires = undefined;
    worker.lastLogin = new Date();
    await worker.save({ validateBeforeSave: false });

    logger.info(`Worker PIN set: ${worker.fullName} (${worker.workerNumber})`);
    sendToken(worker, 200, res);
  } catch (err) {
    next(err);
  }
};

/**
 * POST /api/worker/auth/request-setup   { workerNumber }
 * Self-service for a worker who has a Worker Number but has never set a PIN (or
 * lost their link). We email a fresh set-your-PIN link to the address on file.
 * Always responds the same way so a Worker Number can't be probed, and the link
 * only ever goes to the worker's registered email.
 */
exports.requestSetup = async (req, res, next) => {
  const generic = {
    status: 'success',
    message: "If that Worker Number is registered, we've sent a setup link to the email on file. Please check your inbox (and spam).",
  };
  try {
    const workerNumber = String((req.body && req.body.workerNumber) || '').trim().toUpperCase();
    if (!/^EBW-[A-Z0-9]{8}$/.test(workerNumber)) return res.status(200).json(generic);

    const worker = await Worker.findOne({ workerNumber, isActive: true });
    if (!worker) return res.status(200).json(generic);

    const { setupToken } = await provisionWorkerLogin(worker);
    const setupUrl = `${baseUrl(req)}/worker-login.html?setup=${setupToken}`;
    if (emailEnabled()) {
      await sendWorkerLoginSetupEmail({
        name: worker.fullName, email: worker.email, workerNumber: worker.workerNumber, setupUrl,
      }).catch((e) => logger.error(`Worker self-setup email failed: ${e.message}`));
    }
    logger.info(`Worker self-service setup link requested for ${worker.workerNumber}`);
    res.status(200).json(generic);
  } catch (err) {
    // Never leak internal errors on this endpoint; respond generically.
    logger.error(`requestSetup error: ${err.message}`);
    res.status(200).json(generic);
  }
};

/**
 * POST /api/worker/auth/login   { workerNumber, pin }
 */
exports.login = async (req, res, next) => {
  try {
    let { workerNumber, pin } = req.body;
    workerNumber = String(workerNumber || '').trim().toUpperCase();
    if (!workerNumber || !pin) {
      return next(new AppError('Enter your Worker Number and PIN.', 400));
    }

    const worker = await Worker.findOne({ workerNumber, isActive: true }).select('+pinHash');
    if (!worker || !worker.accessEnabled || !(await worker.correctPin(pin))) {
      return next(new AppError('Incorrect Worker Number or PIN.', 401));
    }

    worker.lastLogin = new Date();
    await worker.save({ validateBeforeSave: false });

    logger.info(`Worker login: ${worker.fullName} (${worker.workerNumber})`);
    sendToken(worker, 200, res);
  } catch (err) {
    next(err);
  }
};

/** GET /api/worker/auth/me */
exports.getMe = async (req, res) => {
  const w = req.worker;
  res.status(200).json({
    status: 'success',
    data: {
      worker: {
        id: w._id,
        fullName: w.fullName,
        workerNumber: w.workerNumber,
        profession: w.profession,
        state: w.state,
        verificationCode: w.verificationCode,
        rating: w.rating,
        jobsCompleted: w.jobsCompleted,
      },
    },
  });
};

/** POST /api/worker/auth/logout */
exports.logout = (req, res) => {
  res.cookie(COOKIE, 'loggedout', { expires: new Date(Date.now() + 5 * 1000), httpOnly: true });
  res.status(200).json({ status: 'success', message: 'Logged out.' });
};
