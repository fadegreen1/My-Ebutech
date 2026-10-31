// controllers/clientController.js
// Signed-in client features: your bookings, saved addresses, push devices.
//
// The bookings list is the whole point of having an account — it survives a
// reinstall or a new phone, which the device-local list of tracking codes
// cannot. Bookings are matched by the phone number the account proved it
// controls (via OTP), plus the account email where one is set.

'use strict';

const Client = require('../models/Client');
const ContactInquiry = require('../models/ContactInquiry');
const Worker = require('../models/Worker');
const { unreadByBooking } = require('./jobMessageController');
const AppError = require('../utils/AppError');
const { avatarUrl } = require('../utils/cloudinary');
const logger = require('../utils/logger');
const { isExpoPushToken } = require('../utils/push');
const { travelView } = require('../utils/travelEstimate');
const { pricingView } = require('../utils/platformFee');

function escapeRegex(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Bookings belonging to this account.
 *
 * Scoped by EMAIL — the account identity for app/website clients. The phone is
 * only added when it is a *verified* identity (legacy phone+OTP accounts,
 * `phoneVerifiedAt` set). A profile phone is contact detail, and a person uses
 * the same number across their several accounts — so matching on an unverified
 * phone showed one account's bookings inside another (a real cross-account leak,
 * which the profile-phone field made easy to hit). Email is unique per account,
 * so it can't bleed across accounts.
 */
function bookingQuery(client) {
  const or = [];
  if (client.email) or.push({ email: String(client.email).toLowerCase() });
  if (client.phoneVerifiedAt) {
    // MATCH ON phone10, never on `phone`. The raw field is whatever the client
    // typed and legitimately contains spaces and dashes, so the old
    // `new RegExp(last10 + '$')` against it matched "+2348012345678" and missed
    // "+234 801 234 5678" — the booking vanished from the client's history
    // while remaining openable by code. See the field's comment on the model.
    //
    // Also: digits FIRST, then take ten. Slicing the raw string took the last
    // ten *characters*, which for a formatted number is not a phone number at
    // all.
    const last10 = String(client.phone || '').replace(/\D/g, '').slice(-10);
    if (last10.length === 10) or.push({ phone10: last10 });
  }
  return or.length ? { $or: or } : { _id: null };  // never match everything
}

/**
 * GET /api/client/bookings
 * The account's booking history. Returns the same safe fields the public
 * tracker does — no admin notes, no arrival code.
 */
/* Shared with utils/supportContext.js, so EBUTECH Support sees exactly the
   bookings the client's own history shows. One rule, not a copy. */
exports.bookingQuery = bookingQuery;

/**
 * GET /api/client/me/summary
 * The two figures on the profile header: how many bookings, how many store
 * orders. Counts, not lists: the profile used to download the whole booking
 * history (with faces and unread counts) to read one integer off it. Matched
 * by the same rules as the lists themselves, so the figure and the list agree.
 */
exports.mySummary = async (req, res, next) => {
  try {
    const ShopOrder = require('../models/ShopOrder');
    const [bookings, orders] = await Promise.all([
      ContactInquiry.countDocuments(bookingQuery(req.client)),
      ShopOrder.countDocuments({ client: req.client._id }).catch(() => 0),
    ]);
    res.status(200).json({ status: 'success', data: { bookings, orders } });
  } catch (err) {
    next(err);
  }
};

