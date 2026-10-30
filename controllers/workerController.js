// controllers/workerController.js
// Admin CRUD for the Worker roster used by the Worker Assignment Workflow.

const Worker = require('../models/Worker');
const AppError = require('../utils/AppError');
const logger = require('../utils/logger');
const baseUrl = require('../utils/baseUrl');
const { generateUniqueVerificationCode } = require('../utils/generateVerificationCode');
const { provisionWorkerLogin } = require('../utils/workerCredentials');
const { emailEnabled, sendWorkerLoginSetupEmail } = require('../utils/email');
const escapeRegex = require('../utils/escapeRegex');
const { busyWorkerIdsSafe, verificationGaps } = require('../utils/workerEligibility');
const { sweepInBackground } = require('../utils/candidateSweep');

// Provision a worker's portal login and email them the set-your-PIN link.
// Reused by createWorker and the explicit "resend login" admin action.
async function provisionAndEmail(worker, req) {
  const { workerNumber, setupToken } = await provisionWorkerLogin(worker);
  const setupUrl = `${baseUrl(req)}/worker?setup=${setupToken}`;
  if (emailEnabled()) {
    await sendWorkerLoginSetupEmail({
      name: worker.fullName, email: worker.email, workerNumber, setupUrl,
    });
  }
  return { workerNumber, setupUrl };
}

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

    /* Escaped so a search term is matched literally — raw input in $regex is a
       ReDoS vector (see utils/escapeRegex.js).

       `workerNumber` is searchable here and nowhere else. It is the worker's
       portal login ID, so it is never shown to a client and never leaves the
       admin panel — but an admin holding a worker number (off a payout run, a
       support call, a log line) needs to get from it to the person, and until
       now the only way was to page through the roster by eye.

       Multi-word terms are ANDed: "Chidi Okonkwo" has to match on both words,
       so a full name narrows the list instead of returning everyone called
       Chidi plus everyone called Okonkwo. */
    const raw = String(search || '').trim();
    if (raw) {
      const terms = raw.split(/\s+/).slice(0, 5).map(escapeRegex).filter(Boolean);
      const fieldsFor = (t) => [
        { fullName: { $regex: t, $options: 'i' } },
        { email: { $regex: t, $options: 'i' } },
        { phone: { $regex: t, $options: 'i' } },
        { verificationCode: { $regex: t, $options: 'i' } },
        { workerNumber: { $regex: t, $options: 'i' } },
      ];
      if (terms.length) filter.$and = terms.map((t) => ({ $or: fieldsFor(t) }));
    }

    // Smart ranking: whoever can actually take the job first, then best-rated
    // and most-experienced, so the assignment picker surfaces the strongest
    // professional who is free. Off-duty workers are sorted DOWN, never hidden —
    // EBUTECH assigns by hand and sometimes needs to ring someone who is off and
    // ask, and a picker that hid them would send the admin to WhatsApp.
    // `sort=name` falls back to alphabetical when the admin wants it.
    const sort = req.query.sort === 'name'
      ? { fullName: 1 }
      : { isAvailable: -1, 'rating.avg': -1, jobsCompleted: -1, fullName: 1 };
    const workers = await Worker.find(filter).sort(sort);

    /* ── WHO IS ALREADY ON THE WAY SOMEWHERE ──────────────────────────────
     *
     * `?withDuty=1`, so the roster table pays nothing for it and only the
     * assignment picker does. It is one small `distinct` over the jobs in
     * flight, which is a handful of rows at any moment.
     *
     * The picker needs this because the endpoint now REFUSES an assignment to
     * a worker mid-journey (utils/workerEligibility.js), and a rule that only
     * shows up as a red message after the click is a rule the dispatcher
     * experiences as a broken screen. Same reasoning as OFF DUTY: say it in
     * the list, before they choose.
     *
     * Best-effort — a failed lookup drops the flag rather than the roster.
     */
    let payload = workers;
    if (String(req.query.withDuty || '') === '1') {
      const busy = await busyWorkerIdsSafe();
      payload = workers.map((w) => {
        const o = w.toObject({ virtuals: true });
        o.onAJob = busy.has(String(w._id));
        /* Why this person cannot be sent to a client at all (M-4). The assign
           endpoint refuses on these four facts and does NOT take an override,
           so the picker has to say so before the click — the same reasoning as
           `onAJob`, and more strongly, because there is nothing a dispatcher
           can do in the moment to make it go through. */
        o.verificationGaps = verificationGaps(w);
        return o;
      });
    }

    res.status(200).json({ status: 'success', results: workers.length, data: payload });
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
 * Normalise the extra professions a worker holds beyond their primary.
 *
 * The primary is stripped out — it is already stored in `profession`, and
 * keeping it in both places means every reader has to de-duplicate. Compared
 * case-insensitively so "Plumber" and "plumber" cannot both be recorded.
 */
function cleanProfessions(value, primary) {
  if (value === undefined) return undefined;
  const norm = (v) => String(v || '').trim().toLowerCase();
  const seen = new Set([norm(primary)]);
  const out = [];
  (Array.isArray(value) ? value : []).forEach((v) => {
    const t = String(v || '').trim().slice(0, 80);
    if (!t || seen.has(norm(t))) return;
    seen.add(norm(t));
    out.push(t);
  });
  return out.slice(0, 12);
}

/**
 * POST /api/admin/workers
 * Admin – add a new worker. Verification code is always generated server-side.
 */
