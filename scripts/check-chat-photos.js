#!/usr/bin/env node
/**
 * check-chat-photos.js — EBUCHAT photos: stored on Cloudinary, refused when
 * they should be, and never at a stranger's expense.
 *
 * Starts the REAL app against a throwaway MongoDB and posts real multipart
 * requests, as the app and the website will. Cloudinary is replaced by a fake
 * that records what it was asked to store, so the check can prove both that a
 * photo is stored and that one which should not be never reaches it.
 *
 *   1. Text still sends as plain JSON, exactly as before.
 *   2. A photo is uploaded at most 1280px wide, and the message keeps only the
 *      link and the size; the reply carries a thumb and a full-size URL, both
 *      in the browser's best format (f_auto).
 *   3. A photo with no caption is a valid message; nothing at all is not.
 *   4. Not a photo (a PDF), too large (over 10MB), or two at once: refused,
 *      and nothing reaches Cloudinary.
 *   5. SOMEBODY ELSE'S BOOKING: refused, and NOTHING reaches Cloudinary. The
 *      first version uploaded before it checked, so any signed-in account
 *      could store pictures through a booking code that was not theirs.
 *   6. A closed thread: refused before any upload.
 *   7. Cloudinary not configured: a plain 503, text still works, nothing is
 *      written to disk or to the database.
 *   8. The worker sends a photo too; the inbox row says the last message was one.
 *   9. A booking with no code never reaches the client's inbox (it cannot be
 *      opened there, and two of them were two rows with one empty id).
 *
 * Run: MONGO_TEST_URI='mongodb://127.0.0.1:27027/ebt_chatphoto_check?replicaSet=rs0&directConnection=true' \
 *      node scripts/check-chat-photos.js
 */
'use strict';

const path = require('path');
const mongoose = require('mongoose');

const ROOT = path.join(__dirname, '..');
const URI = process.env.MONGO_TEST_URI;
if (!URI) { console.log('check-chat-photos: set MONGO_TEST_URI to a throwaway database.'); process.exit(0); }
if (!/test|check|local|127\.0\.0\.1/.test(URI)) { console.error('Refusing: MONGO_TEST_URI does not look like a test database.'); process.exit(1); }
process.env.JWT_SECRET = process.env.JWT_SECRET || 'chat-photo-check-secret';

/* ── The fake Cloudinary, installed before the app loads ─────────────────── */
const cld = require(path.join(ROOT, 'utils/cloudinary'));
const STORED = [];
let CLOUD_ON = true;
cld.cloudinaryEnabled = () => CLOUD_ON;
cld.uploadBuffer = async (buf, opts) => {
  STORED.push({ bytes: buf.length, opts });
  const id = `ebutech/chat/p${STORED.length}`;
  return { secure_url: `https://res.cloudinary.com/demo/image/upload/v1/${id}.jpg`, public_id: id, width: 1280, height: 960 };
};

const app = require(path.join(ROOT, 'app'));
const jwt = require('jsonwebtoken');
const JobMessage = require(path.join(ROOT, 'models/JobMessage'));

const problems = [];
const ok = (m) => console.log(`  ok    ${m}`);
const bad = (m) => { problems.push(m); console.log(`  FAIL  ${m}`); };
const check = (c, good, why) => (c ? ok(good) : bad(why));

const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8cfc0f01f0005000201a5e8bd4d0000000049454e44ae426082', 'hex');

