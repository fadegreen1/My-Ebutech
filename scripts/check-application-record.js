// Does the printable application record hold its promises?
//
// It is a personnel document that leaves the building — printed, saved to a
// laptop, emailed on — so three properties are not cosmetic:
//
//   1. THE IDENTITY NUMBER IS MASKED unless a MAIN admin deliberately asked for
//      it. A NIN in the clear on a sheet left on a desk is precisely the
//      exposure that encrypting the field at rest exists to prevent, and a
//      sub-admin must not be able to reveal it however they craft the URL.
//   2. REVEALING IT IS AUDITED, in the same log that records opening a
//      document — otherwise "who has seen this person's identity data" has no
//      answer.
//   3. THE FILE STANDS ALONE. No external stylesheet, no linked image: a
//      record that renders only while logged into the admin panel is not a
//      record.
//
// This drives the REAL route through Express — the controller, the template,
// the response headers, the download disposition — with only the database
// stubbed, because everything worth breaking lives in that path rather than in
// the template alone.
//
// Run: node scripts/check-application-record.js

'use strict';

const path = require('path');
const http = require('http');
const crypto = require('crypto');
const express = require('express');

const root = path.join(__dirname, '..');
process.env.JWT_SECRET = process.env.JWT_SECRET || crypto.randomBytes(32).toString('hex');

const fieldCrypto = require(path.join(root, 'utils/fieldCrypto'));
const Model = require(path.join(root, 'models/ProfessionalApplication'));

const errs = [];
const ok = (cond, msg) => { if (!cond) errs.push(msg); };

const NIN = '12345678901';
const MASKED = fieldCrypto.mask(NIN);
const ID = '652f1a2b3c4d5e6f70819200';

// One application with something in every section, and a name carrying markup
// so escaping is exercised rather than assumed — this text comes from a public,
// unauthenticated form.
const application = {
  _id: ID,
  applicationRef: 'EBA-7K3M9QP',
  firstName: 'Chidi <script>alert(1)</script>', middleName: '', lastName: "O'Konkwo",
  dateOfBirth: new Date('1994-04-12'), gender: 'Male', nationality: 'Nigerian',
  stateOfOrigin: 'Anambra', stateOfResidence: 'Rivers', lga: 'Port Harcourt',
  residentialAddress: '12 Aba Road, Port Harcourt', phone: '08030000000',
  altPhone: '', email: 'chidi@example.com',
  profession: 'Electrical Engineer', yearsOfExperience: 7,
  employmentStatus: 'Self-employed', availability: 'Full Time',
  whyJoin: 'I want steady, verified work.',
  identity: { idType: 'NIN Slip', idNumberEncrypted: fieldCrypto.encrypt(NIN) },
  selfieVerification: { status: 'pending_review', provider: 'manual' },
  background: { convictedFraudTheft: 'No' },
  references: [{ name: 'Ada Obi', phone: '08031111111' }],
  guarantor: { fullName: 'Emeka Obi' },
  emergencyContact: { name: 'Ngozi Okonkwo' },
  documents: [{ _id: 'd1', category: 'cv', originalName: 'chidi-cv.pdf', uploadedAt: new Date() }],
  adminNotes: [], statusHistory: [{ status: 'pending', at: new Date(), by: 'applicant' }],
  priorApplications: 1, status: 'screening', createdAt: new Date('2026-08-01T09:00:00Z'),
};

// Stand in for Mongo, and record what the controller tries to write to the log.
const logged = [];
Model.findById = () => ({
  select: async () => ({ toObject: () => JSON.parse(JSON.stringify(application)) }),
});
Model.updateOne = async (filter, update) => { logged.push(update); return {}; };

const controller = require(path.join(root, 'controllers/professionalApplicationController'));

const app = express();
app.set('view engine', 'ejs');
app.set('views', path.join(root, 'views'));
// The route is behind `protect`; this stands in for a logged-in admin, with the
// role under the test's control so both roles can be exercised.
app.use((req, res, next) => { req.admin = { email: 'admin@ebutech.com', role: req.query.role || 'admin' }; next(); });
app.get('/r/:id', controller.getApplicationRecord);
app.use((err, req, res, next) => res.status(err.statusCode || 500).send('ERROR: ' + err.message));

const server = http.createServer(app);