exports.createWorker = async (req, res, next) => {
  try {
    const { fullName, phone, email, state, profession, professions, notes } = req.body;

    const verificationCode = await generateUniqueVerificationCode();

    const worker = await Worker.create({
      fullName,
      phone,
      email,
      state,
      profession,
      // Extra trades this person covers. EBUTECH is short-staffed and one
      // worker often does two — recording it is what lets a client booking
      // solar be shown "Solar Engineer" rather than whichever label happens to
      // be primary, and lets the admin see who can actually cover a job.
      professions: cleanProfessions(professions, profession) || [],
      notes,
      verificationCode,
    });

    logger.info(`Worker created: ${worker.fullName} (${worker.verificationCode}) by admin ${req.admin.email}`);

    // Provision the worker-portal login and email the set-your-PIN link.
    // Best-effort: a mail hiccup must not fail worker creation.
    let loginInfo = null;
    try {
      loginInfo = await provisionAndEmail(worker, req);
    } catch (e) {
      logger.error(`Worker login provisioning failed for ${worker.email}: ${e.message}`);
    }

    res.status(201).json({
      status: 'success',
      data: worker,
      login: loginInfo ? { workerNumber: loginInfo.workerNumber, emailed: emailEnabled() } : null,
    });
  } catch (err) {
    if (err.code === 11000) return next(new AppError('A worker with this email already exists.', 409));
    next(err);
  }
};

/**
 * POST /api/admin/workers/:id/send-login
 * (Re)provision a worker's portal login and email them a fresh set-your-PIN
 * link. Use when a worker never set a PIN, lost their link, or is locked out.
 */
exports.sendWorkerLogin = async (req, res, next) => {
  try {
    const worker = await Worker.findById(req.params.id);
    if (!worker) return next(new AppError('Worker not found.', 404));
    if (!worker.isActive) return next(new AppError('This worker is inactive.', 400));

    const info = await provisionAndEmail(worker, req);
    logger.info(`Worker login link (re)sent: ${worker.fullName} (${info.workerNumber}) by admin ${req.admin.email}`);
    const payload = { workerNumber: info.workerNumber, emailed: emailEnabled() };
    // When email isn't configured there's no other way to deliver the link, so
    // hand it back to the (authenticated) admin to pass on manually.
    if (!emailEnabled()) payload.setupUrl = info.setupUrl;
    res.status(200).json({
      status: 'success',
      message: emailEnabled()
        ? `Login link emailed to ${worker.email}.`
        : 'Login provisioned. Email is not configured — copy the setup link below to the worker.',
      data: payload,
    });
  } catch (err) {
    next(err);
  }
};

/**
 * PATCH /api/admin/workers/:id
 * Admin – edit worker details. Verification code and _id are never editable here.
 */
exports.updateWorker = async (req, res, next) => {
  try {
    const { fullName, phone, email, state, profession, professions, notes, isActive, photoUrl } = req.body;

    const updateFields = {};
    if (fullName !== undefined) updateFields.fullName = fullName;
    if (phone !== undefined) updateFields.phone = phone;
    if (email !== undefined) updateFields.email = email;
    if (state !== undefined) updateFields.state = state;
    /* A NEW ADDRESS IS AN UNVERIFIED ADDRESS. The worker proved control of
       the old inbox; that says nothing about the one typed in here, and the
       app's worker section is unlocked by exactly this mark. Only a real
       change clears it: the edit form sends the email back unchanged on every
       save. */
    if (email !== undefined) {
      const current = await Worker.findById(req.params.id).select('email').lean();
      const next_ = String(email || '').trim().toLowerCase();
      if (current && next_ !== String(current.email || '').trim().toLowerCase()) {
        updateFields.emailVerifiedAt = null;
      }
    }
    if (profession !== undefined) updateFields.profession = profession;
    // Only touched when the request carried it, so a partial PATCH — the
    // activate/deactivate toggle, say — cannot silently wipe a worker's
    // secondary trades.
    if (professions !== undefined) {
      // The primary has to be known to strip it from the list, and a PATCH
      // that changes only the secondary trades does not carry it — so read the
      // stored one rather than leaving the primary duplicated in both fields.
      let primary = profession;
      if (primary === undefined) {
        const current = await Worker.findById(req.params.id).select('profession').lean();
        primary = current && current.profession;
      }
      updateFields.professions = cleanProfessions(professions, primary) || [];
    }
    if (notes !== undefined) updateFields.notes = notes;
    if (isActive !== undefined) updateFields.isActive = isActive;
    // Profile photo the client sees on the tracker. Must be an https URL (we
    // serve it into the client's page) — reject anything else, including
    // javascript:/data: which would otherwise ride into the app's <Image>.
    if (photoUrl !== undefined) {
      const url = String(photoUrl || '').trim();
      if (url && !/^https:\/\/[^\s"'<>]+$/i.test(url)) {
        return next(new AppError('Photo URL must be a valid https:// address.', 400));
      }
      updateFields.photoUrl = url || null;
    }

    /* Read the old value BEFORE the write, so "was this a re-activation" can
       still be answered. `findByIdAndUpdate` with `new: true` returns the
       document as it now is, and comparing that to itself always says no. Only
       looked up when the request actually touches the flag. */
    let wasActive = null;
    if (isActive !== undefined) {
      const before = await Worker.findById(req.params.id).select('isActive').lean();
      wasActive = before ? before.isActive !== false : null;
    }

    const worker = await Worker.findByIdAndUpdate(req.params.id, updateFields, {
      new: true,
      runValidators: true,
    });

    if (!worker) return next(new AppError('Worker not found', 404));

    logger.info(`Worker updated: ${worker.fullName} (${worker._id}) by admin ${req.admin.email}`);

    /* Back on the roster: the same event, from a waiting client's side, as a
       new worker being activated. Every unassigned booking this person could
       cover is re-searched and the ones that now have somebody push — a client
       whose ring found nobody yesterday has a phone that is asleep and cannot
       learn on its own that the roster changed. */
    if (wasActive === false && worker.isActive) {
      sweepInBackground(worker, 'was re-activated by an admin');
    }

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
