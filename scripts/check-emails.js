#!/usr/bin/env node
/* check-emails.js: every email EBUTECH sends, rendered from the real
 * templates through scripts/render-emails.js, held to the product's rules.
 *
 *   coverage      every sender in utils/email.js has a rendered case
 *   copy          no em dash (subject, page or plain text); nothing a reader
 *                 sees says "undefined", "null" or "NaN"; no "reply to this
 *                 email" where a reply may land nowhere
 *   lines         no rule: no border-top / border-bottom, no <hr>, no 1-3px
 *                 coloured bar (the owner's NO LONG LINES, in an inbox)
 *   links         only EBUTECH's own domain, tel: and mailto:; never a
 *                 payment provider's checkout (a payment link in an inbox is
 *                 what a spoof copies)
 *   online jobs   no doorstep words on a remote case: on site, arrive, your
 *                 door, one visit, set off, heading to
 *   time          dates in Nigerian time, not the server's UTC
 *   escaping      a name typed with quotes, an ampersand and a tag reads
 *                 back as typed, whether or not it arrived already escaped
 *   text part     every email has one
 *
 * Nothing is sent (see render-emails.js). Run: node scripts/check-emails.js
 */
'use strict';
const { CASES, renderAll, visibleText } = require('./render-emails');
const email = require('../utils/email');

let failures = 0;
const ok = (m) => console.log(`  ok    ${m}`);
const bad = (m) => { failures += 1; console.log(`  FAIL  ${m}`); };
const check = (cond, good, why) => (cond ? ok(good) : bad(why));

const DOORSTEP = /\bon[ -]site\b|\barriv(e|ed|al|es|ing)\b|\byour door\b|\bone visit\b|\bset off\b|\bheading to\b/i;

