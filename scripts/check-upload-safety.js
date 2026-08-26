// Applicant uploads: can anyone on the internet plant something that runs?
//
// THE CHAIN THIS EXISTS TO KEEP CLOSED — it was open, and it started at a
// public endpoint that needs no login:
//
//   1. POST /api/careers/apply with a part declaring
//      `Content-Type: text/html` and `filename="cv.pdf"`.
//   2. The filter accepted it, because it asked whether the mime OR the
//      extension was allowed. The uploader controls both halves independently,
//      so an OR between them is not a check.
//   3. The stored name took its extension from `originalname`, and the record
//      kept `mimeType: 'text/html'`.
//   4. The admin download route echoed that back as the Content-Type, with an
//      INLINE disposition.
//   5. The document executed on the admin panel's own origin, with the admin's
//      session. The site's CSP allows 'unsafe-inline', so nothing stopped it,
//      and `connect-src 'self'` does not help when the script can simply act as
//      the admin against same-origin admin endpoints.
//
// Three independent layers now have to hold, and this checks all three —
// because rows written before the fix still carry a hostile mimeType, so the
// filter alone would not have closed it.
//
// Static: the dangerous path is the branch a test run never takes.
//
// Run: node scripts/check-upload-safety.js       (no server, no database)

'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const errs = [];
const note = (m) => errs.push(m);

const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8')
  // Comments here quote the very patterns they forbid.
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/^\s*\/\/.*$/gm, '');

/* ══ LAYER 1: the filter demands BOTH the mime and the extension ══════════ */
{
  const src = read('middleware/applicationUpload.js');

  if (/if\s*\(\s*okMime\s*\|\|\s*okExt\s*\)/.test(src)) {
    note('applicationUpload: the filter accepts a file when the mime OR the extension '
       + 'is allowed. Both are chosen by the uploader, so an OR between them lets '
       + 'anything through — this is the original hole.');
  }
  if (!/if\s*\(\s*okMime\s*&&\s*okExt\s*\)/.test(src)) {
    note('applicationUpload: the filter no longer requires BOTH the mime and the '
       + 'extension to be on the allowlist');
  }

  /* ══ LAYER 2: the stored extension comes from the MIME ═══════════════════ */
  // Inside the multer `filename` callback specifically — path.extname is fine
  // elsewhere, and is still used by the filter to read what was claimed.
  const filenameFn = (src.match(/filename:\s*\(req,\s*file,\s*cb\)\s*=>\s*\{[\s\S]*?\},/) || [''])[0];
  if (/path\.extname\(file\.originalname\)/.test(filenameFn)) {
    note('applicationUpload: the STORED filename still takes its extension from '
       + '`originalname` — the uploader gets to choose what lands on disk');
  }
  if (!/MIME_EXT\[file\.mimetype\]/.test(filenameFn)) {
    note('applicationUpload: the stored extension is not derived from the mime type');
  }
}

/* ══ LAYER 3: the download route never echoes the stored mimeType ═════════ */
{
  const src = read('controllers/professionalApplicationController.js');
  const fn = (src.match(/exports\.downloadDocument[\s\S]*?\n\};/) || [''])[0];

  if (!fn) {
    note('downloadDocument not found — this check is measuring nothing');
  } else {
    if (/setHeader\(\s*['"]Content-Type['"]\s*,\s*doc\.mimeType/.test(fn)) {
      note("downloadDocument serves `doc.mimeType` — that string is the applicant's "
         + 'own Content-Type header, from an endpoint that needs no login. Served '
         + 'inline it runs as script on the admin origin. THIS IS THE BUG.');
    }
    if (!/SAFE_TYPES\[storedExt\]/.test(fn)) {
      note('downloadDocument no longer picks its Content-Type from a server-side '
         + 'allowlist keyed on the extension WE chose at write time');
    }
    if (!/application\/octet-stream/.test(fn)) {
      note('downloadDocument has no inert default for a type it cannot identify');
    }
    if (!/canInline/.test(fn)) {
      note('downloadDocument does not force `attachment` for anything that is not a '
         + 'plainly safe inline type — an unknown document should download, not open');
    }
    if (!/Content-Security-Policy/.test(fn)) {
      note('downloadDocument sends no per-response CSP; a served document should get '
         + "default-src 'none' and sandbox so it cannot script even if it slips through");
    }
    if (!/X-Content-Type-Options/.test(fn)) {
      note('downloadDocument does not send nosniff');
    }
    if (!/path\.basename/.test(fn)) {
      note('downloadDocument does not reduce the stored name to a bare filename — '
         + 'path traversal out of the secure directory');
    }
  }
}

/* ══ The secure directory must stay off every static root ═════════════════ */
{
  const app = read('app.js');
  if (/express\.static\([^)]*secure-uploads/.test(app)) {
    note('secure-uploads is passed to express.static — identity documents, selfies '
       + 'and government IDs would be fetchable by URL');
  }
  const mw = read('middleware/applicationUpload.js');
  if (!/secure-uploads/.test(mw)) {
    note('applicationUpload no longer writes to secure-uploads/ — if it moved under '
       + 'public/ or uploads/, every identity document is public');
  }
}

/* ══ And the other two upload paths, which were already right ═════════════ */
for (const f of ['middleware/upload.js', 'middleware/avatarUpload.js']) {
  const src = read(f);
  const filenameFn = (src.match(/filename:\s*\(req,\s*file,\s*cb\)\s*=>\s*\{[\s\S]*?\},/) || [''])[0];
  if (filenameFn && /path\.extname\(file\.originalname\)/.test(filenameFn)) {
    note(`${f}: the stored extension now comes from the uploaded filename`);
  }
  if (!/limits:\s*\{[^}]*fileSize/.test(src)) {
    note(`${f}: no fileSize limit — one request can fill the disk`);
  }
}

console.log(errs.length
  ? '\nISSUES:\n - ' + errs.join('\n - ') + '\n'
  : '\nNO ISSUES — uploads are filtered on both mime and extension, named from the '
    + 'mime, and served with a type this server chose\n');
process.exit(errs.length ? 1 : 0);
