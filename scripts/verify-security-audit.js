// verify-security-audit.js — does check-security-audit.js catch anything?
//
// Puts each hole the NEW-64 audit closed BACK into the real source, one at a
// time, runs the check, and requires it to go red. A check that stays green
// with the hole reopened is decoration.
//
// Every file is restored afterwards, including when this is interrupted
// (Ctrl-C, a timeout's SIGTERM): a fault left behind in a controller is a
// security hole shipped by the tool meant to prevent one.
//
// Run: node scripts/verify-security-audit.js

'use strict';

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const F = {
  contact: 'controllers/contactController.js',
  scope: 'utils/bookingScope.js',
  clientAuthCtrl: 'controllers/clientAuthController.js',
  clientAuth: 'middleware/clientAuth.js',
  workerAuth: 'middleware/workerAuth.js',
  adminAuth: 'controllers/authController.js',
};

const OWNER = "const owner = !!(req.client && require('../utils/bookingScope').ownsBooking(inquiry, req.client));";
const SUPPLIED = "    const supplied = String((req.body && req.body.email) || '').trim().toLowerCase();";
// The old rule, in one expression: the phone on the booking is proof enough.
const PHONE_PROOF = "const owner = !!(req.client && require('../utils/bookingScope').ownsBooking(inquiry, req.client))"
  + " || (!!(req.body && req.body.phone) && String(req.body.phone).replace(/\\D/g, '').slice(-10)"
  + " === String(inquiry.phone || '').replace(/\\D/g, '').slice(-10));";

const FAULTS = [
  ['the arrival code released on the phone the worker can see', 'contact',
    `${OWNER}\n${SUPPLIED}\n    if (!owner && !supplied) {`,
    `${PHONE_PROOF}\n${SUPPLIED}\n    if (!owner && !supplied) {`],

  ['a booking cancelled on the phone the worker can see', 'contact',
    `${OWNER}\n${SUPPLIED}\n    const ownEmail`,
    `${PHONE_PROOF}\n${SUPPLIED}\n    const ownEmail`],

  ['an unverified email owning a booking', 'scope',
    'if (client.email && client.emailVerifiedAt &&',
    'if (client.email &&'],

  ['an unverified email in the booking list query', 'scope',
    'if (client && client.email && client.emailVerifiedAt) {',
    'if (client && client.email) {'],

  ['a changed phone keeping its verified mark', 'clientAuthCtrl',
    "if (String(req.client.phone || '') !== before) req.client.phoneVerifiedAt = null;",
    'void before;'],

  ['a client session surviving a password change', 'clientAuth',
    'if (issuedBeforePasswordChange(client, decoded)) {',
    'if (false) {'],

  ['a worker session surviving a PIN change', 'workerAuth',
    'if (worker.pinChangedAt && decoded.iat',
    'if (false && worker.pinChangedAt && decoded.iat'],

  ['admin reset answering 500 when the mail provider is down', 'adminAuth',
    "      logger.error(`Password reset email failed: ${emailErr.message}`);\n      return res.status(200).json({ status: 'success', message: successMsg });",
    "      logger.error(`Password reset email failed: ${emailErr.message}`);\n      return next(new AppError('There was an error sending the email. Try again later.', 500));"],

  ['admin reset trusting the type of the email field', 'adminAuth',
    "const email = typeof req.body.email === 'string' ? req.body.email : '';",
    'const email = req.body.email;'],
];

const original = {};
for (const [k, rel] of Object.entries(F)) original[k] = fs.readFileSync(path.join(ROOT, rel), 'utf8');
const restore = () => {
  for (const [k, rel] of Object.entries(F)) fs.writeFileSync(path.join(ROOT, rel), original[k]);
};
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
  process.on(sig, () => { restore(); console.log(`\n${sig}: every file restored.`); process.exit(130); });
}

const checkPasses = () => {
  try {
    execFileSync('node', [path.join(__dirname, 'check-security-audit.js')], { stdio: 'pipe', timeout: 60000 });
    return true;
  } catch { return false; }
};

let missed = 0;
try {
  if (!checkPasses()) {
    console.log('  FAIL  check-security-audit.js does not pass on the real files: fix that first\n');
    process.exit(1);
  }
  console.log('  ok    check-security-audit.js passes on the real files\n');

  for (const [name, key, find, replace] of FAULTS) {
    const body = original[key];
    const hits = body.split(find).length - 1;
    if (hits !== 1) {
      console.log(`  FAIL  "${name}": the anchor appears ${hits} times in ${F[key]}, expected 1`);
      missed += 1;
      continue;
    }
    fs.writeFileSync(path.join(ROOT, F[key]), body.replace(find, replace));
    const caught = !checkPasses();
    restore();
    console.log(caught ? `  ok    caught: ${name}` : `  FAIL  MISSED: ${name}`);
    if (!caught) missed += 1;
  }
} finally {
  restore();
}

console.log(missed === 0
  ? `\nAll ${FAULTS.length} reopened holes caught. The audit check earns its green.\n`
  : `\n${missed} hole(s) went unnoticed: the check is weaker than it reads.\n`);
process.exit(missed ? 1 : 0);
