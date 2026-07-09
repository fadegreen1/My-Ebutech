// models/Testimonial.js
// Manages client testimonials displayed on the website

const mongoose = require('mongoose');

const testimonialSchema = new mongoose.Schema(
  {
    clientName: {
      type: String,
      required: [true, 'Client name/title is required'],
      trim: true,
      maxlength: [100, 'Client name cannot exceed 100 characters'],
    },
    clientTitle: {
      type: String,
      required: [true, 'Client title is required'],
      trim: true,
      maxlength: [100, 'Client title cannot exceed 100 characters'],
    },
    company: {
      type: String,
      trim: true,
      maxlength: [150, 'Company name cannot exceed 150 characters'],
    },
    rating: {
      type: Number,
      required: [true, 'Rating is required'],
      min: [1, 'Rating must be at least 1'],
      max: [5, 'Rating cannot exceed 5'],
      default: 5,
    },
    testimonial: {
      type: String,
      required: [true, 'Testimonial text is required'],
      trim: true,
      minlength: [20, 'Testimonial must be at least 20 characters'],
      maxlength: [500, 'Testimonial cannot exceed 500 characters'],
    },
    industry: {
      type: String,
      enum: ['Healthcare', 'Commercial', 'Educational', 'Industrial', 'Residential', 'Other'],
      default: 'Commercial',
    },
    isPublished: {
      type: Boolean,
      default: true,
    },
    displayOrder: {
      type: Number,
      default: 0,
    },
  },
  {
    timestamps: true,
  }
);

testimonialSchema.index({ isPublished: 1, displayOrder: 1 });

const Testimonial = mongoose.model('Testimonial', testimonialSchema);
module.exports = Testimonial;