(async () => {
  console.log('\ncheck-emails: every email, rendered and read\n');
  const all = await renderAll();

  // ── coverage ────────────────────────────────────────────────────────────
  const senders = Object.keys(email).filter((k) => /^send[A-Z]/.test(k));
  const covered = new Set(CASES.map((c) => c[1]));
  const missing = senders.filter((s) => !covered.has(s));
  check(!missing.length, `all ${senders.length} senders are rendered (${all.length} cases)`, `no case for: ${missing.join(', ')}`);
  const broken = all.filter((r) => r.error || !r.mail);
  check(!broken.length, 'every case renders and sends', broken.map((r) => `${r.file}: ${r.error || 'nothing sent'}`).join('; '));

  const sent = all.filter((r) => r.mail);
  const each = (label, test) => {
    const offenders = sent.filter((r) => !test(r)).map((r) => r.file);
    check(!offenders.length, label, `${label}: ${offenders.join(', ')}`);
  };

  // ── copy ────────────────────────────────────────────────────────────────
  each('no em dash anywhere a reader looks', (r) => !/—/.test(r.mail.subject + r.visible + (r.mail.text || '')));
  each('nothing says undefined, null or NaN', (r) => !/\bundefined\b|\bnull\b|\bNaN\b/.test(r.mail.subject + '\n' + r.visible + '\n' + (r.mail.text || '')));
  each('no "reply to this email" except where a person asked for documents',
    (r) => r.file === 'w15-application-rejected' || r.args.kind === 'info-required' || !/reply to this email/i.test(r.visible + (r.mail.text || '')));
  each('every email has a plain-text part', (r) => typeof r.mail.text === 'string' && r.mail.text.trim().length > 20);
  each('every email has a subject', (r) => r.mail.subject && r.mail.subject.length > 6);

  // ── lines ───────────────────────────────────────────────────────────────
  each('no rule: no border-top/bottom, no <hr>, no thin coloured bar',
    (r) => !/border-(top|bottom)\s*:/i.test(r.mail.html) && !/<hr\b/i.test(r.mail.html)
      && !/height:\s*[1-3]px;\s*line-height:\s*[1-3]px/i.test(r.mail.html));

  // ── links ───────────────────────────────────────────────────────────────
  const hrefs = (html) => [...html.matchAll(/href="([^"]+)"/g)].map((m) => m[1].replace(/&amp;/g, '&'));
  /* ONE EXEMPTION, by name, with its reason in utils/email.js: an approved
     extra charge is not on the booking yet, so with Paystack on its email
     keeps the checkout (the only card route today), and does not claim to
     link only to the booking. Everything else links to EBUTECH alone. */
  const PAYSTACK_OK = new Set(['c14b-additional-charge-paystack']);
  each('links go only to EBUTECH, tel: or mailto:', (r) => hrefs(r.mail.html).every((h) => /^(tel:|mailto:|https:\/\/www\.ebutechglobal\.com(\/|$|#|\?))/.test(h)
    || (PAYSTACK_OK.has(r.file) && /^https:\/\/checkout\.paystack\.com\//.test(h))));
  each('no payment-provider link, except the one named exemption', (r) => PAYSTACK_OK.has(r.file) || !/paystack\.(com|co)|checkout\./i.test(r.mail.html + (r.mail.text || '')));
  const ex = sent.find((r) => r.file === 'c14b-additional-charge-paystack');
  check(ex && /checkout\.paystack\.com/.test(ex.mail.html) && !/only ever links to your EBUTECH booking/.test(ex.visible),
    'the extra-charge email keeps its card link and makes no claim it cannot keep', 'the extra-charge email lost its Paystack link, or still claims to link only to the booking');

  // ── online jobs ─────────────────────────────────────────────────────────
  const remote = sent.filter((r) => r.args.remote || (r.args.job && r.args.job.remote));
  check(remote.length >= 6, `${remote.length} online-job cases are rendered`, `only ${remote.length} online-job cases`);
  for (const r of remote) {
    const hit = (r.visible + '\n' + r.mail.subject + '\n' + r.mail.text).match(DOORSTEP);
    check(!hit, `${r.file}: no doorstep words`, `${r.file} says "${hit && hit[0]}" on an online job`);
  }
  const onsite = sent.find((r) => r.file === 'c06-arrival-code');
  check(onsite && /door/i.test(onsite.visible), 'the on-site arrival email still talks about the door', 'the arrival email lost its door');

  // ── time ────────────────────────────────────────────────────────────────
  const receipt = sent.find((r) => r.file === 'c15-receipt');
  check(receipt && /15:02/.test(receipt.visible) && !/14:02/.test(receipt.visible),
    'a payment at 14:02 UTC reads 15:02, Nigerian time', `receipt shows: ${(receipt && receipt.visible.match(/\d{1,2}:\d{2}/g) || []).join(', ')}`);

  // ── escaping ────────────────────────────────────────────────────────────
  for (const [label, given] of [['raw', `Ada O'Brien & Sons <b>`], ['already escaped', 'Ada O&#x27;Brien &amp; Sons &lt;b&gt;']]) {
    const [, , args] = CASES.find((c) => c[0] === 'c01-booking-received');
    const SENT = [];
    const realFetch = global.fetch;
    global.fetch = async (u, o) => { SENT.push(JSON.parse(o.body)); return { ok: true, json: async () => ({}) }; };
    await email.sendClientWorkPaymentRequestEmail({ ...CASES.find((c) => c[0] === 'c10-request-paystack')[2], workerName: given, reason: given });
    global.fetch = realFetch;
    const html = SENT[0].htmlContent;
    const seen = visibleText(html);
    check(seen.includes("O'Brien & Sons <b>") && !/&amp;#|&amp;amp;|&amp;lt;/.test(html) && !/Sons <b>/.test(html),
      `a ${label} name with ' & < > reads back exactly as typed`, `${label}: ${seen.split('\n').find((l) => /Brien/.test(l))}`);
    void args;
  }

  console.log(failures ? `\n${failures} problem(s) in what EBUTECH emails.` : '\nok    every email is rendered, short, lined-free and correct for its journey.');
  process.exit(failures ? 1 : 0);
})();