(async () => {
  await mongoose.connect(URI);
  await mongoose.connection.dropDatabase();
  const db = mongoose.connection.db;
  const now = new Date();
  const ids = { a: new mongoose.Types.ObjectId(), b: new mongoose.Types.ObjectId(), w: new mongoose.Types.ObjectId() };
  await db.collection('clients').insertMany([
    { _id: ids.a, email: 'ada@example.test', fullName: 'Ada Okafor', isActive: true, createdAt: now },
    { _id: ids.b, email: 'bola@example.test', fullName: 'Bola Ade', isActive: true, createdAt: now },
  ]);
  await db.collection('workers').insertOne({ _id: ids.w, fullName: 'Chidi Obi', workerNumber: 'EBW-TEST01', isActive: true, accessEnabled: true, createdAt: now });
  const book = (code, extra) => ({
    trackingCode: code, email: 'ada@example.test', name: 'Ada Okafor', stage: 'in_progress', isDeleted: false,
    assignedWorker: { id: ids.w, name: 'Chidi Obi', profession: 'Electrician' }, createdAt: now, updatedAt: now, ...extra,
  });
  const open = await db.collection('contactinquiries').insertOne(book('EBU-PHOTO1'));
  await db.collection('contactinquiries').insertOne(book('EBU-SHUT01', { stage: 'closed' }));

  const tok = (id, kind) => jwt.sign({ id: String(id), kind }, process.env.JWT_SECRET, { expiresIn: '1h' });
  const ADA = tok(ids.a, 'client'); const BOLA = tok(ids.b, 'client'); const W = tok(ids.w, 'worker');

  const srv = app.listen(0);
  const base = `http://127.0.0.1:${srv.address().port}`;
  const send = async (url, token, { body, file, files } = {}) => {
    let init;
    if (file || files) {
      const fd = new FormData();
      if (body !== undefined) fd.append('body', body);
      for (const f of files || [file]) fd.append('photo', new Blob([f.data], { type: f.type }), f.name || 'p.png');
      init = { method: 'POST', body: fd };
    } else init = { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ body }) };
    init.headers = { ...(init.headers || {}), Authorization: `Bearer ${token}` };
    const r = await fetch(base + url, init);
    let j = null; try { j = await r.json(); } catch (e) { /* not json */ }
    return { status: r.status, json: j };
  };
  const CLIENT = '/api/client/bookings/EBU-PHOTO1/messages';
  const WORKER = `/api/worker/jobs/${open.insertedId}/messages`;
  const photo = { data: PNG, type: 'image/png' };

  console.log('\ncheck-chat-photos — EBUCHAT photos\n');
  try {
    // 1. Text
    let r = await send(CLIENT, ADA, { body: 'Hello' });
    check(r.status === 201 && r.json.data.body === 'Hello' && r.json.data.image === null,
      '1. text still sends as JSON, with no image', `text send gave ${r.status} ${JSON.stringify(r.json)}`);

    // 2. A photo with a caption
    r = await send(CLIENT, ADA, { body: 'The socket', file: photo });
    const m = r.json && r.json.data;
    const stored = STORED[STORED.length - 1];
    check(r.status === 201 && STORED.length === 1 && stored.opts.maxEdge === 1280 && stored.opts.resourceType === 'image',
      '2. the photo is uploaded as an image, at most 1280px', `upload ${r.status}, stored ${JSON.stringify(stored && stored.opts)}`);
    check(m && m.image && /w_640,c_limit,f_auto,q_auto/.test(m.image.thumb) && /w_1280,c_limit,f_auto,q_auto/.test(m.image.url) && m.body === 'The socket',
      '   the reply carries a thumb (640) and a full view (1280), WebP/AVIF where taken', `view ${JSON.stringify(m)}`);
    const doc = await JobMessage.findById(m && m.id).lean();
    check(doc && doc.image && doc.image.url && !doc.image.data && Object.keys(doc.image).every((k) => ['url', 'publicId', 'width', 'height'].includes(k)),
      '   the database keeps the link and the size, not the picture', `stored doc ${JSON.stringify(doc && doc.image)}`);

    // 3. Photo alone, and nothing
    r = await send(CLIENT, ADA, { file: photo });
    check(r.status === 201 && r.json.data.body === '' && r.json.data.image, '3. a photo with no caption is a message', `photo-only gave ${r.status}`);
    r = await send(CLIENT, ADA, { body: '   ' });
    check(r.status === 400, '   and nothing at all is refused', `empty gave ${r.status}`);

    // 4. Not a photo, too big, two at once
    const before = STORED.length;
    r = await send(CLIENT, ADA, { file: { data: Buffer.from('%PDF-1.4'), type: 'application/pdf', name: 'x.pdf' } });
    const pdf = r.status;
    r = await send(CLIENT, ADA, { file: { data: Buffer.alloc(10 * 1024 * 1024 + 10, 1), type: 'image/jpeg', name: 'big.jpg' } });
    const big = r.status;
    r = await send(CLIENT, ADA, { files: [photo, photo] });
    const two = r.status;
    check(pdf === 415 && big === 413 && two === 413 && STORED.length === before,
      '4. a PDF (415), a photo over 10MB (413) and two at once (413) are refused, nothing uploaded',
      `pdf ${pdf}, big ${big}, two ${two}, uploads ${STORED.length - before}`);

    // 5. Somebody else's booking
    const b5 = STORED.length;
    r = await send(CLIENT, BOLA, { body: 'hi', file: photo });
    check(r.status === 404 && STORED.length === b5, '5. a photo to somebody else\'s booking: 404, and NOTHING reaches Cloudinary',
      `stranger got ${r.status}, uploads ${STORED.length - b5}`);

    // 6. Closed thread
    const b6 = STORED.length;
    r = await send('/api/client/bookings/EBU-SHUT01/messages', ADA, { file: photo });
    check(r.status === 409 && STORED.length === b6, '6. a closed thread refuses before any upload', `closed got ${r.status}, uploads ${STORED.length - b6}`);

    // 7. No Cloudinary
    CLOUD_ON = false;
    const n7 = await JobMessage.countDocuments();
    r = await send(CLIENT, ADA, { file: photo });
    const t7 = await send(CLIENT, ADA, { body: 'Text still works' });
    CLOUD_ON = true;
    check(r.status === 503 && t7.status === 201 && (await JobMessage.countDocuments()) === n7 + 1,
      '7. without Cloudinary a photo is a plain 503, text still sends, nothing half-stored', `photo ${r.status}, text ${t7.status}`);

    // 8. Worker, and the inbox row
    r = await send(WORKER, W, { file: photo });
    check(r.status === 201 && r.json.data.image && r.json.data.from === 'worker', '8. the worker sends a photo too', `worker photo ${r.status} ${JSON.stringify(r.json)}`);
    const inbox = await (await fetch(`${base}/api/client/conversations`, { headers: { Authorization: `Bearer ${ADA}` } })).json();
    const row = (inbox.data || []).find((c) => c.code === 'EBU-PHOTO1');
    check(row && row.lastMessage && row.lastMessage.photo === true && row.lastMessage.from === 'worker',
      '   and the client\'s inbox row says the last message was a photo', `row ${JSON.stringify(row && row.lastMessage)}`);

    // 9. Bookings with no code (the field is optional): the client opens a
    //    thread BY code, so two of these were two rows with the same empty id,
    //    the "unique key" error the app showed on opening EBUCHAT.
    await db.collection('contactinquiries').insertMany([
      book(undefined, { trackingCode: undefined }), book(undefined, { trackingCode: undefined }),
    ].map((b) => { delete b.trackingCode; return b; }));
    const again = await (await fetch(`${base}/api/client/conversations`, { headers: { Authorization: `Bearer ${ADA}` } })).json();
    const ids = (again.data || []).map((c) => c.id);
    check(ids.length > 0 && ids.every(Boolean) && new Set(ids).size === ids.length,
      '9. the client inbox lists no booking without a code: every row has its own id', `client ids ${JSON.stringify(ids)}`);
    const wIn = await (await fetch(`${base}/api/worker/conversations`, { headers: { Authorization: `Bearer ${W}` } })).json();
    const wIds = (wIn.data || []).map((c) => c.id);
    check(wIds.length === 4 && new Set(wIds).size === 4,
      '   and the worker still sees them, addressed by job id', `worker ids ${JSON.stringify(wIds)}`);
  } finally {
    srv.close();
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  }
  console.log(problems.length ? `\n${problems.length} problem(s).` : '\nAll EBUCHAT photo checks passed.');
  process.exit(problems.length ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