server.listen(0, async () => {
  const port = server.address().port;
  const get = (p) => new Promise((resolve) => {
    http.get({ host: '127.0.0.1', port, path: p }, (res) => {
      let b = '';
      res.on('data', (c) => { b += c; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: b }));
    }).on('error', (e) => resolve({ status: 0, headers: {}, body: String(e) }));
  });

  const plain = await get(`/r/${ID}`);
  const revealed = await get(`/r/${ID}?reveal=1`);
  const subReveal = await get(`/r/${ID}?reveal=1&role=subadmin`);
  const download = await get(`/r/${ID}?download=1`);

  if (plain.status !== 200) {
    console.error(`\nAPPLICATION RECORD CHECK FAILED\n\n  ✗ The record does not render: ${plain.body.slice(0, 300)}\n`);
    process.exit(1);
  }

  /* ══ 1. The identity number ══════════════════════════════════════════════ */
  ok(!plain.body.includes(NIN), 'The full identity number is on the DEFAULT record — it must be masked.');
  ok(plain.body.includes(MASKED), 'The masked identity number is missing from the record entirely.');
  ok(revealed.body.includes(NIN), 'A main admin asking to reveal the number does not actually get it.');
  ok(!subReveal.body.includes(NIN), 'A SUB-ADMIN revealed the identity number by adding ?reveal=1 to the URL.');
  ok(subReveal.body.includes(MASKED), 'A sub-admin does not even get the masked number.');
  ok(!/Reveal ID number/.test(subReveal.body), 'A sub-admin is offered a reveal control they cannot use.');
  ok(/every reveal is logged/i.test(plain.body), 'The record does not say that revealing the number is logged.');
  ok(/logged/i.test(revealed.body), 'The revealed record does not warn that the access was recorded.');

  /* ══ 2. Revealing is audited ═════════════════════════════════════════════ */
  const reveals = logged.filter((u) => JSON.stringify(u).includes('idNumberReveal'));
  ok(reveals.length >= 1, 'Revealing the identity number was NOT written to the access log.');
  ok(JSON.stringify(reveals).includes('admin@ebutech.com'),
     'The access-log entry does not record which admin revealed the number.');

  /* ══ 3. The file stands alone ════════════════════════════════════════════ */
  ok(!/<link[^>]+stylesheet/i.test(plain.body), 'The record links an external stylesheet — it will not render once saved.');
  ok(/<style>/.test(plain.body), 'The record has no inline styles at all.');
  ok(/@media print/.test(plain.body), 'No print stylesheet — printing gives a web page, not a document.');
  ok(/@page/.test(plain.body), 'No @page rule — the printed record has no page size or margins.');
  ok(/@media print[\s\S]{0,400}\.bar\{\s*display:none/.test(plain.body),
     'The toolbar is not hidden when printing — Print and Download would land on the paper.');

  /* ══ 4. Headers — personal data must not be cached or indexed ════════════ */
  ok(/no-store/.test(plain.headers['cache-control'] || ''), 'The record is cacheable.');
  ok(/noindex/.test(plain.headers['x-robots-tag'] || ''), 'The record is not marked noindex.');
  ok(/attachment/.test(download.headers['content-disposition'] || ''),
     '?download=1 does not actually download — it just renders in the tab.');
  ok(/EBA-7K3M9QP/.test(download.headers['content-disposition'] || ''),
     'The downloaded filename does not carry the reference, so saved records are unidentifiable.');

  /* ══ 5. Applicant text is escaped ════════════════════════════════════════
     The name comes from a public form that needs no login. */
  ok(!/<script>alert\(1\)<\/script>/.test(plain.body),
     "An applicant's name is not escaped — raw markup reached the record.");
  ok(plain.body.includes('&lt;script&gt;'), 'The name with markup in it did not render escaped as expected.');

  /* ══ 6. It reads as a document ═══════════════════════════════════════════ */
  ['EBA-7K3M9QP', 'CONFIDENTIAL', 'State of origin', 'Anambra', 'Documents on file', 'Review history']
    .forEach((s) => ok(plain.body.includes(s), `The record is missing "${s}".`));
  ok(/earlier application/.test(plain.body), 'A repeat applicant is not flagged on the record.');
  // Empty fields are left out: a record padded with blank rows reads as a form
  // nobody filled in.
  ok(!/Alternative phone/.test(plain.body), 'An empty field is printed anyway, as a blank row.');

  server.close();

  if (errs.length) {
    console.error('\nAPPLICATION RECORD CHECK FAILED\n');
    errs.forEach((e) => console.error('  ✗ ' + e));
    console.error('');
    process.exit(1);
  }
  console.log('\nApplication record OK — the identity number is masked by default,');
  console.log('only a main admin can reveal it and that is logged, the file stands');
  console.log('alone, it prints as a document, and applicant text is escaped.\n');
  process.exit(0);
});
