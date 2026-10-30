// utils/ensureAdmins.js
// Idempotent admin bootstrap, run once on server boot (after the DB connects).
//
// Why this exists: the role model changed from ['admin','superadmin'] to
// ['admin','subadmin']. Production isn't re-seeded on deploy (start command is
// `npm start`, not the seed script), so this migrates any legacy 'superadmin'
// account to 'admin' and guarantees the two role accounts the product expects:
//
//   • admin@ebutechhub.com     — role 'admin'    (full, unrestricted access)
//   • subadmin@ebutechhub.com  — role 'subadmin' (restricted operator)
//
// It never overwrites an existing account's password, so admins who have
// already changed their credentials keep them.

'use strict';

const Admin = require('../models/Admin');
const logger = require('./logger');

async function ensureAdmins() {
  try {
    // 1. Migrate any legacy 'superadmin' role to the new 'admin' role.
    const migrated = await Admin.updateMany({ role: 'superadmin' }, { $set: { role: 'admin' } });
    if (migrated.modifiedCount) {
      logger.info(`Role migration: ${migrated.modifiedCount} superadmin → admin`);
    }

    // 2. Ensure the main admin exists with role 'admin'.
    const mainEmail = 'admin@ebutechhub.com';
    let main = await Admin.findOne({ email: mainEmail });
    if (!main) {
      await Admin.create({
        name: 'EBUTECH Admin',
        email: mainEmail,
        password: 'Ebutech@2024!',
        role: 'admin',
      });
      logger.info(`Bootstrapped main admin: ${mainEmail}`);
    } else if (main.role !== 'admin') {
      main.role = 'admin';
      await main.save({ validateBeforeSave: false });
      logger.info(`Corrected role for ${mainEmail} → admin`);
    }

    // 3. Ensure the example sub-admin exists with role 'subadmin'.
    const subEmail = 'subadmin@ebutechhub.com';
    const sub = await Admin.findOne({ email: subEmail });
    if (!sub) {
      await Admin.create({
        name: 'EBUTECH Sub-Admin',
        email: subEmail,
        password: 'Ebutech@2025!',
        role: 'subadmin',
      });
      logger.info(`Bootstrapped sub-admin: ${subEmail}`);
    }
  } catch (err) {
    // Never let a bootstrap hiccup crash the server — just log it.
    logger.error(`ensureAdmins failed: ${err.message}`);
  }
}

module.exports = ensureAdmins;