exports.myBookings = async (req, res, next) => {
  try {
    const bookings = await ContactInquiry.find(bookingQuery(req.client))
      .sort({ createdAt: -1 })
      .limit(100)
      // `travel` is selected, `travel.from` is NOT — the coordinate half of it
      // is `select: false` on the model and stays unloaded, so there is nothing
      // here for travelView() to leak even by accident.
      .select('trackingCode stage status isRemote serviceCategory serviceGroup specificService state address createdAt updatedAt appointmentDate assignedWorker quotedAmount pricing payment review travel stageTimes.startedAt');

    // The assigned professional's face and live rating, for the booking list.
    // `assignedWorker` freezes name/profession/phone at assignment time and
    // carries neither — so the list showed initials in a grey circle while the
    // tracker two taps away showed a photograph. A client deciding whether to
    // open the door wants the face on the screen they are already looking at.
    // Both are already public on GET /api/contact/track/:code, so this widens
    // no boundary. One query for the whole page, not one per booking.
    const workerIds = [...new Set(bookings
      .filter((b) => b.assignedWorker && b.assignedWorker.id)
      .map((b) => String(b.assignedWorker.id)))];
    const faces = new Map();
    if (workerIds.length) {
      // Best-effort, exactly like the unread counts below: a booking list that
      // fails because a photo lookup failed is a worse trade than initials.
      try {
        const rows = await Worker.find({ _id: { $in: workerIds } })
          .select('photoUrl rating jobsCompleted').lean();
        rows.forEach((w) => faces.set(String(w._id), w));
      } catch (err) {
        logger.warn(`Booking list: worker faces unavailable — ${err.message}`);
      }
    }

    // Unread message counts for the badges, in one aggregate rather than one
    // query per booking. Degrades to no badges rather than failing the list.
    const unread = await unreadByBooking(bookings.map((b) => b._id), 'client');

    res.status(200).json({
      status: 'success',
      results: bookings.length,
      data: bookings.map((b) => ({
        code: b.trackingCode,
        stage: b.stage || 'requested',
        status: b.status,
        // A remote job draws a different tracker and has no address to show.
        isRemote: !!b.isRemote,
        unreadMessages: unread[String(b._id)] || 0,
        serviceCategory: b.serviceCategory && b.serviceCategory.name,
        service: b.specificService && b.specificService.name,
        state: b.state,
        address: b.address,
        createdAt: b.createdAt,
        updatedAt: b.updatedAt,
        appointmentDate: b.appointmentDate || null,
        // When work began (the arrival code validated): Home's live card counts
        // the work from here. Null until then.
        startedAt: (b.stageTimes && b.stageTimes.startedAt) || null,
        // How far off the professional is, once they have set off. Null before
        // and after. Carries no coordinates — see utils/travelEstimate.js.
        travel: travelView(b.travel),
        worker: b.assignedWorker && b.assignedWorker.id ? (() => {
          const face = faces.get(String(b.assignedWorker.id));
          return {
            name: b.assignedWorker.name,
            profession: b.assignedWorker.profession,
            phone: b.assignedWorker.phone,
            // Delivery-sized: a bookings list paints this at 52px, and
            // twelve rows of a full-size original is several megabytes.
            photoUrl: avatarUrl(face && face.photoUrl, 128),
            // Live, not frozen at assignment — the same rule the tracker uses.
            // Omitted entirely until somebody has actually rated them, so a new
            // professional shows no stars rather than a damning zero.
            rating: face && face.rating && face.rating.count > 0
              ? { avg: face.rating.avg, count: face.rating.count }
              : null,
            // The number behind the stars. Live, like the rating and the photo.
            jobsCompleted: (face && face.jobsCompleted) || 0,
          };
        })() : null,
        amount: b.quotedAmount || null,
        // What that amount is made of. Null until the professional submits it.
        pricing: pricingView(b),
        paymentStatus: (b.payment && b.payment.status) || 'none',
        rated: !!(b.review && b.review.ratedAt),
      })),
    });
  } catch (err) {
    next(err);
  }
};

// ── Saved addresses ─────────────────────────────────────────────────────────

