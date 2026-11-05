// controllers/estimateController.js
// The public half of the price grid: what kind of building, and what will it
// cost.
//
// Two endpoints, both open, both cheap, both read-only. They exist so the
// website's booking form, the web app and the mobile app all get the SAME
// number from the SAME place — the alternative is three implementations of
// "add up the bands" that disagree the first time a rule changes, which is the
// drift rule 1 exists to stop, applied to money instead of URLs.
//
// WHY THE ESTIMATE IS A POST
// --------------------------
// It takes a list of service ids. A GET with five repeated query parameters is
// a cache key nothing will ever hit, and it puts what somebody is thinking of
// booking into access logs and browser history. There is no secret here, but
// there is no reason to write it down either.

'use strict';

const mongoose = require('mongoose');

const PropertyType = require('../models/PropertyType');
const Service = require('../models/Service');
const ServiceCategory = require('../models/ServiceCategory');
const AppError = require('../utils/AppError');
const { resolveDeliveryMode } = require('../utils/deliveryMode');
const { estimateFor, estimateSentence } = require('../utils/estimator');

const isValidId = (id) => mongoose.Types.ObjectId.isValid(id);

/* A booking holds at most ten services (ServiceCategory.maxServicesPerBooking
   caps at ten), so anything beyond that is not a client filling in a form. */
const MAX_SERVICES = 10;

/** The audience forms a property type can be scoped to. */
const SEGMENTS = ['residential', 'commercial', 'institutions'];

/**
 * GET /api/property-types
 * GET /api/property-types?segment=residential
 *
 * The building types a client picks from. Active, ordered, and scoped to one
 * audience where asked.
 *
 * THIS REPLACES FOUR HARDCODED LISTS. They lived in
 * views/pages/book-a-service.ejs and were mirrored by a whitelist in
 * middleware/validators.js under a comment reading "MUST stay in sync with" —
 * so a type added to one and not the other was either invisible on the form or
 * rejected on submit. Exactly the trap the category segments were in before
 * utils/segmentRules.js was retired.
 *
 * An unknown or absent segment returns everything rather than nothing, for the
 * same reason the catalogue tree does: a form showing too much is a bad form, a
 * form showing nothing is a broken one.
 */
exports.getPropertyTypes = async (req, res, next) => {
  try {
    const types = await PropertyType.find({ isActive: true })
      .sort({ displayOrder: 1, sizeHint: 1, name: 1 })
      .select('name slug hint icon segments')
      .lean();

    const want = String((req.query && req.query.segment) || '').trim().toLowerCase();
    const scoped = SEGMENTS.includes(want)
      /* An empty `segments` means every audience — see the model. */
      ? types.filter((t) => !t.segments || !t.segments.length || t.segments.includes(want))
      : types;

    res.status(200).json({
      status: 'success',
      results: scoped.length,
      data: scoped.map((t) => ({
        id: String(t._id), name: t.name, slug: t.slug, hint: t.hint || null, icon: t.icon || null,
      })),
    });
  } catch (err) {
    next(err);
  }
};

/**
 * POST /api/estimate — `{ serviceIds: [...], propertyTypeId? }`
 *
 * Answers for the selection as a whole, because that is what the client is
 * about to book and the sum is the only figure they care about.
 *
 * REMOTE WORK TAKES NO PROPERTY TYPE, and a `propertyTypeId` sent with one is
 * ignored rather than refused. Web development is delivered to an inbox; there
 * is no building. A caller that has not caught up with that yet should still
 * get the right answer.
 */
exports.getEstimate = async (req, res, next) => {
  try {
    const raw = [].concat((req.body && req.body.serviceIds) || [], (req.body && req.body.serviceId) || []);
    const ids = [...new Set(raw.map((s) => String(s || '').trim()).filter(Boolean))];

    if (!ids.length) return next(new AppError('Which services would you like a price for?', 400));
    if (ids.length > MAX_SERVICES) return next(new AppError('That is too many services for one booking.', 400));
    if (ids.some((id) => !isValidId(id))) return next(new AppError('Invalid service selection.', 422));

    const services = await Service.find({ _id: { $in: ids }, isActive: true })
      .select('name category deliveryMode')
      .lean();
    if (!services.length) return next(new AppError('Those services are not available.', 404));

    /* The category decides whether a building is even a question. One lookup:
       a booking is single-category by construction (resolveSelection enforces
       it), so the first service's category speaks for all of them. */
    const category = await ServiceCategory.findById(services[0].category)
      .select('name deliveryMode maxServicesPerBooking')
      .lean();
    const remote = services.every((s) => resolveDeliveryMode(category, s) === 'remote');

    let propertyType = null;
    if (!remote && req.body && req.body.propertyTypeId) {
      if (!isValidId(req.body.propertyTypeId)) {
        return next(new AppError('Invalid property type.', 422));
      }
      propertyType = await PropertyType.findOne({ _id: req.body.propertyTypeId, isActive: true })
        .select('name')
        .lean();
      if (!propertyType) return next(new AppError('That property type is not available.', 404));
    }

    /* Keep the client's order, and keep a service they asked about that turned
       out to be inactive OUT of the sum rather than silently priced at zero. */
    const byId = new Map(services.map((s) => [String(s._id), s]));
    const ordered = ids.filter((id) => byId.has(id))
      .map((id) => ({ id, name: byId.get(id).name }));

    const estimate = await estimateFor({
      services: ordered,
      propertyTypeId: propertyType ? propertyType._id : null,
      propertyTypeName: propertyType ? propertyType.name : null,
    });

    res.status(200).json({
      status: 'success',
      data: {
        ...estimate,
        /* So no surface has to decide how to phrase an estimate, or remember
           to say what it is not. One sentence, written once. */
        sentence: estimateSentence(estimate, { remote }),
        /* The app needs to know whether to ASK for a property type at all, and
           this is the honest place to answer it — the catalogue knows, the app
           should not guess from a category name. */
        propertyTypeRequired: !remote,
        remote,
        categoryName: (category && category.name) || null,
      },
    });
  } catch (err) {
    next(err);
  }
};
