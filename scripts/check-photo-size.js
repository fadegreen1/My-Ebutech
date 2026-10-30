#!/usr/bin/env node
/**
 * check-photo-size.js — is every photo we send a client actually small?
 *
 * WHY THIS EXISTS
 * ---------------
 * Uploads are already reduced on the way in (utils/cloudinary.js), but that
 * cap is 1600px — right for a document photo an admin opens full-screen, and
 * roughly 300KB. An AVATAR is painted at 38–76 CSS pixels. So a chat header, a
 * bookings list and a booking card were each pulling a 300KB image to fill a
 * 42px square, on a Nigerian mobile connection, before anything appeared.
 * Twelve rows of that is several megabytes for a list that fits on one screen,
 * and "the photos are slow to show up" is exactly what it looks like.
 *
 * `avatarUrl()` fixes it by putting a delivery transform in the URL — no
 * re-upload, no migration, the original untouched. A 42px avatar goes from
 * ~300KB to ~5KB.
 *
 * THE FAILURE MODE IS SILENT AND PERMANENT. Add a new endpoint that returns a
 * worker's face, forget the transform, and nothing breaks: the photo appears,
 * eventually, and only somebody on a slow connection ever notices. So this
 * walks the controllers and asserts that every client-facing `photoUrl`
 * reaches the response through the transform.
 *
 * IT FOLLOWS THE ONE INDIRECTION THAT MATTERS. EBUCHAT batches its lookups
 * into a Map and then reads `photos.get(id)` in four places; the transform is
 * applied once, where the Map is built. A checker that only looked at the
 * `photoUrl:` line would report all four as untransformed, which is how a
 * check earns a reputation for crying wolf and gets ignored.
 *
 * Run: node scripts/check-photo-size.js   (pure text + unit — no server)
 */
const fs = require('fs');
const path = require('path');
const { avatarUrl } = require('../utils/cloudinary');

const problems = [];
const R = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

/* ── 1. The transform itself ─────────────────────────────────────────────── */
const REAL = 'https://res.cloudinary.com/ebutech/image/upload/v1712/ebutech/workers/w1.jpg';
const out = avatarUrl(REAL, 96);

if (!/\/image\/upload\/[^/]*w_96[^/]*\//.test(out)) {
  problems.push(`avatarUrl did not size the URL: ${out}`);
}
['c_fill', 'f_auto', 'q_auto', 'g_face'].forEach((t) => {
  if (!out.includes(t)) problems.push(`avatarUrl dropped ${t} — ${out}`);
});
// Twice must be the same as once, or a second pass upscales an already-small
// asset and the fix becomes the bug.
if (avatarUrl(out, 96) !== out) {
  problems.push('avatarUrl is not idempotent — transforms stack on a second pass');
}
// Anything that is not a Cloudinary delivery URL must come back untouched: a
// worker record can carry a URL an admin pasted, and a broken avatar is worse
// than a slow one.
[
  'https://example.com/photo.jpg',
  'data:image/svg+xml;utf8,<svg/>',
  'https://res.cloudinary.com/x/video/upload/v1/a.mp4',
  'https://res.cloudinary.com/x/raw/upload/v1/a.pdf',
].forEach((u) => {
  if (avatarUrl(u, 96) !== u) problems.push(`avatarUrl rewrote a non-image URL: ${u}`);
});
if (avatarUrl('', 96) !== null || avatarUrl(null, 96) !== null) {
  problems.push('avatarUrl should answer null for an absent photo');
}
// The box is clamped: a caller passing a silly size must not produce a
// multi-megabyte "thumbnail" or a 4px one.
if (!avatarUrl(REAL, 99999).includes('w_512') || !avatarUrl(REAL, 1).includes('w_24')) {
  problems.push('avatarUrl does not clamp the requested size');
}

/* ── 2. Every client-facing photo goes through it ────────────────────────── */
const FILES = [
  'controllers/jobMessageController.js',
  'controllers/clientController.js',
  'controllers/contactController.js',
];

FILES.forEach((f) => {
  const src = R(f);

  /* Which local Maps are built THROUGH the transform. EBUCHAT batches its
     lookups, so `photos.get(id)` is transformed if and only if the function
     that built `photos` applied it. */
  const safeMaps = new Set();
  ['workerPhotos', 'clientPhotos'].forEach((fn) => {
    const at = src.indexOf(`function ${fn}(`);
    if (at === -1) return;
    const body = src.slice(at, src.indexOf('\n}', at));
    if (/avatarUrl\(/.test(body)) safeMaps.add(fn);
  });
  // The variable each Map is assigned to.
  const safeVars = new Set();
  [...src.matchAll(/const\s+(\w+)\s*=\s*[^;]*\b(workerPhotos|clientPhotos)\s*\(/g)]
    .forEach((m) => { if (safeMaps.has(m[2])) safeVars.add(m[1]); });

  src.split('\n').forEach((ln, i) => {
    if (!/\bphotoUrl\s*:/.test(ln)) return;
    const t = ln.trim();
    if (t.startsWith('//') || t.startsWith('*')) return;
    if (/avatarUrl\(/.test(t)) return;
    // `photoUrl: null` is the honest answer for a booking with no account
    // behind it — initials, because there is no profile.
    if (/photoUrl:\s*null\s*,?$/.test(t)) return;
    // Read from a Map that was built through the transform.
    if ([...safeVars].some((v) => new RegExp(`\\b${v}\\.get\\(`).test(t))) return;

    problems.push(`${f}:${i + 1} sends a photo untransformed — ${t.slice(0, 76)}`);
  });
});

/* ── 3. The helper is exported, or none of the above can be true ─────────── */
if (!/avatarUrl/.test(R('utils/cloudinary.js').split('module.exports')[1] || '')) {
  problems.push('utils/cloudinary.js does not export avatarUrl');
}

if (problems.length) {
  console.log('\n  PHOTO SIZE PROBLEMS\n');
  console.log('   - ' + problems.join('\n   - ') + '\n');
  process.exit(1);
}
console.log('\n  Photo sizes OK — the delivery transform is correct, idempotent, safe on');
console.log('  non-Cloudinary URLs, clamped, and every client-facing photoUrl in');
console.log(`  ${FILES.length} controllers reaches the response through it.\n`);
