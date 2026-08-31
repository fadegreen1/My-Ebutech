// Can somebody actually finish the application form?
//
// The bug this exists to prevent: step 7 accepted a live camera capture and
// NOTHING else. getUserMedia is unavailable or blocked in every in-app browser
// (WhatsApp, Facebook, Instagram — where most of this form's traffic arrives),
// on any non-HTTPS origin, on a desktop with no webcam, and permanently for
// anyone who once tapped Deny. In all of those the capture never happened, the
// step never validated, and Next and Submit stayed locked with no route past.
// The form could not be completed at all.
//
// No browser needed: these are properties of the two files, and a regression
// would be someone deleting the fallback rather than it subtly misbehaving.
//
// Run: node scripts/check-apply.js

'use strict';

const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');
const js = fs.readFileSync(path.join(root, 'public/apply.js'), 'utf8');
const ejs = fs.readFileSync(path.join(root, 'views/pages/apply.ejs'), 'utf8');
const css = fs.readFileSync(path.join(root, 'public/style.css'), 'utf8');
const mw = fs.readFileSync(path.join(root, 'middleware/applicationUpload.js'), 'utf8');
const cloud = fs.readFileSync(path.join(root, 'utils/cloudinary.js'), 'utf8');

const errs = [];
const ok = (cond, msg) => { if (!cond) errs.push(msg); };

/* ══ 1. There is a way past the photo step without a camera ═══════════════ */
ok(/id="jwSelfieFile"/.test(ejs), 'No upload input on the photo step — camera is the only way again.');
ok(/accept="image\/\*"/.test(ejs), 'The photo upload does not restrict to images.');
ok(/for="jwSelfieFile"/.test(ejs), 'The photo upload input has no label, so it cannot be clicked.');
ok(/jwSelfieFile'\)/.test(js), 'apply.js never reads the upload input.');
ok(/selfieFile\.addEventListener\('change'/.test(js), 'Nothing handles a chosen photo file.');
ok(/jw-visually-hidden/.test(css), 'The .jw-visually-hidden class is missing — the input would be unreachable.');

// The input must be hidden accessibly, never display:none (which removes it
// from the accessibility tree AND stops the label activating it in some AT).
const vh = css.match(/\.jw-visually-hidden\{([^}]*)\}/);
ok(vh && !/display\s*:\s*none/.test(vh[1]), '.jw-visually-hidden uses display:none — use the clip technique.');

// And the applicant must be told before they press, not after.
ok(/navigator\.mediaDevices[\s\S]{0,400}Upload a photo instead/.test(js),
   'No up-front message when the browser cannot open the camera.');

/* ══ 2. Nothing can leave the submit button spinning ══════════════════════ */
ok(/xhr\.onerror\s*=/.test(js), 'No network-failure handler on submit.');
ok(/xhr\.ontimeout\s*=/.test(js), 'No timeout handler on submit.');
ok(/xhr\.timeout\s*=\s*\d+/.test(js), 'The submit has no timeout — a stuck request spins forever.');
['onload', 'onerror', 'ontimeout'].forEach((h) => {
  const seg = js.split(`xhr.${h}`)[1] || '';
  ok(/restore\(\)/.test(seg.slice(0, 900)), `xhr.${h} never re-enables the button.`);
});
ok(/xhr\.upload\.onprogress/.test(js), 'No upload progress — a long submit looks hung.');

/* ══ 3. Submission is not needlessly slow ═════════════════════════════════ */
ok(!/for\s*\(const f of list\)[\s\S]{0,200}await uploadBuffer/.test(cloud),
   'attachUploads uploads sequentially again — that is minutes of request time.');
ok(/Promise\.all\(batch\.map/.test(cloud), 'attachUploads is not batching uploads in parallel.');
ok(/downscaleImage/.test(js), 'Images are no longer shrunk before upload.');
ok(/shrinkFileInput/.test(js), 'Document images are no longer shrunk before upload.');

const cap = mw.match(/fileSize:\s*(\d+)\s*\*\s*1024\s*\*\s*1024/);
ok(cap && Number(cap[1]) <= 6,
   `Per-file limit is ${cap ? cap[1] : '?'}MB — 13 parts at that size can OOM a 512MB instance.`);

/* ══ 4. The page and the server still agree on the limit ══════════════════ */
const shown = ejs.match(/Up to (\d+)MB each/);
ok(shown && cap && shown[1] === cap[1],
   'The page advertises a different maximum file size from the one the server enforces.');

if (errs.length) {
  console.error('\nAPPLY FORM CHECK FAILED\n');
  errs.forEach((e) => console.error('  ✗ ' + e));
  console.error('');
  process.exit(1);
}
console.log('\nApply form OK — the photo step has a non-camera route, submit always');
console.log('ends in a message, and uploads are shrunk, batched and capped.\n');
