// The worker record: does it tell the whole truth, without spilling it?
//
// This page exists for the worst day — a worker is accused of something, or a
// payout landed somewhere it should not have, and someone needs everything
// EBUTECH holds on one sheet they can print and hand over. Two things then
// matter at once, and they pull in opposite directions:
//
//   IT MUST NOT HIDE ANYTHING THAT MATTERS. Conduct flags belong at the top,
//   not buried under contact details; every change to the bank account has to
//   be there with its timestamp, because "did the account change before or
//   after the missing payout" has no answer without that table.
//
//   IT MUST NOT SPILL. The document gets printed, saved and emailed on, so
//   the bank account is masked by default for everyone including a main
//   admin, the PIN hash and the Paystack token never appear at all, and the
//   confidential NGN payout internals (standing rule 3) stay out of it.
//
// The real route runs; only the database is stubbed.
//
// Run: node scripts/check-worker-record.js

'use strict';

const path = require('path');
const http = require('http');
const crypto = require('crypto');
const express = require('express');

const root = path.join(__dirname, '..');
process.env.JWT_SECRET = process.env.JWT_SECRET || crypto.randomBytes(32).toString('hex');

const fieldCrypto = require(path.join(root, 'utils/fieldCrypto'));
const Worker = require(path.join(root, 'models/Worker'));
const Payout = require(path.join(root, 'models/Payout'));
const ContactInquiry = require(path.join(root, 'models/ContactInquiry'));
const ProfessionalApplication = require(path.join(root, 'models/ProfessionalApplication'));

const errs = [];
const ok = (cond, msg) => { if (!cond) errs.push(msg); };

const ACCOUNT = '0123456789';
const MASKED = fieldCrypto.mask(ACCOUNT);
const PIN_HASH = '$2a$08$notarealhashbutlookslikeone000000000000000000000000';
const RECIPIENT = 'RCP_secret_token';
const ID = '652f1a2b3c4d5e6f70819300';

const worker = {
  _id: ID,
  fullName: 'Chidi Okonkwo',
  workerNumber: 'EBW-7K3M9QP2',
  profession: 'Electrical Engineer',
  professions: ['Solar Engineer'],
  state: 'Rivers',
  phone: '08030000000',
  email: 'chidi@example.com',
  emailVerifiedAt: new Date('2026-02-01'),
  verificationCode: 'EBT-4821',
  isActive: true,
  isAvailable: true,
  jobsCompleted: 37,
  createdAt: new Date('2026-01-15'),
  photoUrl: null,
  pinHash: PIN_HASH,
  rating: { avg: 4.6, count: 22 },
  flags: { paymentDiversion: 2, impolite: 1 },
  payout: {
    status: 'verified', country: 'NG', method: 'bank_transfer_ng',
    bankName: 'Zenith Bank', bankCode: '057', accountLast4: '6789',
    accountNumberEncrypted: fieldCrypto.encrypt(ACCOUNT),
    accountName: 'OKONKWO CHIDI EMEKA', nameMatchesWorker: true,
    recipientCode: RECIPIENT,
    verifiedAt: new Date('2026-06-02'), updatedAtByWorker: new Date('2026-06-02'),
    holdUntil: null,
    history: [
      { at: new Date('2026-03-01'), action: 'set', by: 'worker', bankName: 'GTBank', accountLast4: '1111', ip: '1.2.3.4' },
      { at: new Date('2026-06-02'), action: 'changed', by: 'worker', bankName: 'Zenith Bank', accountLast4: '6789', ip: '5.6.7.8', note: 'Bank name matched the worker' },
    ],
    toObject() { const c = Object.assign({}, this); delete c.toObject; return c; },
  },
};

const jobs = [{
  _id: 'j1', trackingCode: 'EBT-99001', createdAt: new Date('2026-07-04'),
  stage: 'closed', state: 'Rivers',
  specificService: { name: 'Socket replacement' },
  serviceCategory: { name: 'Electrical' },
  review: { stars: 2, paymentDiversion: true, impolite: false, comment: 'Asked me to send the money to his own account.' },
}];

/* The NGN figures are deliberate sentinels, not realistic amounts. A round
   number like 300000 is a substring of a Nigerian phone number (08030000000),
   which makes a "does this leak?" assertion fire on its own test data. */
const NGN_PAYOUT = 918273645;
const NGN_GROSS = 546372819;
const payouts = [{
  periodStart: new Date('2026-06-01'), periodEnd: new Date('2026-06-15'),
  jobsCount: 6, payoutUsd: 142.5, payoutNaira: NGN_PAYOUT, grossNaira: NGN_GROSS,
  status: 'paid', paidAt: new Date('2026-06-16'),
  // The confidential signal breakdown. Never leaves the server.
  signals: { multiplier: 1.24, speedScore: 0.91 },
}];

const application = {
  _id: '652f1a2b3c4d5e6f70819200', applicationRef: 'EBA-7K3M9QP',
  createdAt: new Date('2026-01-02'), status: 'hired',
  guarantor: { fullName: 'Emeka Obi', phone: '08039999999' },
  emergencyContact: { name: 'Ngozi Okonkwo', phone: '08038888888' },
};

const logged = [];
Worker.findById = () => ({ select: async () => worker });
Worker.updateOne = async (f, u) => { logged.push(u); return {}; };
const chain = (result) => {
  const c = { sort: () => c, limit: () => c, select: () => c, catch: () => Promise.resolve(result), then: (r) => Promise.resolve(result).then(r) };
  return c;
};
ContactInquiry.find = () => chain(jobs);
Payout.find = () => chain(payouts);
ProfessionalApplication.findOne = () => chain(application);

