// utils/seed.js
// Run: node utils/seed.js
// Seeds admin user, testimonials, and default site content

require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
// Reuse the same connection module the server uses, instead of a second,
// slightly different mongoose.connect() call. This was a second connection
// path that duplicated logic and, importantly, didn't get the DNS
// hardening/SRV-fallback fix in config/database.js — so `npm run seed`
// would have kept failing on MTN/Airtel even after the server was fixed.
const { connectDB, disconnectDB } = require('../config/database');
const Admin = require('../models/Admin');
const Testimonial = require('../models/Testimonial');
const SiteContent = require('../models/SiteContent');
const ServiceCategory = require('../models/ServiceCategory');
const ServiceGroup = require('../models/ServiceGroup');
const Service = require('../models/Service');
const serviceCatalogueData = require('./serviceCatalogueData');

const defaultTestimonials = [
  {
    clientName: 'Facilities Manager',
    clientTitle: 'Head of Facilities',
    company: 'Healthcare Facility, Port Harcourt',
    rating: 5,
    testimonial: 'Professional team. Excellent electrical and facility support. Highly recommended.',
    industry: 'Healthcare',
    displayOrder: 1,
    isPublished: true,
  },
  {
    clientName: 'Property Owner',
    clientTitle: 'Real Estate Developer',
    company: 'Commercial Building, Rivers State',
    rating: 5,
    testimonial: 'Reliable service delivery and great attention to detail.',
    industry: 'Commercial',
    displayOrder: 2,
    isPublished: true,
  },
  {
    clientName: 'Business Client',
    clientTitle: 'Operations Director',
    company: 'Corporate Organization, Nigeria',
    rating: 5,
    testimonial: 'Outstanding technical expertise and customer support.',
    industry: 'Commercial',
    displayOrder: 3,
    isPublished: true,
  },
];

const seed = async () => {
  try {
    await connectDB();
    console.log('✅ Connected to MongoDB');

    // ── Create main admin (full access) ──────────────────────────────────────
    // Migrate any legacy 'superadmin' role first.
    await Admin.updateMany({ role: 'superadmin' }, { $set: { role: 'admin' } });

    const existingAdmin = await Admin.findOne({ email: 'admin@ebutechhub.com' });
    if (!existingAdmin) {
      await Admin.create({
        name: 'EBUTECH Admin',
        email: 'admin@ebutechhub.com',
        password: 'Ebutech@2024!',
        role: 'admin',
      });
      console.log('✅ Main admin created: admin@ebutechhub.com / Ebutech@2024!');
      console.log('   ⚠️  CHANGE THIS PASSWORD immediately via the Settings tab in the admin dashboard!');
    } else {
      if (existingAdmin.role !== 'admin') {
        existingAdmin.role = 'admin';
        await existingAdmin.save({ validateBeforeSave: false });
      }
      console.log('ℹ️  Main admin already exists – skipping');
    }

    // ── Create example sub-admin (restricted access) ─────────────────────────
    const existingSub = await Admin.findOne({ email: 'subadmin@ebutechhub.com' });
    if (!existingSub) {
      await Admin.create({
        name: 'EBUTECH Sub-Admin',
        email: 'subadmin@ebutechhub.com',
        password: 'Ebutech@2025!',
        role: 'subadmin',
      });
      console.log('✅ Sub-admin created: subadmin@ebutechhub.com / Ebutech@2025!');
    } else {
      console.log('ℹ️  Sub-admin already exists – skipping');
    }

    // ── Seed testimonials ────────────────────────────────────────────────────
    const count = await Testimonial.countDocuments();
    if (count === 0) {
      await Testimonial.insertMany(defaultTestimonials);
      console.log(`✅ ${defaultTestimonials.length} testimonials seeded`);
    } else {
      console.log(`ℹ️  ${count} testimonials already exist – skipping`);
    }

    // ── Seed default site content ────────────────────────────────────────────
    const existing = await SiteContent.findById('main');
    if (!existing) {
      await SiteContent.create({ _id: 'main' });
      console.log('✅ Default site content seeded');
    } else {
      console.log('ℹ️  Site content already exists – skipping');
    }

    // ── Seed Service Catalogue (Category → Group → Specific Service) ────────
    // Upserts by name at every level, so re-running this script is always safe
    // and picks up any new categories/groups/services added to the source data
    // without duplicating ones that already exist.
    let catCount = 0, groupCount = 0, serviceCount = 0;
    for (let ci = 0; ci < serviceCatalogueData.length; ci++) {
      const catData = serviceCatalogueData[ci];
      let category = await ServiceCategory.findOne({ name: catData.name });
      if (!category) {
        category = await ServiceCategory.create({
          name: catData.name,
          icon: catData.icon,
          displayOrder: ci,
        });
        catCount++;
      }

      for (let gi = 0; gi < catData.groups.length; gi++) {
        const groupData = catData.groups[gi];
        let group = await ServiceGroup.findOne({ name: groupData.name, category: category._id });
        if (!group) {
          group = await ServiceGroup.create({
            name: groupData.name,
            category: category._id,
            displayOrder: gi,
          });
          groupCount++;
        }

        for (let si = 0; si < groupData.services.length; si++) {
          const serviceName = groupData.services[si];
          const exists = await Service.findOne({ name: serviceName, group: group._id });
          if (!exists) {
            await Service.create({
              name: serviceName,
              group: group._id,
              category: category._id,
              displayOrder: si,
            });
            serviceCount++;
          }
        }
      }
    }
    if (catCount || groupCount || serviceCount) {
      console.log(`✅ Service Catalogue seeded: ${catCount} new categories, ${groupCount} new groups, ${serviceCount} new services`);
    } else {
      console.log('ℹ️  Service Catalogue already up to date – skipping');
    }

    console.log('\n🚀 Seed complete!');
    await disconnectDB();
    process.exit(0);
  } catch (err) {
    console.error('❌ Seed failed:', err.message);
    await disconnectDB();
    process.exit(1);
  }
};

seed();