/** POST /api/client/addresses   { label?, address, state?, propertyType?, isDefault? } */
exports.addAddress = async (req, res, next) => {
  try {
    const { label, address, state, propertyType, isDefault } = req.body || {};
    const line = String(address || '').trim();
    if (!line) return next(new AppError('Enter the address.', 400));
    if (line.length > 300) return next(new AppError('That address is too long.', 400));
    if ((req.client.addresses || []).length >= 10) {
      return next(new AppError('You can save up to 10 addresses.', 409));
    }

    const entry = {
      label: String(label || '').trim().slice(0, 40) || undefined,
      address: line,
      state: String(state || '').trim().slice(0, 60) || undefined,
      propertyType: String(propertyType || '').trim().slice(0, 60) || undefined,
      isDefault: !!isDefault,
    };
    if (entry.isDefault) (req.client.addresses || []).forEach((a) => { a.isDefault = false; });
    // First address saved is the default, regardless of what was asked for.
    if (!req.client.addresses || req.client.addresses.length === 0) entry.isDefault = true;

    req.client.addresses.push(entry);
    await req.client.save();
    res.status(201).json({ status: 'success', data: req.client.addresses });
  } catch (err) {
    next(err);
  }
};

/** DELETE /api/client/addresses/:id */
exports.deleteAddress = async (req, res, next) => {
  try {
    const id = String(req.params.id || '');
    const before = (req.client.addresses || []).length;
    const wasDefault = (req.client.addresses || []).some((a) => a.id === id && a.isDefault);
    req.client.addresses = (req.client.addresses || []).filter((a) => a.id !== id);
    if (req.client.addresses.length === before) {
      return next(new AppError('Address not found.', 404));
    }
    // Never leave the account with no default.
    if (wasDefault && req.client.addresses.length) req.client.addresses[0].isDefault = true;
    await req.client.save();
    res.status(200).json({ status: 'success', data: req.client.addresses });
  } catch (err) {
    next(err);
  }
};

/** PATCH /api/client/addresses/:id/default */
exports.setDefaultAddress = async (req, res, next) => {
  try {
    const id = String(req.params.id || '');
    const found = (req.client.addresses || []).find((a) => a.id === id);
    if (!found) return next(new AppError('Address not found.', 404));
    req.client.addresses.forEach((a) => { a.isDefault = (a.id === id); });
    await req.client.save();
    res.status(200).json({ status: 'success', data: req.client.addresses });
  } catch (err) {
    next(err);
  }
};

// ── Push devices (account-wide) ─────────────────────────────────────────────

/** POST /api/client/devices   { expoPushToken, platform? } */
exports.registerDevice = async (req, res, next) => {
  try {
    const token = String((req.body && (req.body.expoPushToken || req.body.token)) || '').trim();
    if (!isExpoPushToken(token)) {
      return next(new AppError('A valid Expo push token is required.', 400));
    }
    const p = String((req.body && req.body.platform) || '').trim().toLowerCase();
    const platform = ['ios', 'android', 'web'].includes(p) ? p : undefined;

    await Client.updateOne({ _id: req.client._id }, { $pull: { pushTokens: { token } } });
    await Client.updateOne(
      { _id: req.client._id },
      { $push: { pushTokens: { token, platform, lastSeenAt: new Date() } } }
    );
    // One device belongs to one account at a time.
    await Client.updateMany(
      { _id: { $ne: req.client._id }, 'pushTokens.token': token },
      { $pull: { pushTokens: { token } } }
    ).catch(() => {});

    res.status(200).json({ status: 'success', message: 'Device registered for notifications.' });
  } catch (err) {
    next(err);
  }
};

/** DELETE /api/client/devices/:token */
exports.unregisterDevice = async (req, res, next) => {
  try {
    const token = String(req.params.token || '').trim() ||
      String((req.body && (req.body.expoPushToken || req.body.token)) || '').trim();
    if (!token) return next(new AppError('No device token supplied.', 400));
    await Client.updateOne({ _id: req.client._id }, { $pull: { pushTokens: { token } } });
    res.status(200).json({ status: 'success', message: 'Device removed.' });
  } catch (err) {
    next(err);
  }
};
