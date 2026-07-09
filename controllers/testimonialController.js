// controllers/testimonialController.js
// CRUD for testimonials (public read, admin write)

const Testimonial = require('../models/Testimonial');
const AppError = require('../utils/AppError');

/**
 * GET /api/testimonials
 * Public – get published testimonials
 */
exports.getTestimonials = async (req, res, next) => {
  try {
    const testimonials = await Testimonial.find({ isPublished: true })
      .sort({ displayOrder: 1, createdAt: -1 })
      .select('-__v');

    res.status(200).json({
      status: 'success',
      results: testimonials.length,
      data: testimonials,
    });
  } catch (err) {
    next(err);
  }
};

/**
 * GET /api/admin/testimonials
 * Admin – get all testimonials (published + unpublished)
 */
exports.getAllTestimonials = async (req, res, next) => {
  try {
    const testimonials = await Testimonial.find().sort({ displayOrder: 1, createdAt: -1 });
    res.status(200).json({ status: 'success', results: testimonials.length, data: testimonials });
  } catch (err) {
    next(err);
  }
};

/**
 * POST /api/admin/testimonials
 * Admin – create testimonial
 */
exports.createTestimonial = async (req, res, next) => {
  try {
    const testimonial = await Testimonial.create(req.body);
    res.status(201).json({ status: 'success', data: testimonial });
  } catch (err) {
    next(err);
  }
};

/**
 * PATCH /api/admin/testimonials/:id
 * Admin – update testimonial
 */
exports.updateTestimonial = async (req, res, next) => {
  try {
    const testimonial = await Testimonial.findByIdAndUpdate(
      req.params.id,
      req.body,
      { new: true, runValidators: true }
    );
    if (!testimonial) return next(new AppError('Testimonial not found', 404));
    res.status(200).json({ status: 'success', data: testimonial });
  } catch (err) {
    next(err);
  }
};

/**
 * DELETE /api/admin/testimonials/:id
 * Admin – permanently delete a testimonial
 */
exports.deleteTestimonial = async (req, res, next) => {
  try {
    const testimonial = await Testimonial.findByIdAndDelete(req.params.id);
    if (!testimonial) return next(new AppError('Testimonial not found', 404));
    res.status(200).json({ status: 'success', data: null });
  } catch (err) {
    next(err);
  }
};