const controller = require(path.join(root, 'controllers/workerRecordController'));

const app = express();
app.set('view engine', 'ejs');
app.set('views', path.join(root, 'views'));
app.use((req, res, next) => { req.admin = { email: 'admin@ebutech.com', role: req.query.role || 'admin' }; next(); });
app.get('/r/:id', controller.getWorkerRecord);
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
    console.error(`\nWORKER RECORD CHECK FAILED\n\n  ✗ It does not render: ${plain.body.slice(0, 400)}\n`);
    process.exit(1);
  }

  /* ══ 1. It does not spill ═══════════════════════════════════════════════ */
  ok(!plain.body.includes(ACCOUNT), 'The full bank account number is on the DEFAULT record.');
  ok(plain.body.includes(MASKED), 'The masked account number is missing entirely.');
  ok(revealed.body.includes(ACCOUNT), 'A main admin asking to reveal the account does not get it.');
  ok(!subReveal.body.includes(ACCOUNT), 'A SUB-ADMIN revealed the bank account by adding ?reveal=1.');
  ok(!plain.body.includes(PIN_HASH) && !revealed.body.includes(PIN_HASH),
     'The worker\'s PIN HASH is on the record. It must never leave the database.');
  ok(!plain.body.includes(RECIPIENT) && !revealed.body.includes(RECIPIENT),
     'The Paystack recipient token is on the record.');

  // Standing rule 3: the NGN figures and the payout signals are confidential.
  ok(!plain.body.includes(String(NGN_PAYOUT)) && !plain.body.includes(String(NGN_GROSS)),
     'NGN payout internals are printed on a document that leaves the building.');
  ok(!/multiplier|speedScore/.test(plain.body),
     'The confidential payout signal breakdown reached the record.');
  ok(plain.body.includes('142.50'), 'The USD payout figure is missing, so the payouts table says nothing.');

  /* ══ 2. Revealing is audited ════════════════════════════════════════════ */
  ok(logged.some((u) => JSON.stringify(u).includes('admin@ebutech.com')),
     'Revealing the bank account was NOT written to the worker\'s history.');
  ok(logged.some((u) => JSON.stringify(u).includes('viewed')),
     'The audit entry does not record that this was a view rather than a change.');

  /* ══ 3. It does not hide what matters ═══════════════════════════════════ */
  // Conduct flags come before contact details — this document gets pulled when
  // a worker is under question, and burying that defeats the point of it.
  const flagAt = plain.body.indexOf('reported being asked to pay this worker directly');
  const contactAt = plain.body.indexOf('Identity and contact');
  ok(flagAt > 0, 'A payment-diversion flag is not called out on the record at all.');
  ok(flagAt > 0 && contactAt > 0 && flagAt < contactAt,
     'Conduct flags appear BELOW the contact details — they must lead the record.');

  ok(plain.body.includes('EBW-7K3M9QP2'), 'The worker number is missing.');
  ok(plain.body.includes('EBA-7K3M9QP'), 'The original application is not linked.');
  ok(plain.body.includes('Emeka Obi'), 'The guarantor is missing — the accountability behind this worker.');
  ok(plain.body.includes('EBT-99001'), 'The job history is missing.');
  ok(plain.body.includes('Asked me to send the money to his own account'),
     "The client's own words about the incident are not on the record.");

  // The history table: the whole reason an investigation opens this page.
  ok(plain.body.includes('Payout account history'), 'The payout-account history table is missing.');
  ok(plain.body.includes('••••1111') && plain.body.includes('••••6789'),
     'The history does not show which account it changed FROM and TO.');
  ok(plain.body.includes('1.2.3.4') && plain.body.includes('5.6.7.8'),
     'The history has no IP addresses, so a change cannot be placed.');
  ok(!plain.body.includes('1111111111') && !/>0123456789</.test(plain.body),
     'The history prints a full account number.');

  /* ══ 4. Headers, and it stands alone ════════════════════════════════════ */
  ok(/no-store/.test(plain.headers['cache-control'] || ''), 'The record is cacheable.');
  ok(/noindex/.test(plain.headers['x-robots-tag'] || ''), 'The record is not marked noindex.');
  ok(/attachment/.test(download.headers['content-disposition'] || ''), '?download=1 does not download.');
  ok(/EBW-7K3M9QP2/.test(download.headers['content-disposition'] || ''),
     'The downloaded filename does not carry the worker number.');
  ok(!/<link[^>]+stylesheet/i.test(plain.body), 'The record links an external stylesheet.');
  ok(/@page/.test(plain.body) && /@media print/.test(plain.body), 'It has no print rules.');
  ok(/@media print[\s\S]{0,400}\.bar\{\s*display:none/.test(plain.body),
     'The toolbar would print on the paper.');

  server.close();

  if (errs.length) {
    console.error('\nWORKER RECORD CHECK FAILED\n');
    errs.forEach((e) => console.error('  ✗ ' + e));
    console.error('');
    process.exit(1);
  }
  console.log('\nWorker record OK — conduct flags lead it, the bank-account history is');
  console.log('complete with timestamps and IPs, and the account number, PIN hash,');
  console.log('provider token and NGN internals all stay off the page.\n');
  process.exit(0);
});
