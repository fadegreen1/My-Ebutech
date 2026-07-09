// models/SiteContent.js
// Singleton document storing all editable website content for the CMS

const mongoose = require('mongoose');

const siteContentSchema = new mongoose.Schema(
  {
    _id: { type: String, default: 'main' },

    hero: {
      eyebrow: { type: String, default: 'INNOVATION BEFORE TIME' },
      title: { type: String, default: 'Hire Verified Engineers.\nFacility Solutions.\nTrusted Results.' },
      description: {
        type: String,
        default:
          'EBUTECH delivers professional engineering, facility management, technical support and manpower solutions for commercial, healthcare and institutional facilities across Nigeria.',
      },
      ctaText: { type: String, default: 'Request a Consultation' },
    },

    about: {
      eyebrow: { type: String, default: 'ABOUT EBUTECH' },
      heading: { type: String, default: 'Building Reliable Solutions for a Better Tomorrow' },
      paragraph1: {
        type: String,
        default:
          'EBUTECH Global Hub Innovation is a registered Nigerian multi-service organization providing engineering, facility management and manpower solutions for commercial and institutional environments.',
      },
      paragraph2: {
        type: String,
        default:
          'Our mission is to deliver dependable technical, maintenance and manpower solutions that ensure safe, efficient and sustainable operations.',
      },
    },

    contact: {
      phone: { type: String, default: '081-6012-5533' },
      phoneRaw: { type: String, default: '08160125533' },
      whatsapp: { type: String, default: '+2348160125533' },
      email: { type: String, default: 'ebutechglobalhubinnovation@gmail.com' },
      address: { type: String, default: 'Port Harcourt, Rivers State, Nigeria' },
    },

    company: {
      name: { type: String, default: 'EBUTECH Global Hub Innovation' },
      tagline: { type: String, default: 'INNOVATION BEFORE TIME' },
      registrationNumber: { type: String, default: '' },
    },

    updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'Admin' },
  },
  { timestamps: true }
);

const SiteContent = mongoose.model('SiteContent', siteContentSchema);
module.exports = SiteContent;
