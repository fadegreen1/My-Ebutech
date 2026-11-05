// utils/email.js
// Email sending utility using Nodemailer.
//
// Every template shares one visual language, the product's own (see "THE
// DESIGN, ONE PLACE" below): no rules, space and soft wells, one button, gold
// only for money owed, a few words. scripts/render-emails.js renders all of
// them; scripts/check-emails.js holds them to the rules.

const nodemailer = require('nodemailer');
const logger = require('./logger');
const siteConfig = require('./siteConfig');

// ── Email delivery ─────────────────────────────────────────────────────────
// Every template sends through deliver() below. It supports two transports:
//
//  1. SMTP (default) — Nodemailer to EMAIL_HOST. Fails fast with explicit
//     timeouts, and if the connection itself can't be made on the primary port
//     (the "connect ETIMEDOUT ...:587" symptom — a firewall/ISP blocking
//     outbound SMTP, common in Nigeria and on office/campus Wi-Fi) it
//     automatically retries once on port 465 (SSL).
//
//  2. HTTP API (EMAIL_PROVIDER=brevo + BREVO_API_KEY) — sends over HTTPS:443,
//     which is essentially never blocked. This is the reliable fix when SMTP
//     ports are blocked. (Brevo has a free tier and works well from Nigeria.)

const SMTP_TIMEOUTS = { connectionTimeout: 15000, greetingTimeout: 10000, socketTimeout: 25000 };

function smtpAuth() {
  return {
    user: (process.env.EMAIL_USER || '').trim(),
    // Gmail shows App Passwords as "abcd efgh ijkl mnop" (with spaces). Pasted
    // verbatim, Gmail rejects the login — strip whitespace so it still works.
    pass: (process.env.EMAIL_PASS || '').replace(/\s+/g, ''),
  };
}

function buildTransport(port) {
  return nodemailer.createTransport({
    host: process.env.EMAIL_HOST,
    port,
    secure: port === 465,
    auth: smtpAuth(),
    family: 4, // skip broken IPv6 paths that add a full timeout before IPv4
    ...SMTP_TIMEOUTS,
  });
}

function isConnError(err) {
  if (!err) return false;
  const codes = ['ETIMEDOUT', 'ECONNREFUSED', 'ESOCKET', 'ECONNRESET', 'EHOSTUNREACH', 'ENETUNREACH', 'EAI_AGAIN', 'EDNS'];
  return codes.includes(err.code) || /ETIMEDOUT|ECONNREFUSED|ESOCKET|tim|connect/i.test(err.message || '');
}

// Parse EMAIL_FROM ("EBUTECH <no-reply@x.com>" or "no-reply@x.com") for the HTTP API.
function parseSender() {
  const raw = (process.env.EMAIL_FROM || process.env.EMAIL_USER || '').trim();
  const m = raw.match(/^"?([^"<]*?)"?\s*<([^>]+)>$/);
  if (m) return { name: (m[1] || 'EBUTECH').trim(), email: m[2].trim() };
  return { name: 'EBUTECH', email: raw };
}

async function sendViaBrevo(mail) {
  if (typeof fetch !== 'function') {
    throw new Error('The Brevo email provider needs Node 18+ (global fetch). Please upgrade Node, or use SMTP.');
  }
  const body = {
    sender: parseSender(),
    to: [{ email: mail.to }],
    subject: mail.subject,
    htmlContent: mail.html,
    textContent: mail.text,
  };
  if (mail.replyTo) body.replyTo = { email: mail.replyTo };

  const res = await fetch('https://api.brevo.com/v3/smtp/email', {
    method: 'POST',
    headers: { 'api-key': process.env.BREVO_API_KEY, 'Content-Type': 'application/json', accept: 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const detail = await res.text().catch(() => '');
    throw new Error(`Brevo API responded ${res.status}: ${detail.slice(0, 300)}`);
  }
  return res.json().catch(() => ({}));
}

async function sendViaSmtp(mail) {
  const primaryPort = parseInt(process.env.EMAIL_PORT, 10) || 587;
  try {
    return await buildTransport(primaryPort).sendMail(mail);
  } catch (err) {
    if (isConnError(err) && primaryPort !== 465) {
      logger.warn(`SMTP connect on port ${primaryPort} failed (${err.code || err.message}). Retrying on 465 (SSL)…`);
      try {
        return await buildTransport(465).sendMail(mail);
      } catch (err2) {
        throw new Error(
          `Could not reach the mail server on port ${primaryPort} or 465 (${err2.code || err2.message}). ` +
          `Your network is almost certainly blocking outbound SMTP. Fix: set EMAIL_PROVIDER=brevo and BREVO_API_KEY ` +
          `(sends over HTTPS, never blocked), or run the server on a network/host that allows SMTP.`
        );
      }
    }
    throw err;
  }
}

// True when email can be sent — SMTP configured, or Brevo configured. Controllers
// gate their fire-and-forget sends on this so switching providers "just works".
function emailEnabled() {
  const provider = (process.env.EMAIL_PROVIDER || 'smtp').toLowerCase();
  if (provider === 'brevo') return !!process.env.BREVO_API_KEY;
  return !!(process.env.EMAIL_HOST && process.env.EMAIL_USER);
}

// Single delivery entry point used by every template below.
async function deliver(mail) {
  const provider = (process.env.EMAIL_PROVIDER || 'smtp').toLowerCase();
  if (provider === 'brevo') {
    if (!process.env.BREVO_API_KEY) throw new Error('EMAIL_PROVIDER=brevo but BREVO_API_KEY is not set.');
    return sendViaBrevo(mail);
  }
  return sendViaSmtp(mail);
}

/**
 * Optional startup connectivity check. Returns { ok, detail } without throwing,
 * so the server can log a clear warning at boot if email can't be delivered.
 */
async function verifyEmailTransport() {
  const provider = (process.env.EMAIL_PROVIDER || 'smtp').toLowerCase();
  if (provider === 'brevo') {
    return process.env.BREVO_API_KEY
      ? { ok: true, detail: 'Brevo HTTP API configured' }
      : { ok: false, detail: 'EMAIL_PROVIDER=brevo but BREVO_API_KEY missing' };
  }
  const primaryPort = parseInt(process.env.EMAIL_PORT, 10) || 587;
  try {
    await buildTransport(primaryPort).verify();
    return { ok: true, detail: `SMTP reachable on ${process.env.EMAIL_HOST}:${primaryPort}` };
  } catch (err) {
    if (isConnError(err) && primaryPort !== 465) {
      try { await buildTransport(465).verify(); return { ok: true, detail: `SMTP reachable on ${process.env.EMAIL_HOST}:465` }; }
      catch (e2) { return { ok: false, detail: `SMTP unreachable on ${primaryPort} & 465: ${e2.code || e2.message}` }; }
    }
    return { ok: false, detail: `${err.code || err.message}` };
  }
}

/* ══════════════════════════════════════════════════════════════════════
   THE DESIGN, ONE PLACE
   ══════════════════════════════════════════════════════════════════════
   Every email is the product's own language, not a generic newsletter:

     * NO RULES. No hairline under a header, no line under every fact, no
       line above the footer. The owner asked for this on every screen and an
       inbox is a screen. Space and a soft well do the grouping.
     * The emblem sits on a dark rounded tile, like the app icon, rather than
       on a full-width band.
     * Facts stack, label over value, so a long address or a list of items
       reads on a phone without a cramped two-column table.
     * One button. Gold only for what is OWED (a bill, a request, a charge);
       everything else is the dark pill.
     * Short: an eyebrow, a title, one line, the facts, the button. A
       paragraph covering every case is how these got long.
     * Light only. Dark-mode mail clients invert colours unpredictably, so the
       card asks to be left alone (color-scheme: light only).

   Copy rules the check holds (scripts/check-emails.js): no em dash, no
   "on site" / "arrive" words on an online job, the only links are EBUTECH's
   own (never a payment provider's), and no "reply to this email" where a
   reply may land nowhere.

   SECURITY. Free text (a worker's item list and reason, a client's name and
   message) goes into HTML, so it goes through `safe()`. Some of it arrives
   already escaped by the validators (`name`, `message`), so `safe()` decodes
   first and escapes once: correct for both, never `&amp;amp;`. */

const SUPPORT_EMAIL = siteConfig.SUPPORT.email;
const SUPPORT_PHONE_TEL = siteConfig.SUPPORT.phone;
const SUPPORT_PHONE = (() => {
  const d = String(SUPPORT_PHONE_TEL).replace(/\D/g, '');
  return d.length === 13 && d.startsWith('234') ? `+234 ${d.slice(3, 6)} ${d.slice(6, 9)} ${d.slice(9)}` : SUPPORT_PHONE_TEL;
})();
const supportUrl = () => siteConfig.url(siteConfig.LINKS.support);

const FONT_STACK =
  "-apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Segoe UI', Roboto, Helvetica, Arial, sans-serif";

/* The light palette of the app (src/tokens.ts), for a white card. `goldInk`
   is the deep gold the light theme uses for type (the real gold on white is
   1.6:1); `gold` is the fill behind dark text, as on a button. */
const C = {
  page: '#f2f1ec',
  card: '#ffffff',
  ink: '#16171c',
  soft: '#55575e',
  faint: '#8a8c93',
  well: '#f4f3ef',
  gold: '#F2CB57',
  onGold: '#1a1407',
  goldInk: '#8a6410',
  tile: '#0b0c0f',
};

function decode(v) {
  return String(v == null ? '' : v)
    .replace(/&#x27;|&#39;/g, "'").replace(/&quot;/g, '"').replace(/&#x2F;|&#x2f;/g, '/')
    .replace(/&#x60;|&#96;/g, '`').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
}
/** Escape once, whether or not the value was escaped before it got here. */
const safe = (v) => decode(v)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
/** The old name, kept for the few call sites that read better with it. */
const esc = safe;
/** For the plain-text part: the words, unescaped. */
const plain = (v) => decode(v);
const firstOf = (name) => plain(name).trim().split(/\s+/)[0] || '';
const naira = (n) => '₦' + Number(n || 0).toLocaleString('en-NG');
/* NIGERIAN TIME, whatever the server's clock: Render runs on UTC, so a
   receipt said 14:02 for a payment made at 15:02 in Owerri. */
const TZ = 'Africa/Lagos';
const dateLine = (d) => (d ? new Date(d).toLocaleDateString('en-NG', { day: 'numeric', month: 'short', year: 'numeric', timeZone: TZ }) : '');
const timeLine = (d) => new Date(d || Date.now()).toLocaleString('en-NG', { dateStyle: 'medium', timeStyle: 'short', timeZone: TZ });
/** "a electrician" was in an applicant's inbox. */
const withArticle = (word) => `${/^[aeiou]/i.test(String(word || '')) ? 'an' : 'a'} ${word}`;
const telLink = (phone) => {
  const p = plain(phone);
  return p ? `<a href="tel:${safe(p.replace(/[^\d+]/g, ''))}" style="color:${C.ink};text-decoration:none;">${safe(p)}</a>` : '';
};
const mailLink = (addr) => (addr ? `<a href="mailto:${safe(addr)}" style="color:${C.ink};text-decoration:none;">${safe(addr)}</a>` : '');

function logoSrc() {
  return siteConfig.canonicalOrigin() + '/images/logo36.png';
}

const F = `font-family:${FONT_STACK};`;

function eyebrow(text, tone) {
  const color = tone === 'gold' ? C.goldInk : C.faint;
  return `<p style="margin:0 0 8px;font-size:12px;font-weight:700;color:${color};text-transform:uppercase;letter-spacing:0.7px;${F}">${text}</p>`;
}
function title(text) {
  return `<h1 style="margin:0 0 10px;font-size:25px;line-height:1.22;font-weight:800;color:${C.ink};letter-spacing:-0.4px;${F}">${text}</h1>`;
}
function lead(html) {
  return html ? `<p style="margin:0 0 22px;font-size:15.5px;line-height:1.6;color:${C.soft};${F}">${html}</p>` : '';
}
function small(html, top = 18) {
  return html ? `<p style="margin:${top}px 0 0;font-size:13px;line-height:1.6;color:${C.soft};${F}">${html}</p>` : '';
}
/** A soft rounded well; the grouping that replaces every rule. */
function well(inner, pad = '6px 20px') {
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 14px;">
    <tr><td bgcolor="${C.well}" style="background:${C.well};border-radius:16px;padding:${pad};">${inner}</td></tr>
  </table>`;
}
/** Label over value, rows separated by space. Falsy values drop out. */
function facts(rows) {
  const kept = rows.filter((r) => r && r[1] !== undefined && r[1] !== null && r[1] !== '');
  if (!kept.length) return '';
  return well(kept.map(([label, value]) => `
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr><td style="padding:12px 0;">
      <p style="margin:0 0 3px;font-size:12.5px;color:${C.soft};${F}">${label}</p>
      <p style="margin:0;font-size:15px;line-height:1.5;font-weight:600;color:${C.ink};${F}">${value}</p>
    </td></tr></table>`).join(''));
}
/** A numbered list as a fact's value: a checklist, not a vague blob. */
function list(items) {
  return items.map((t, i) => `<span style="color:${C.soft};font-weight:500;">${i + 1}.</span> ${t}`).join('<br/>');
}
/** The figure the email is about: an amount owed, a payout. */
function figure(label, value, owed) {
  return `<p style="margin:0 0 2px;font-size:12.5px;color:${C.soft};${F}">${label}</p>
    <p style="margin:0 0 20px;font-size:36px;line-height:1.1;font-weight:800;letter-spacing:-0.8px;color:${owed ? C.goldInk : C.ink};${F}">${value}</p>`;
}
/** A code someone types or reads out. */
function codeBlock(label, value, note) {
  /* NEVER WRAPPED: a code read out at a door cannot break across two lines,
     so a longer one gets a smaller size rather than a line break. */
  const n = String(value || '').length;
  const size = n <= 8 ? 32 : n <= 11 ? 26 : 20;
  const track = n <= 8 ? 5 : n <= 11 ? 3 : 1.5;
  return well(`
    <p style="margin:0 0 6px;font-size:12.5px;color:${C.soft};text-align:center;${F}">${label}</p>
    <p style="margin:0;font-size:${size}px;line-height:1.2;font-weight:800;letter-spacing:${track}px;white-space:nowrap;color:${C.ink};text-align:center;${F}">${safe(value)}</p>
    ${note ? `<p style="margin:8px 0 0;font-size:12.5px;color:${C.soft};text-align:center;${F}">${note}</p>` : ''}`, '20px 20px');
}
/** The one button. `gold` only for money owed. */
function button(href, label, gold) {
  if (!href) return '';
  const bg = gold ? C.gold : C.ink;
  const fg = gold ? C.onGold : '#ffffff';
  return `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:22px 0 4px;">
    <tr><td align="center" bgcolor="${bg}" style="border-radius:999px;background:${bg};">
      <a href="${safe(href)}" style="display:inline-block;padding:15px 30px;font-size:15px;font-weight:700;color:${fg};text-decoration:none;border-radius:999px;${F}">${label}</a>
    </td></tr>
  </table>`;
}
function help(what = 'Need help?') {
  return small(`${what} Call <a href="tel:${SUPPORT_PHONE_TEL}" style="color:${C.ink};font-weight:600;text-decoration:none;">${SUPPORT_PHONE}</a> or open <a href="${supportUrl()}" style="color:${C.ink};font-weight:600;">EBUTECH Support</a>.`);
}
const PAY_ONLY = 'This email only ever links to your EBUTECH booking. Pay EBUTECH, never a professional directly, and never in cash.';
const PAY_ONLY_TEXT = 'This email only ever links to your EBUTECH booking. Pay EBUTECH, never a professional directly, and never in cash.';

function emailShell({ preheader = '', bodyHtml, footerNote = '' }) {
  const link = (key, label) => `<a href="${siteConfig.url(siteConfig.LINKS[key])}" style="color:${C.soft};text-decoration:none;${F}">${label}</a>`;
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<meta name="color-scheme" content="light only" />
<meta name="supported-color-schemes" content="light" />
</head>
<body style="margin:0;padding:0;background:${C.page};${F}-webkit-font-smoothing:antialiased;">
  <div style="display:none;max-height:0;overflow:hidden;opacity:0;mso-hide:all;">${safe(preheader)}</div>
  <div style="display:none;max-height:0;overflow:hidden;opacity:0;mso-hide:all;">&#8203;&#8203;&#8203;&#8203;&#8203;&#8203;&#8203;&#8203;&#8203;&#8203;</div>
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:${C.page};">
    <tr><td align="center" style="padding:28px 14px 36px;">
      <table role="presentation" width="560" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:560px;">
        <tr><td bgcolor="${C.card}" style="background:${C.card};border-radius:24px;padding:30px 28px 30px;">
          <table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 26px;">
            <tr><td bgcolor="${C.tile}" style="background:${C.tile};border-radius:14px;width:48px;height:48px;text-align:center;vertical-align:middle;">
              <img src="${logoSrc()}" width="32" height="32" alt="EBUTECH" style="display:inline-block;width:32px;height:32px;border:0;outline:none;vertical-align:middle;" />
            </td></tr>
          </table>
          ${bodyHtml}
        </td></tr>
        <tr><td style="padding:22px 20px 0;text-align:center;">
          ${footerNote ? `<p style="margin:0 0 10px;font-size:12.5px;line-height:1.6;color:${C.soft};${F}">${footerNote}</p>` : ''}
          <p style="margin:0 0 6px;font-size:12px;color:${C.soft};${F}">EBUTECH Global Hub Innovation · ${safe(siteConfig.SUPPORT.address)}</p>
          <p style="margin:0;font-size:12px;color:${C.soft};${F}">${link('contact', 'Help')} &nbsp;·&nbsp; ${link('terms', 'Terms')} &nbsp;·&nbsp; ${link('privacy', 'Privacy')}</p>
        </td></tr>
      </table>
    </td></tr>
  </table>
</body>
</html>`;
}

/** The plain-text part: the same words, one block per line, blanks dropped. */
const txt = (...parts) => parts.filter((p) => p !== null && p !== undefined && p !== false && p !== '').join('\n\n');
const kv = (rows) => rows.filter((r) => r && r[1] !== undefined && r[1] !== null && r[1] !== '').map(([k, v]) => `${k}: ${v}`).join('\n');

/* The account details for a bank transfer, in both halves of an email. With
   Paystack off this is EBUTECH's company account, quoting a description, from
   an account in the client's own name; staff confirm it by hand. */
function manualFacts(m) {
  if (!m || !m.accountNumber) return '';
  return facts([
    ['Bank', safe(m.bankName)],
    ['Account number', `<span style="font-size:18px;letter-spacing:1px;">${safe(m.accountNumber)}</span>`],
    ['Account name', safe(m.accountName)],
    m.narration ? ['Description', `<span style="letter-spacing:0.5px;">${safe(m.narration)}</span>`] : null,
    m.payerName ? ['Send it from an account named', safe(m.payerName)] : null,
  ]) + small('One transfer, the exact amount, from an account in your own name. Then tap <strong>I\'ve sent it</strong> on your booking. We check it by hand and confirm it there.', 0);
}
function manualText(m) {
  if (!m || !m.accountNumber) return '';
  return kv([['Bank', m.bankName], ['Account number', m.accountNumber], ['Account name', m.accountName],
    ['Description', m.narration], ['Send it from an account named', m.payerName]])
    + '\nOne transfer, the exact amount, from an account in your own name. Then tap I\'ve sent it on your booking.';
}
/* Kept for any caller outside this file. */
const manualPayBlock = manualFacts;
const manualPayText = manualText;

/* ══════════════════════════════════════════════════════════════════════
   ADMIN: a booking came in
   ══════════════════════════════════════════════════════════════════════ */
const sendContactFormEmail = async ({
  name, email, phone, serviceLabel, message,
  state, address, propertyType, preferredDate, segment,
  serviceCategoryName, specificServiceName, submittedAt,
  serviceNames = [],
  trackingCode,
  estimate = null,
  portalUrl,
  remote = false,
}) => {
  const allServices = (Array.isArray(serviceNames) && serviceNames.length) ? serviceNames : [specificServiceName].filter(Boolean);
  const multi = allServices.length > 1;
  const category = serviceCategoryName || serviceLabel;
  const SEGMENT = { residential: 'Residential', commercial: 'Commercial', institutions: 'Institutions', general: 'General' };
  const isRemote = remote || !address;
  const where = isRemote ? `Online, client in ${plain(state)}` : `${plain(address)}, ${plain(state)}`;
  const quoted = estimate && estimate.typical
    ? `${naira(estimate.typical)} (${naira(estimate.min)} to ${naira(estimate.max)}${estimate.basis === 'partial' ? ', part priced on the day' : ''}${estimate.excludesMaterials ? ', parts not included' : ''})`
    : null;
  const when = preferredDate ? dateLine(preferredDate) : null;
  const rows = [
    ['Booking', trackingCode ? `<span style="letter-spacing:0.5px;">${safe(trackingCode)}</span>` : null],
    ['Client', safe(name)],
    ['Phone', telLink(phone)],
    ['Email', mailLink(email)],
    ['Where', safe(where)],
    !isRemote ? ['Building', safe(propertyType)] : null,
    [multi ? `Services (${allServices.length})` : 'Service', multi ? list(allServices.map(safe)) : safe(allServices[0] || serviceLabel)],
    ['Category', safe(category)],
    ['Quoted to the client', quoted ? safe(quoted) : null],
    [isRemote ? 'Needed by' : 'Preferred date', when],
    ['Booked from', SEGMENT[segment] || 'General'],
    ['Received', timeLine(submittedAt)],
  ];
  const bodyHtml = eyebrow(isRemote ? 'New online booking' : 'New booking', 'gold')
    + title(`${safe(multi ? `${allServices.length} services` : (allServices[0] || serviceLabel))} for ${safe(firstOf(name))}`)
    + lead('Assign a professional from the admin portal, or let the client choose one.')
    + facts(rows)
    + facts([['What they said', safe(message)]])
    + button(portalUrl, 'Open the admin portal');
  await deliver({
    from: process.env.EMAIL_FROM,
    to: process.env.ADMIN_EMAIL,
    replyTo: email,
    subject: multi
      ? `New Service Request (${allServices.length} services): ${plain(category)}, ${plain(name)}`
      : `New Service Request: ${plain(serviceLabel)}, ${plain(name)}`,
    html: emailShell({ preheader: `${multi ? `${allServices.length} services` : plain(allServices[0] || serviceLabel)} for ${plain(name)}`, bodyHtml }),
    text: txt(`New ${isRemote ? 'online ' : ''}booking${trackingCode ? ` ${trackingCode}` : ''}`,
      kv([['Client', plain(name)], ['Phone', plain(phone)], ['Email', plain(email)], ['Where', where],
        !isRemote ? ['Building', plain(propertyType)] : null,
        [multi ? `Services (${allServices.length})` : 'Service', multi ? allServices.map((n, i) => `${i + 1}. ${plain(n)}`).join(', ') : plain(allServices[0] || serviceLabel)],
        ['Category', plain(category)], ['Quoted to the client', quoted], [isRemote ? 'Needed by' : 'Preferred date', when]]),
      `What they said: ${plain(message)}`, portalUrl ? `Open the admin portal: ${portalUrl}` : ''),
  });
  logger.info(`Admin notification email sent for ${plain(name)} (${email})`);
};

/* ══════════════════════════════════════════════════════════════════════
   CLIENT: booking received
   ══════════════════════════════════════════════════════════════════════ */
const sendClientAutoReply = async ({
  name, email, serviceCategoryName, specificServiceName, serviceLabel,
  serviceNames = [],
  trackingCode, trackUrl,
  remote = false,
}) => {
  const category = serviceCategoryName || (serviceLabel || '').split('›')[0].trim();
  const specific = specificServiceName || (serviceLabel || '').split('›').pop().trim();
  const all = (Array.isArray(serviceNames) && serviceNames.length) ? serviceNames : [specific].filter(Boolean);
  const multi = all.length > 1;
  const line = remote
    ? 'We are matching a verified professional to your online job. You get a start code when they accept.'
    : 'We are matching a verified professional to your job. We will tell you when they accept.';
  const bodyHtml = eyebrow('Booking received')
    + title(`Thank you, ${safe(firstOf(name))}`)
    + lead(line)
    + (trackingCode ? codeBlock('Your booking code', trackingCode) : '')
    + facts([
      [multi ? `${safe(category)}, ${all.length} services` : safe(category), multi ? list(all.map(safe)) : safe(all[0])],
      multi && !remote ? ['How', 'One professional, one visit'] : null,
    ])
    + button(trackUrl, 'Open your booking')
    + help();
  await deliver({
    from: process.env.EMAIL_FROM,
    to: email,
    subject: trackingCode ? `Booking received: ${trackingCode} | EBUTECH` : 'Booking received | EBUTECH',
    html: emailShell({ preheader: line, bodyHtml }),
    text: txt(`Thank you, ${firstOf(name)}.`, line,
      trackingCode ? `Your booking code: ${trackingCode}` : '',
      `${plain(category)}: ${all.map(plain).join(', ')}`,
      trackUrl ? `Open your booking: ${trackUrl}` : '',
      `Need help? Call ${SUPPORT_PHONE} or visit ${supportUrl()}`),
  });
  logger.info(`Client confirmation email sent to ${email}`);
};

/* ══════════════════════════════════════════════════════════════════════
   CLIENT: a professional was assigned
   ══════════════════════════════════════════════════════════════════════ */
const sendClientAssignmentEmail = async ({ name, email, worker, trackUrl, code, remote = false }) => {
  const who = firstOf(worker.name) || 'Your professional';
  const line = remote
    ? 'Work starts when you give them your start code. You get it when they accept.'
    : 'Before work starts, check that the EBUTECH ID they show you matches this one.';
  const bodyHtml = eyebrow('Professional assigned', 'gold')
    + title(`${safe(who)} is your professional`)
    + lead(line)
    + facts([
      ['Name', safe(worker.name)],
      ['Trade', safe(worker.profession)],
      ['Phone', telLink(worker.phone)],
      ['EBUTECH ID', worker.verificationCode ? `<span style="font-size:18px;letter-spacing:1px;">${safe(worker.verificationCode)}</span>` : null],
    ])
    + button(trackUrl, 'Open your booking')
    + small(PAY_ONLY);
  await deliver({
    from: process.env.EMAIL_FROM,
    to: email,
    subject: `Your professional is assigned${code ? `: ${code}` : ''} | EBUTECH`,
    html: emailShell({ preheader: line, bodyHtml }),
    text: txt(`Hello ${firstOf(name)},`, `${plain(worker.name)} is your professional. ${line}`,
      kv([['Name', plain(worker.name)], ['Trade', plain(worker.profession)], ['Phone', plain(worker.phone)], ['EBUTECH ID', worker.verificationCode]]),
      trackUrl ? `Open your booking: ${trackUrl}` : '', PAY_ONLY_TEXT),
  });
  logger.info(`Client assignment email sent to ${email} (worker: ${plain(worker.name)})`);
};

/* ══════════════════════════════════════════════════════════════════════
   WORKER: a job was given to you
   ══════════════════════════════════════════════════════════════════════ */
const sendWorkerAssignmentEmail = async ({ worker, job }) => {
  const names = (Array.isArray(job.serviceNames) && job.serviceNames.length) ? job.serviceNames : [job.specificServiceName].filter(Boolean);
  const multi = names.length > 1;
  const remote = !!job.remote || !job.address;
  const client = firstOf(job.clientName) || 'the client';
  const what = multi ? `${names.length} services` : (names[0] || job.serviceCategoryName || 'A job');
  const where = remote ? `Online, client in ${plain(job.state)}` : `${plain(job.address)}, ${plain(job.state)}`;
  const when = job.preferredDate ? dateLine(job.preferredDate) : null;
  const line = remote
    ? 'Open EBUTECH to accept or decline it. It is done online, so there is no travel.'
    : `Open EBUTECH to accept or decline it, and call ${safe(client)} before you set off.`;
  const bodyHtml = eyebrow(remote ? 'New online job' : 'New job', 'gold')
    + title(`${safe(what)} for ${safe(client)}`)
    + lead(line)
    + facts([
      [multi ? `Services (${names.length})` : 'Service', multi ? list(names.map(safe)) : safe(names[0])],
      ['Category', safe(job.serviceCategoryName)],
      ['Where', safe(where)],
      !remote ? ['Building', safe(job.propertyType)] : null,
      [remote ? 'Needed by' : 'Preferred date', when],
      ['Client', safe(job.clientName)],
      ['Phone', telLink(job.clientPhone)],
    ])
    + facts([['What they said', safe(job.message)]])
    + button(job.portalUrl, 'Open the job')
    + small(`${remote ? 'Your EBUTECH ID' : 'The client may ask to see your EBUTECH ID'}: <strong>${safe(worker.verificationCode)}</strong>. EBUTECH collects every payment, so never take cash or a transfer.`);
  await deliver({
    from: process.env.EMAIL_FROM,
    to: worker.email,
    subject: `${remote ? 'New online job' : 'New job'}: ${plain(what)} | EBUTECH`,
    html: emailShell({ preheader: `${plain(what)} for ${client}`, bodyHtml }),
    text: txt(`New ${remote ? 'online ' : ''}job: ${plain(what)} for ${client}`,
      remote ? 'Open EBUTECH to accept or decline it. It is done online, so there is no travel.'
        : `Open EBUTECH to accept or decline it, and call ${client} before you set off.`,
      kv([[multi ? 'Services' : 'Service', names.map(plain).join(', ')], ['Where', where],
        !remote ? ['Building', plain(job.propertyType)] : null, [remote ? 'Needed by' : 'Preferred date', when],
        ['Client', plain(job.clientName)], ['Phone', plain(job.clientPhone)]]),
      `What they said: ${plain(job.message)}`,
      job.portalUrl ? `Open the job: ${job.portalUrl}` : '',
      `Your EBUTECH ID: ${worker.verificationCode}. EBUTECH collects every payment: never take cash or a transfer.`),
  });
  logger.info(`Worker assignment email sent to ${worker.email} (${plain(worker.name)})`);
};

/* ══════════════════════════════════════════════════════════════════════
   ADMIN: password reset link
   ══════════════════════════════════════════════════════════════════════ */
const sendPasswordResetEmail = async ({ name, email, resetURL }) => {
  const bodyHtml = eyebrow('Admin')
    + title('Reset your password')
    + lead(`Hello ${safe(firstOf(name))}. This link works for 1 hour.`)
    + button(resetURL, 'Reset password')
    + small('Did not ask for this? Ignore this email: your password stays the same.')
    + small(`Or paste this link: <span style="word-break:break-all;">${safe(resetURL)}</span>`, 10);
  await deliver({
    from: process.env.EMAIL_FROM,
    to: email,
    subject: 'EBUTECH Admin: Password Reset Link',
    html: emailShell({ preheader: 'Reset your EBUTECH admin password', bodyHtml }),
    text: txt(`Hello ${firstOf(name)},`, `Reset your password (the link works for 1 hour):\n${resetURL}`, 'If you did not request this, ignore this email.'),
  });
  logger.info(`Password reset email sent to ${email}`);
};

/* ══════════════════════════════════════════════════════════════════════
   APPLICANTS: received, the admin's copy, and each status after
   ══════════════════════════════════════════════════════════════════════ */
const sendApplicationReceivedEmail = async ({ name, email, profession, reference }) => {
  const line = `We have your application${profession ? ` to join EBUTECH as ${withArticle(safe(profession))}` : ''}. We will email you at each step.`;
  const bodyHtml = eyebrow('Application received')
    + title(`Thank you, ${safe(firstOf(name))}`)
    + lead(line)
    + (reference ? codeBlock('Your reference', reference, 'Quote it if you contact us.') : '')
    + small('We may ask for documents or a short interview.');
  await deliver({
    from: process.env.EMAIL_FROM,
    to: email,
    subject: reference ? `We received your application (${reference}) | EBUTECH` : 'We received your application | EBUTECH',
    html: emailShell({ preheader: 'Your EBUTECH application has been received', bodyHtml }),
    text: txt(`Thank you, ${firstOf(name)}.`, line.replace(/<[^>]+>/g, ''), reference ? `Your reference: ${reference}` : '', 'We may ask for documents or a short interview.'),
  });
  logger.info(`Application confirmation email sent to ${email}`);
};

const sendApplicationAdminEmail = async ({ name, profession, years, email, phone, portalUrl, reference }) => {
  const bodyHtml = eyebrow('New application', 'gold')
    + title(`${safe(name)}${profession ? `, ${safe(profession)}` : ''}`)
    + facts([
      ['Reference', reference ? safe(reference) : null],
      ['Experience', years !== undefined && years !== null ? `${safe(years)} year${Number(years) === 1 ? '' : 's'}` : null],
      ['Email', mailLink(email)],
      ['Phone', telLink(phone)],
    ])
    + button(portalUrl, 'Open the admin portal');
  await deliver({
    from: process.env.EMAIL_FROM,
    to: process.env.ADMIN_EMAIL,
    replyTo: email,
    subject: `New Professional Application: ${plain(profession) || 'Applicant'}, ${plain(name)}`,
    html: emailShell({ preheader: `New application from ${plain(name)}`, bodyHtml }),
    text: txt(`New application: ${plain(name)}${profession ? `, ${plain(profession)}` : ''}`,
      kv([['Reference', reference], ['Experience', years != null ? `${years} years` : null], ['Email', email], ['Phone', plain(phone)]]),
      portalUrl ? `Open the admin portal: ${portalUrl}` : ''),
  });
  logger.info(`Application admin notification sent for ${plain(name)} (${email})`);
};

const sendApplicationStatusEmail = async ({ name, email, kind, note }) => {
  const first = safe(firstOf(name));
  const M = {
    screening: { subject: 'Your application is under review | EBUTECH', eyebrow: 'Under review', title: 'We are reviewing your application', body: 'We are checking your details, and we will email you the outcome.' },
    interview: { subject: 'Interview invitation | EBUTECH', eyebrow: 'Next step', title: 'We would like to speak with you', body: 'Someone from EBUTECH will contact you to arrange a time.' },
    approved: { subject: 'Your application has been approved | EBUTECH', eyebrow: 'Approved', title: `Congratulations, ${first}`, body: 'Your application is approved. We will send you the next steps to finish joining.' },
    rejected: { subject: 'Update on your application | EBUTECH', eyebrow: 'Application update', title: 'Thank you for applying', body: 'We cannot take your application forward this time. You are welcome to apply again later.' },
    hired: { subject: 'Welcome to EBUTECH', eyebrow: 'Welcome', title: `Welcome to EBUTECH, ${first}`, body: 'You are part of the EBUTECH professional network. Your sign-in details and first steps follow.' },
    'info-required': { subject: 'Additional documents required | EBUTECH', eyebrow: 'Action needed', title: 'We need a little more', body: 'To continue with your application, please send us:' },
  };
  const m = M[kind] || M.screening;
  const needs = kind === 'info-required' && note;
  const bodyHtml = eyebrow(m.eyebrow, kind === 'info-required' ? 'gold' : null)
    + title(m.title)
    + lead(m.body)
    + (needs ? facts([['What we need', safe(note)]]) + small('Reply to this email with them, and we will carry on.', 0) : '');
  await deliver({
    from: process.env.EMAIL_FROM,
    to: email,
    subject: m.subject,
    html: emailShell({ preheader: plain(m.title), bodyHtml }),
    text: txt(plain(m.title), m.body, needs ? plain(note) : '', needs ? 'Reply to this email with them.' : ''),
  });
  logger.info(`Application status email (${kind}) sent to ${email}`);
};

/* ══════════════════════════════════════════════════════════════════════
   ADMIN: a delivery test, and a new-device sign-in
   ══════════════════════════════════════════════════════════════════════ */
const sendTestEmail = async ({ to }) => {
  const provider = (process.env.EMAIL_PROVIDER || 'smtp').toLowerCase();
  const sent = timeLine();
  const bodyHtml = eyebrow('Test')
    + title('Email delivery is working')
    + lead('This test was sent from the admin dashboard.')
    + facts([['Transport', safe(provider)], ['Sent', sent]]);
  await deliver({
    from: process.env.EMAIL_FROM,
    to,
    subject: 'EBUTECH: Test email',
    html: emailShell({ preheader: 'EBUTECH email delivery test', bodyHtml }),
    text: txt('Email delivery is working.', `Transport: ${provider}. Sent: ${sent}.`),
  });
  logger.info(`Test email sent to ${to} via ${provider}`);
};

const sendNewDeviceLoginEmail = async ({ to, name, device, location, ip, time, evicted }) => {
  const rows = [['Account', safe(name || 'EBUTECH Admin')], ['Device', safe(device || 'Unknown device')],
    ['Location', safe(location || 'Unknown location')], ['IP address', safe(ip || '-')], ['Signed in', safe(time || timeLine())]];
  const bodyHtml = eyebrow('Security', 'gold')
    + title('New sign-in to the admin account')
    + lead(evicted ? 'Every other device was signed out. Only this one is signed in now.' : 'From a device we have not seen before.')
    + facts(rows)
    + small('<strong>Not you?</strong> Change the admin password now, from Settings in the admin dashboard.');
  await deliver({
    from: process.env.EMAIL_FROM,
    to,
    subject: 'Security alert: new sign-in to your EBUTECH admin account',
    html: emailShell({ preheader: `New admin sign-in from ${plain(location) || 'a new device'}`, bodyHtml }),
    text: txt('New sign-in to the EBUTECH admin account.', kv(rows.map(([k, v]) => [k, plain(v)])),
      evicted ? 'Every other device was signed out.' : '', 'Not you? Change the admin password now.'),
  });
  logger.info(`New-device login alert sent to ${to}`);
};

/* ══════════════════════════════════════════════════════════════════════
   WORKER: approved, set your PIN
   ══════════════════════════════════════════════════════════════════════ */
const sendWorkerLoginSetupEmail = async ({ name, email, workerNumber, setupUrl }) => {
  const agreementUrl = siteConfig.url(siteConfig.LINKS.workerAgreement);
  const bodyHtml = eyebrow('You are approved', 'gold')
    + title(`Welcome to EBUTECH, ${safe(firstOf(name) || 'professional')}`)
    + lead('Set your PIN to sign in and start getting jobs near you.')
    + codeBlock('Your Worker Number', workerNumber)
    + button(setupUrl, 'Set your PIN')
    + small('The link works for 7 days. Keep your Worker Number and PIN private: EBUTECH will never ask for your PIN.')
    + small(`Accepting jobs means you agree to the <a href="${agreementUrl}" style="color:${C.ink};font-weight:600;">Worker Agreement</a>: the codes you use, how you are paid, and the conduct we expect.`, 10);
  await deliver({
    from: process.env.EMAIL_FROM,
    to: email,
    subject: 'Your EBUTECH worker profile is ready',
    html: emailShell({ preheader: 'Set your PIN and start getting jobs', bodyHtml, footerNote: 'If you did not apply to EBUTECH, ignore this email.' }),
    text: txt(`Welcome to EBUTECH, ${firstOf(name)}.`, `Your Worker Number: ${workerNumber}`, `Set your PIN: ${setupUrl}`,
      'The link works for 7 days. Keep your Worker Number and PIN private.', `Worker Agreement: ${agreementUrl}`),
  });
  logger.info(`Worker setup email sent to ${email}`);
};

/* ══════════════════════════════════════════════════════════════════════
   CLIENT: on the way. NOT SENT (push only, see utils/clientNotify.js);
   kept so a future channel decision has a template to start from.
   ══════════════════════════════════════════════════════════════════════ */
const sendClientWorkerEnRouteEmail = async ({ name, email, worker, travel }) => {
  const line = travel && travel.line ? travel.line : '';
  const bodyHtml = eyebrow('On the way', 'gold')
    + title(`${safe(firstOf(worker.name))} is on the way`)
    + lead('When they arrive, you get a code to give them.')
    + facts([['Trade', safe(worker.profession)], ['Distance', safe(line)], ['Phone', telLink(worker.phone)], ['EBUTECH ID', safe(worker.verificationCode)]]);
  await deliver({
    from: process.env.EMAIL_FROM,
    to: email,
    subject: 'Your EBUTECH professional is on the way',
    html: emailShell({ preheader: line || 'Your professional is on the way', bodyHtml }),
    text: txt(`Hello ${firstOf(name)},`, `${plain(worker.name)} is on the way.${line ? ` ${line}.` : ''}`, `EBUTECH ID: ${worker.verificationCode || '-'}`),
  });
  logger.info(`En-route email sent to ${email}`);
};

/* ══════════════════════════════════════════════════════════════════════
   CLIENT: the code that starts the work
   ══════════════════════════════════════════════════════════════════════
   One email for both kinds of job, because it is the same code doing the
   same job: proving the CLIENT agreed work could begin. On site somebody is
   at the door, and the QR lets them scan rather than type; remotely nobody
   is coming and there is nothing to scan. */
const sendClientArrivalCodeEmail = async ({ name, email, code, qrUrl, worker, remote }) => {
  const who = safe(firstOf(worker && worker.name) || 'Your professional');
  const id = worker && worker.verificationCode;
  const line = remote
    ? `Give it to ${who} when you are ready for work to begin. It is what starts the job.`
    : `${who} is at your door. Check their EBUTECH ID${id ? ` (${safe(id)})` : ''}, then give them this code or let them scan it.`;
  const bodyHtml = eyebrow(remote ? 'Ready to start' : 'At your door', 'gold')
    + title(remote ? 'Your start code' : `${who} has arrived`)
    + lead(line)
    + codeBlock(remote ? 'Start code' : 'Arrival code', code)
    + (qrUrl && !remote ? `<p style="margin:0 0 6px;text-align:center;"><img src="${safe(qrUrl)}" width="168" height="168" alt="Arrival QR code" style="display:inline-block;border-radius:12px;" /></p>` : '')
    + small(`${remote ? 'Only give it to your assigned professional.' : 'Only give it to the person at your door.'} Your bill comes on your booking when the job is done: never pay anyone directly.`);
  await deliver({
    from: process.env.EMAIL_FROM,
    to: email,
    subject: `Your EBUTECH ${remote ? 'start' : 'arrival'} code: ${code}`,
    html: emailShell({ preheader: `${remote ? 'Start' : 'Arrival'} code: ${code}`, bodyHtml }),
    text: txt(`Hello ${firstOf(name)},`, line.replace(/<[^>]+>/g, '').replace(/&#39;/g, "'"),
      `${remote ? 'Start' : 'Arrival'} code: ${code}`,
      `${remote ? 'Only give it to your assigned professional.' : 'Only give it to the person at your door.'} Your bill comes on your booking when the job is done. Never pay anyone directly.`),
  });
  logger.info(`${remote ? 'Start' : 'Arrival'}-code email sent to ${email}`);
};

/* ══════════════════════════════════════════════════════════════════════
   CLIENT: rate your professional. NOT SENT (the app and the tracker ask;
   see rating_request in utils/clientNotify.js).
   ══════════════════════════════════════════════════════════════════════ */
const sendClientRatingRequest = async ({ name, email, workerName, rateUrl }) => {
  const bodyHtml = eyebrow('Job done')
    + title(`How did it go, ${safe(firstOf(name))}?`)
    + lead(`A rating${workerName ? ` for ${safe(firstOf(workerName))}` : ''} helps us keep quality high.`)
    + button(rateUrl, 'Rate your professional')
    + small(PAY_ONLY);
  await deliver({
    from: process.env.EMAIL_FROM,
    to: email,
    subject: 'How was your EBUTECH service?',
    html: emailShell({ preheader: 'Rate your EBUTECH professional', bodyHtml }),
    text: txt(`How did it go, ${firstOf(name)}?`, `Rate your professional: ${rateUrl}`, PAY_ONLY_TEXT),
  });
  logger.info(`Rating request sent to ${email}`);
};

/* ══════════════════════════════════════════════════════════════════════
   CLIENT: the bill
   ══════════════════════════════════════════════════════════════════════
   NO PAYMENT-PROVIDER LINK, on this or any email. A Paystack checkout in an
   inbox trains people to tap payment links, and a spoofed one is cheap. The
   button opens the booking on EBUTECH's own domain, which hands over the
   real checkout (or, with Paystack off, the company account and I've sent
   it). The rule the email states is then simply true.

   `account` is where a transfer goes: with Paystack on, the job's own
   account (it confirms itself); with Paystack off (`narration` is set),
   EBUTECH's company account, a description, and the client's own name. */
const sendClientPaymentRequestEmail = async ({ name, email, amount, account, narration, payerName, code, trackUrl }) => {
  const due = naira(amount);
  const manual = !!narration;
  const acct = account && account.accountNumber
    ? (manual
      ? manualFacts({ bankName: account.bank, accountNumber: account.accountNumber, accountName: account.accountName, narration, payerName })
      : facts([['Bank', safe(account.bank)], ['Account number', `<span style="font-size:18px;letter-spacing:1px;">${safe(account.accountNumber)}</span>`], ['Account name', safe(account.accountName)]])
        + small('This account is for this job only, so a transfer to it confirms itself.', 0))
    : '';
  const line = manual ? 'Pay EBUTECH by bank transfer from your booking.' : 'Pay on your booking, or by transfer to the account below.';
  const bodyHtml = eyebrow('Your bill', 'gold')
    + title(`Your job is done, ${safe(firstOf(name))}`)
    + figure('To pay', due, true)
    + lead(line)
    + acct
    + button(trackUrl, `Pay ${due}`, true)
    + small(`${code ? `Booking ${safe(code)}. ` : ''}${PAY_ONLY}`);
  await deliver({
    from: process.env.EMAIL_FROM,
    to: email,
    subject: `Your EBUTECH bill: ${due}${code ? ` for ${code}` : ''}`,
    html: emailShell({ preheader: `To pay: ${due}`, bodyHtml }),
    text: txt(`Your job is done, ${firstOf(name)}.`, `To pay: ${due}`, line,
      account && account.accountNumber
        ? (manual ? manualText({ bankName: account.bank, accountNumber: account.accountNumber, accountName: account.accountName, narration, payerName })
          : kv([['Bank', account.bank], ['Account number', account.accountNumber], ['Account name', account.accountName]]))
        : '',
      trackUrl ? `Pay on your booking: ${trackUrl}` : '', `${code ? `Booking ${code}. ` : ''}${PAY_ONLY_TEXT}`),
  });
  logger.info(`Payment request email sent to ${email}`);
};

/* ══════════════════════════════════════════════════════════════════════
   CLIENT: a worker asked for money mid-job (materials, a milestone, ...)
   ══════════════════════════════════════════════════════════════════════
   The itemised list is the point: "1 × 200Ah battery, ₦120,000" is
   something a client can check; "Pay ₦140,000" is a demand. `checkoutUrl` is
   accepted and IGNORED (see the bill above): the button opens the booking,
   whose Payment tab says what, why and how much before the pay step. */
const sendClientWorkPaymentRequestEmail = async ({
  name, email, code, purpose, purposeLabel, purposeHint, amount, reason, items,
  workerName, blocksWork, checkoutUrl, manual, trackUrl, // eslint-disable-line no-unused-vars
}) => {
  const due = naira(amount);
  const who = firstOf(workerName) || 'Your professional';
  const label = purposeLabel || 'Payment';
  const itemsHtml = (items || []).length
    ? list((items || []).map((i) => `${i.qty > 1 ? `${safe(i.qty)} × ` : ''}${safe(i.name)}${Number(i.amount) > 0 ? ` <span style="color:${C.soft};font-weight:500;">${naira(i.amount)}</span>` : ''}`))
    : null;
  const hint = purposeHint ? `${safe(purposeHint)}${blocksWork ? ' Work carries on once it is paid.' : ''}` : (blocksWork ? 'Work carries on once it is paid.' : '');
  const bodyHtml = eyebrow(safe(label), 'gold')
    + title(`${safe(who)} asked for ${due}`)
    + lead(hint)
    + facts([
      ['What for', safe(label)],
      ['Items', itemsHtml],
      ['Why', reason ? safe(reason) : null],
      ['Amount', `<span style="font-size:18px;">${due}</span>`],
    ])
    + manualFacts(manual)
    + button(trackUrl, `Pay ${due}`, true)
    + help('Not what you agreed? Do not pay it.')
    + small(`Booking ${safe(code)}. ${PAY_ONLY}`, 10);
  await deliver({
    from: process.env.EMAIL_FROM,
    to: email,
    subject: `${plain(label)}: ${due} on your EBUTECH booking ${code}`,
    html: emailShell({ preheader: `${plain(label)} on booking ${code}: ${due}`, bodyHtml }),
    text: txt(`Hello ${firstOf(name)},`, `${who} asked for ${due} on booking ${code}. ${plain(purposeHint || '')}`.trim(),
      kv([['What for', plain(label)], ['Why', plain(reason)], ['Amount', due]]),
      (items || []).length ? (items || []).map((i, n) => `${n + 1}. ${i.qty > 1 ? `${i.qty} x ` : ''}${plain(i.name)}${Number(i.amount) > 0 ? `, ${naira(i.amount)}` : ''}`).join('\n') : '',
      manualText(manual),
      trackUrl ? `Pay on your booking: ${trackUrl}` : '',
      `Not what you agreed? Do not pay it. Call ${SUPPORT_PHONE}.`, PAY_ONLY_TEXT),
  });
  logger.info(`Work payment request email sent to ${email} for ${code} (${purpose}, ${due})`);
};

/* ══════════════════════════════════════════════════════════════════════
   CLIENT: the worker asked to change the price, before the work
   ══════════════════════════════════════════════════════════════════════ */
const sendClientPriceAdjustmentEmail = async ({
  name, email, code, amount, reason, workerName, estimateTypical, cap, trackUrl, remote = false,
}) => {
  const add = naira(amount);
  const ceiling = naira(cap || 10000);
  const who = firstOf(workerName) || 'Your professional';
  const total = estimateTypical ? naira(Number(estimateTypical) + Number(amount || 0)) : null;
  const line = remote
    ? 'Work does not start until you answer. Say no and the original price stands.'
    : 'They will not set off until you answer. Say no and the original price stands.';
  const bodyHtml = eyebrow('Your answer is needed', 'gold')
    + title(`${safe(who)} asked to add ${add}`)
    + lead(line)
    + facts([['Their reason', safe(reason)], ['They are asking for', add], ['Expected total if you accept', total]])
    + button(trackUrl, 'Accept or decline')
    + small(`${ceiling} is the most a professional can add to a job, and only once. Anything bigger is repriced by EBUTECH.`)
    + help('Not sure?');
  await deliver({
    from: process.env.EMAIL_FROM,
    to: email,
    subject: `${who} has asked about the price on booking ${code}`,
    html: emailShell({ preheader: `${who} asked to add ${add}. Your answer is needed`, bodyHtml }),
    text: txt(`Hello ${firstOf(name)},`, `${who} asked to add ${add} to booking ${code}.`,
      `Their reason: ${plain(reason)}`, total ? `Expected total if you accept: ${total}` : '', line,
      trackUrl ? `Accept or decline: ${trackUrl}` : '', `${ceiling} is the most a professional can add, and only once.`,
      `Not sure? Call ${SUPPORT_PHONE}.`),
  });
  logger.info(`Price adjustment email sent to ${email} for ${code} (${add})`);
};

/* ══════════════════════════════════════════════════════════════════════
   CLIENT: EBUTECH's answer to a report. A person decided; refunds are
   made by hand, and this says what was decided, never that money moved
   on its own.
   ══════════════════════════════════════════════════════════════════════ */
const sendClientRefundDecisionEmail = async ({
  name, email, code, kindLabel, outcome, amount, note, trackUrl,
}) => {
  const back = amount ? naira(amount) : null;
  const upheld = outcome === 'refund' || outcome === 'upheld';
  const headline = outcome === 'refund' ? `A refund of ${back} is on its way` : upheld ? 'We have sorted this out' : 'We have looked into this';
  const bodyHtml = eyebrow('Your report')
    + title(safe(headline))
    + lead(`${kindLabel ? `You reported: ${safe(kindLabel)}. ` : ''}Someone at EBUTECH looked at your job and what was charged.`)
    + facts([
      ['What we found', note ? safe(note) : null],
      outcome === 'refund' ? ['Your refund', `${back}, to the account you paid from`] : null,
    ])
    + (outcome === 'refund' ? small('Bank transfers usually land within 3 to 5 working days. We will never ask for your bank details to do this.', 0) : '')
    + button(trackUrl, 'Open your booking')
    + help('Still not right?');
  await deliver({
    from: process.env.EMAIL_FROM,
    to: email,
    subject: outcome === 'refund' ? `Refund of ${back} on your EBUTECH booking ${code}` : `We have looked into your report on booking ${code}`,
    html: emailShell({ preheader: `${headline}, booking ${code}`, bodyHtml }),
    text: txt(`Hello ${firstOf(name)},`, `${headline}.`, kindLabel ? `You reported: ${plain(kindLabel)}` : '',
      note ? `What we found: ${plain(note)}` : '',
      outcome === 'refund' ? `${back} is going back to the account you paid from. Bank transfers usually land within 3 to 5 working days. We will never ask for your bank details.` : '',
      `Still not right? Call ${SUPPORT_PHONE}.`),
  });
  logger.info(`Refund decision email sent to ${email} for ${code} (${outcome})`);
};

/* ══════════════════════════════════════════════════════════════════════
   CLIENT: extra work, approved by EBUTECH, on a finished job
   ══════════════════════════════════════════════════════════════════════
   The shape of the scam every client is warned about, so it says three
   things: what the work was, that EBUTECH approved it (the worker did not
   demand it), and pay EBUTECH, never a worker.

   THE ONE EMAIL THAT STILL CARRIES PAYSTACK'S CHECKOUT, and only with
   Paystack on. An approved extra charge (controllers/jobIssueController.js)
   is not shown on the client's booking yet, so this link is the only way to
   pay it by card; taking it out would break a payment that works today.
   It goes when the booking shows these charges (docs/BACKEND-REQUESTS.md).
   Until then this email does not claim to link only to the booking. */
const sendClientAdditionalChargeEmail = async ({
  name, email, amount, serviceName, workerName, code, note, checkoutUrl, manual, trackUrl,
}) => {
  const viaPaystack = !!checkoutUrl && !(manual && manual.accountNumber);
  const due = naira(amount);
  const who = firstOf(workerName) || 'Your professional';
  const bodyHtml = eyebrow('Extra work', 'gold')
    + title(`${due} for extra work`)
    + lead(`${safe(who)} did work that was not on your booking, and EBUTECH approved it. Your first payment is unchanged.`)
    + facts([['Work', safe(serviceName || 'Additional work')], ['What it was', note ? safe(note) : null], ['Amount', `<span style="font-size:18px;">${due}</span>`]])
    + manualFacts(manual)
    + button(viaPaystack ? checkoutUrl : trackUrl, `Pay ${due}`, true)
    + help('Does this not look right?')
    + small(`Booking ${safe(code)}. ${viaPaystack ? 'Pay EBUTECH, never a professional directly, and never in cash.' : PAY_ONLY}`, 10);
  await deliver({
    from: process.env.EMAIL_FROM,
    to: email,
    subject: `Additional ${due} on your EBUTECH booking ${code}`,
    html: emailShell({ preheader: `Extra work on booking ${code}: ${due}`, bodyHtml }),
    text: txt(`Hello ${firstOf(name)},`, `${who} did work on booking ${code} that was not on your booking, and EBUTECH approved it. Your first payment is unchanged.`,
      kv([['Work', plain(serviceName || 'Additional work')], ['What it was', plain(note)], ['Amount', due]]),
      manualText(manual), viaPaystack ? `Pay: ${checkoutUrl}` : (trackUrl ? `Pay on your booking: ${trackUrl}` : ''),
      `Does this not look right? Call ${SUPPORT_PHONE}.`, viaPaystack ? 'Pay EBUTECH, never a professional directly, and never in cash.' : PAY_ONLY_TEXT),
  });
  logger.info(`Additional-charge email sent to ${email} for ${code} (${due})`);
};

/* ══════════════════════════════════════════════════════════════════════
   CLIENT: the receipt. A durable record, so it says what was paid for.
   ══════════════════════════════════════════════════════════════════════ */
const sendClientPaymentReceiptEmail = async ({ name, email, amount, trackUrl, code, serviceName, workerName, paidAt }) => {
  const paid = naira(amount);
  const bodyHtml = eyebrow('Receipt')
    + title(`Thank you, ${safe(firstOf(name))}`)
    + figure('Paid', paid)
    + facts([
      ['Booking', code ? `<span style="letter-spacing:0.5px;">${safe(code)}</span>` : null],
      ['Service', serviceName ? safe(serviceName) : null],
      ['Professional', workerName ? safe(workerName) : null],
      ['Paid on', timeLine(paidAt)],
      ['Paid to', 'EBUTECH Global Hub Innovation'],
    ])
    + button(trackUrl, 'Rate your professional')
    + small('Keep this email as your receipt.');
  await deliver({
    from: process.env.EMAIL_FROM,
    to: email,
    subject: `Receipt: ${paid}${code ? ` for ${code}` : ''} | EBUTECH`,
    html: emailShell({ preheader: `Paid: ${paid}`, bodyHtml }),
    text: txt(`Thank you, ${firstOf(name)}.`, `Paid: ${paid}`,
      kv([['Booking', code], ['Service', plain(serviceName)], ['Professional', plain(workerName)], ['Paid on', timeLine(paidAt)], ['Paid to', 'EBUTECH Global Hub Innovation']]),
      trackUrl ? `Rate your professional: ${trackUrl}` : '', 'Keep this email as your receipt.'),
  });
  logger.info(`Payment receipt email sent to ${email}`);
};

/* ══════════════════════════════════════════════════════════════════════
   STORE: a paid order (the buyer's receipt, and the office's copy)
   ══════════════════════════════════════════════════════════════════════
   Every figure is the ORDER's, copied when it was placed, so this email and
   the order page can never disagree. */
const sendShopOrderPaidEmail = async ({ name, email, order, orderUrl }) => {
  const d = order.delivery || {};
  const lines = (order.items || []).map((l) => `${safe(l.name)}${l.qty > 1 ? ` × ${safe(l.qty)}` : ''} <span style="color:${C.soft};font-weight:500;">${naira(l.lineNaira)}</span>`);
  const deliveryFee = Number(order.deliveryNaira) > 0 ? naira(order.deliveryNaira) : 'Free';
  const to = [d.address, d.state].filter(Boolean).map(plain).join(', ');
  const bodyHtml = eyebrow('Order paid')
    + title(`Thank you, ${safe(firstOf(name))}`)
    + lead(`Order ${safe(order.number)}. We will tell you when it is on its way.`)
    + figure('Total paid', naira(order.totalNaira))
    + facts([['Items', list(lines)], ['Delivery', deliveryFee], ['Delivering to', to ? safe(to) : null]])
    + button(orderUrl, 'See your order');
  await deliver({
    from: process.env.EMAIL_FROM,
    to: email,
    subject: `Order ${order.number} is paid. Thank you for buying from EBUTECH`,
    html: emailShell({ preheader: `Order ${order.number}: ${naira(order.totalNaira)} paid`, bodyHtml }),
    text: txt(`Thank you, ${firstOf(name)}.`, `Order ${order.number} is paid: ${naira(order.totalNaira)}.`,
      (order.items || []).map((l) => `${plain(l.name)} x ${l.qty}: ${naira(l.lineNaira)}`).join('\n'),
      `Delivery: ${deliveryFee}`, to ? `Delivering to ${to}` : '', orderUrl ? `See your order: ${orderUrl}` : ''),
  });
  logger.info(`Shop order receipt sent for ${order.number}`);
};

const sendShopOrderAdminEmail = async ({ order, adminUrl }) => {
  if (!process.env.ADMIN_EMAIL) return;
  const d = order.delivery || {};
  const lines = (order.items || []).map((l) => `${safe(l.name)} × ${safe(l.qty)} <span style="color:${C.soft};font-weight:500;">${naira(l.lineNaira)}</span>`);
  const bodyHtml = eyebrow('New paid order', 'gold')
    + title(`${safe(order.number)}: ${naira(order.totalNaira)}`)
    + lead('Paid and ready to pack.')
    + facts([['Items', list(lines)], ['Deliver to', `${safe(d.name)}, ${telLink(d.phone)}<br/>${safe(d.address)}, ${safe(d.state)}`], ['Note', d.notes ? safe(d.notes) : null]])
    + button(adminUrl, 'Open the dashboard');
  await deliver({
    from: process.env.EMAIL_FROM,
    to: process.env.ADMIN_EMAIL,
    subject: `Store order ${order.number} paid: ${naira(order.totalNaira)}`,
    html: emailShell({ preheader: `${order.number} is paid and needs packing`, bodyHtml }),
    text: txt(`New paid order ${order.number}: ${naira(order.totalNaira)}`,
      (order.items || []).map((l) => `${plain(l.name)} x ${l.qty}: ${naira(l.lineNaira)}`).join('\n'),
      `Deliver to ${plain(d.name)}, ${plain(d.phone)}\n${plain(d.address)}, ${plain(d.state)}${d.notes ? `\n${plain(d.notes)}` : ''}`,
      adminUrl ? `Dashboard: ${adminUrl}` : ''),
  });
  logger.info(`Shop admin alert sent for ${order.number}`);
};

/* ══════════════════════════════════════════════════════════════════════
   ADMIN: Support needs a person
   ══════════════════════════════════════════════════════════════════════ */
const SUPPORT_REASON_WORDS = {
  safety: 'Safety', fraud: 'Possible fraud', refund: 'Refund request', payment_problem: 'Payment problem',
  complaint: 'Complaint', account_access: 'Account access', asked_for_person: 'Asked for a person',
  no_answer: 'The assistant had no answer', long_conversation: 'Long conversation', needs_check: 'Needs a check',
  other: 'Needs a person',
};
const sendSupportAlertEmail = async ({ reason, priority, kind, adminUrl }) => {
  const to = process.env.SUPPORT_EMAIL || process.env.ADMIN_EMAIL;
  if (!to) return;
  const what = SUPPORT_REASON_WORDS[reason] || SUPPORT_REASON_WORDS.other;
  const urgent = priority === 'urgent';
  const who = kind === 'worker' ? 'A professional' : 'A client';
  const bodyHtml = eyebrow(urgent ? 'Urgent' : 'EBUTECH Support', urgent ? 'gold' : null)
    + title(`${who} needs a person`)
    + facts([['Why', what]])
    + lead('Reply from the Support inbox: the conversation and its history are there.')
    + button(adminUrl, 'Open the Support inbox');
  await deliver({
    from: process.env.EMAIL_FROM,
    to,
    subject: `${urgent ? 'URGENT ' : ''}Support: ${what}`,
    html: emailShell({ preheader: `${who} needs a person: ${what}`, bodyHtml }),
    text: txt(`${who} needs a person: ${what}.`, `Reply from the Support inbox${adminUrl ? `: ${adminUrl}` : '.'}`),
  });
};

/* ══════════════════════════════════════════════════════════════════════
   ADMIN: payments need attention, the company account, a settings change
   ══════════════════════════════════════════════════════════════════════ */
const sendPaymentsAlertEmail = async ({ title: heading, lines = [], adminUrl }) => {
  if (!process.env.ADMIN_EMAIL) return;
  const bodyHtml = eyebrow('Payments', 'gold')
    + title(safe(heading))
    + (lines.length ? facts([['What happened', lines.map(safe).join('<br/>')]]) : '')
    + button(adminUrl, 'Open payments review');
  await deliver({
    from: process.env.EMAIL_FROM,
    to: process.env.ADMIN_EMAIL,
    subject: `Payments: ${plain(heading)}`,
    html: emailShell({ preheader: plain(heading), bodyHtml }),
    text: txt(plain(heading), lines.map(plain).join('\n'), adminUrl ? `Review: ${adminUrl}` : ''),
  });
};

const maskNumber = (n) => {
  const d = String(n || '').replace(/\D/g, '');
  return d.length > 4 ? `${'*'.repeat(d.length - 4)}${d.slice(-4)}` : d;
};
const sendPaymentAccountVerifyEmail = async ({ code, link, bankName, accountNumber, accountName, bankVerified, requestedBy, minutes }) => {
  if (!process.env.ADMIN_EMAIL) throw new Error('ADMIN_EMAIL is not set');
  const bodyHtml = eyebrow('Company account', 'gold')
    + title('Is this EBUTECH\'s account?')
    + lead(`${safe(requestedBy || 'An admin')} asked to make this the account clients pay while Paystack is off.`)
    + facts([['Bank', safe(bankName)], ['Account', `ending ${safe(maskNumber(accountNumber))}`], ['Name', safe(accountName)],
      ['Bank check', bankVerified ? 'The bank confirmed the name' : 'The bank could not confirm the name: check it yourself']])
    + codeBlock('Your code', code)
    + button(link, 'Review and confirm')
    + small(`It works for ${safe(minutes)} minutes, for a signed-in main admin only. Did not ask for this? Do nothing: the account is not changed, and someone may have your admin password.`);
  await deliver({
    from: process.env.EMAIL_FROM,
    to: process.env.ADMIN_EMAIL,
    subject: 'Confirm the EBUTECH company account',
    html: emailShell({ preheader: `Your code is ${code}`, bodyHtml }),
    text: txt('Confirm the EBUTECH company account',
      `${plain(requestedBy || 'An admin')} asked to make ${plain(bankName)}, account ending ${maskNumber(accountNumber)}, ${plain(accountName)} the account clients pay while Paystack is off.`,
      `Your code: ${code}`, `Review and confirm: ${link}`, `It works for ${minutes} minutes, for a signed-in main admin only. If you did not ask for this, do nothing.`),
  });
};

const sendPaymentSettingsNoticeEmail = async ({ title: heading, lines = [], adminUrl }) => {
  if (!process.env.ADMIN_EMAIL) return;
  const bodyHtml = eyebrow('Payment settings', 'gold')
    + title(safe(heading))
    + (lines.length ? facts([['What changed', lines.map(safe).join('<br/>')]]) : '')
    + button(adminUrl, 'Open payment settings')
    + small('Not you? Sign in, change it back, then change the admin passwords.');
  await deliver({
    from: process.env.EMAIL_FROM,
    to: process.env.ADMIN_EMAIL,
    subject: `Payments: ${plain(heading)}`,
    html: emailShell({ preheader: plain(heading), bodyHtml }),
    text: txt(plain(heading), lines.map(plain).join('\n'), adminUrl || '', 'If this was not you, sign in and change it back, then change the admin passwords.'),
  });
};

/* ══════════════════════════════════════════════════════════════════════
   WORKER: payouts (the US dollar figure only: rule 3) and the account
   ══════════════════════════════════════════════════════════════════════
   No promise about WHEN it lands: nothing in the payout code makes one, and
   an email is not the place to invent it. */
const sendWorkerPayoutEmail = async ({ name, email, amountUsd, status, portalUrl }) => {
  const usd = '$' + Number(amountUsd || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const isPaid = status === 'paid';
  const line = isPaid ? 'It is on its way to your payout account. Thank you for your work.' : 'We will email you again when it is sent.';
  const bodyHtml = eyebrow(isPaid ? 'Payout sent' : 'Payout on the way', 'gold')
    + title(isPaid ? 'Your payout was sent' : 'Your payout is being processed')
    + figure('Payout', usd, true)
    + lead(line)
    + button(portalUrl, 'See your earnings');
  await deliver({
    from: process.env.EMAIL_FROM,
    to: email,
    subject: isPaid ? `Payout sent: ${usd} | EBUTECH` : `Payout processing: ${usd} | EBUTECH`,
    html: emailShell({ preheader: `${isPaid ? 'Payout sent' : 'Payout on the way'}: ${usd}`, bodyHtml }),
    text: txt(`Hello ${firstOf(name) || 'there'},`, `${isPaid ? 'Your payout was sent' : 'Your payout is being processed'}: ${usd}.`, line,
      portalUrl ? `See your earnings: ${portalUrl}` : ''),
  });
  logger.info(`Payout email (${status}) sent to ${email}: ${usd}`);
};

/* A SECURITY notice, not a receipt. It goes out on every change, the
   worker's own included, because its value is reaching a worker whose
   session somebody else is sitting in. Last four digits only, no amounts. */
const sendPayoutAccountChangedEmail = async ({ name, email, bankName, last4, isChange, holdUntil }) => {
  const verb = isChange ? 'changed' : 'set up';
  const when = holdUntil ? new Date(holdUntil).toLocaleString('en-NG', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: TZ }) : null;
  const bodyHtml = eyebrow('Security', 'gold')
    + title(`Your payout account was ${verb}`)
    + lead(`Hello ${safe(firstOf(name) || 'there')}. Your payouts now go to this account.`)
    + facts([['Account', `${safe(bankName || 'Bank')} ···· ${safe(last4 || '')}`], ['Payouts paused until', when]])
    + small('<strong>Not you?</strong> Contact EBUTECH Support now: someone may be in your account. EBUTECH never asks for your PIN.')
    + help();
  await deliver({
    from: process.env.EMAIL_FROM,
    to: email,
    subject: `Security: your payout account was ${verb} | EBUTECH`,
    html: emailShell({ preheader: `Your EBUTECH payout account was ${verb}`, bodyHtml }),
    text: txt(`Your payout account was ${verb}.`, `Account: ${plain(bankName || 'Bank')} ****${last4 || ''}`,
      when ? `For your protection, payouts are paused until ${when} while this change settles.` : '',
      'IF THIS WAS NOT YOU, CONTACT EBUTECH SUPPORT NOW.', `Call ${SUPPORT_PHONE}. EBUTECH never asks for your PIN.`),
  });
  logger.info(`Payout-account ${verb} notice sent to ${email}`);
};

/* ══════════════════════════════════════════════════════════════════════
   CLIENT: "find my bookings". Only ever to the address on the bookings.
   ══════════════════════════════════════════════════════════════════════ */
const STAGE_WORDS = {
  requested: 'Received', assigned: 'Professional assigned', en_route: 'On the way',
  arrived: 'Arrived', in_progress: 'In progress', completed: 'Completed',
  awaiting_payment: 'Awaiting payment', paid: 'Paid', closed: 'Closed', cancelled: 'Cancelled',
};
const sendClientBookingsList = async ({ email, bookings = [], trackUrl }) => {
  const rows = bookings.map((b) => [
    `<span style="letter-spacing:0.5px;">${safe(b.code)}</span>`,
    `${safe(b.service || 'Service')}${b.createdAt ? ` · ${dateLine(b.createdAt)}` : ''} · <span style="color:${C.goldInk};">${safe(STAGE_WORDS[b.stage] || b.stage || '')}</span>`,
  ]);
  const bodyHtml = eyebrow('Your bookings')
    + title('Your booking codes')
    + lead('The bookings made with this email address.')
    + well(rows.map(([code, meta]) => `
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr><td style="padding:12px 0;">
        <p style="margin:0 0 3px;font-size:16px;font-weight:800;color:${C.ink};${F}">${code}</p>
        <p style="margin:0;font-size:13px;color:${C.soft};${F}">${meta}</p>
      </td></tr></table>`).join(''))
    + button(trackUrl, 'Track a booking')
    + small('Did not ask for this? Ignore it: nothing has changed on your bookings.');
  await deliver({
    from: process.env.EMAIL_FROM,
    to: email,
    subject: 'Your EBUTECH booking codes',
    html: emailShell({ preheader: `${bookings.length} booking${bookings.length === 1 ? '' : 's'} found`, bodyHtml }),
    text: txt('Your EBUTECH bookings:', bookings.map((b) => `${b.code}, ${plain(b.service || 'Service')} (${STAGE_WORDS[b.stage] || b.stage})`).join('\n'),
      trackUrl ? `Track a booking: ${trackUrl}` : '', 'If you did not ask for this, ignore this email.'),
  });
  logger.info(`Bookings-list email sent to ${email} (${bookings.length} bookings)`);
};

/* ══════════════════════════════════════════════════════════════════════
   CODES AND LINKS: verification, PIN, password, EBUPAY PIN, welcome
   ══════════════════════════════════════════════════════════════════════ */
const NEVER_SHARE = 'Never share it with anyone, including anyone who says they are from EBUTECH.';

const sendWorkerEmailVerification = async ({ name, email, code, minutes = 15 }) => {
  const bodyHtml = eyebrow('Professional access')
    + title('Your verification code')
    + lead(`Hello ${safe(firstOf(name) || 'there')}. Enter it in the EBUTECH app to unlock the professional section. It expires in ${minutes} minutes.`)
    + codeBlock('Verification code', code)
    + small(`You still sign in with your Worker Number and PIN. ${NEVER_SHARE} Did not ask for this? Tell EBUTECH Support.`);
  await deliver({
    from: process.env.EMAIL_FROM,
    to: email,
    subject: `${code} is your EBUTECH verification code`,
    html: emailShell({ preheader: `Your code is ${code}`, bodyHtml }),
    text: txt(`Hello ${firstOf(name) || 'there'},`, `Your EBUTECH verification code is ${code}. It expires in ${minutes} minutes.`,
      `You still sign in with your Worker Number and PIN. ${NEVER_SHARE}`),
  });
  logger.info(`Worker email verification sent to ${email}`);
};

const sendWorkerPinChangeCode = async ({ name, email, code, minutes = 10 }) => {
  const bodyHtml = eyebrow('Security')
    + title('Your code to change your PIN')
    + lead(`Hello ${safe(firstOf(name) || 'there')}. Enter it in EBUTECH to set a new PIN. It expires in ${minutes} minutes.`)
    + codeBlock('Code', code)
    + small(`Did not ask to change your PIN? Ignore this email and tell EBUTECH Support. ${NEVER_SHARE}`);
  await deliver({
    from: process.env.EMAIL_FROM,
    to: email,
    subject: `${code} is your code to change your EBUTECH PIN`,
    html: emailShell({ preheader: `Your code is ${code}`, bodyHtml }),
    text: txt(`Hello ${firstOf(name) || 'there'},`, `Your code to change your EBUTECH PIN is ${code}. It expires in ${minutes} minutes.`,
      `If you did not ask for this, tell EBUTECH Support. ${NEVER_SHARE}`),
  });
  logger.info('Worker PIN change code sent');
};

const sendWorkerPinChangedNotice = async ({ name, email }) => {
  const bodyHtml = eyebrow('Security', 'gold')
    + title('Your PIN was changed')
    + lead(`Hello ${safe(firstOf(name) || 'there')}. Every other device was signed out.`)
    + small('<strong>Not you?</strong> Contact EBUTECH Support straight away so we can lock your account.', 0)
    + help();
  await deliver({
    from: process.env.EMAIL_FROM,
    to: email,
    subject: 'Your EBUTECH PIN was changed',
    html: emailShell({ preheader: 'Your PIN was just changed', bodyHtml }),
    text: txt(`Hello ${firstOf(name) || 'there'},`, 'The PIN on your EBUTECH professional account was just changed, and every other device was signed out.',
      `If this was not you, contact EBUTECH Support straight away: ${SUPPORT_PHONE}.`),
  });
  logger.info('Worker PIN changed notice sent');
};

const sendClientPasswordResetCode = async ({ name, email, code, minutes = 15 }) => {
  const bodyHtml = eyebrow('Password reset')
    + title('Your reset code')
    + lead(`Hello ${safe(firstOf(name) || 'there')}. Enter it in EBUTECH to set a new password. It expires in ${minutes} minutes.`)
    + codeBlock('Reset code', code)
    + small(`Did not ask for this? Ignore this email: your password stays the same. ${NEVER_SHARE}`);
  await deliver({
    from: process.env.EMAIL_FROM,
    to: email,
    subject: `${code} is your EBUTECH password reset code`,
    html: emailShell({ preheader: `Your reset code is ${code}`, bodyHtml }),
    text: txt(`Hello ${firstOf(name) || 'there'},`, `Your EBUTECH password reset code is ${code}. It expires in ${minutes} minutes.`,
      `If you did not ask for this, ignore this email. ${NEVER_SHARE}`),
  });
  logger.info(`Client password-reset code sent to ${email}`);
};

const sendClientWalletPinResetEmail = async ({ name, email, resetUrl, minutes = 30 }) => {
  const bodyHtml = eyebrow('EBUPAY')
    + title('Set a new payment PIN')
    + lead(`Hello ${safe(firstOf(name) || 'there')}. The link works once, for ${minutes} minutes.`)
    + button(resetUrl, 'Set a new PIN')
    + small('Your balance is untouched. Did not ask for this? Ignore this email and your current PIN keeps working. EBUTECH will never ask for your PIN.');
  await deliver({
    from: process.env.EMAIL_FROM,
    to: email,
    subject: 'Change your EBUPAY payment PIN',
    html: emailShell({ preheader: 'Set a new EBUPAY PIN', bodyHtml }),
    text: txt(`Hello ${firstOf(name) || 'there'},`, `Set a new EBUPAY payment PIN: ${resetUrl}`,
      `The link works once, for ${minutes} minutes. If you did not ask for this, ignore this email. EBUTECH will never ask for your PIN.`),
  });
  logger.info(`EBUPAY PIN reset link sent to ${email}`);
};

/* NOT SENT: nothing calls it (see utils/clientNotify.js). */
const sendClientWelcomeEmail = async ({ name, email }) => {
  const bodyHtml = eyebrow('Welcome')
    + title(`Welcome to EBUTECH${name ? `, ${safe(firstOf(name))}` : ''}`)
    + lead('Book verified professionals, follow each job, and pay EBUTECH safely in one place.');
  await deliver({
    from: process.env.EMAIL_FROM,
    to: email,
    subject: 'Welcome to EBUTECH',
    html: emailShell({ preheader: 'Your EBUTECH account is ready', bodyHtml }),
    text: txt(`Welcome to EBUTECH${name ? `, ${firstOf(name)}` : ''}.`, 'Book verified professionals, follow each job, and pay EBUTECH safely in one place.'),
  });
  logger.info(`Client welcome email sent to ${email}`);
};

const sendClientEmailVerification = async ({ name, email, code, link, minutes = 30 }) => {
  const bodyHtml = eyebrow('Verify your email')
    + title('Confirm your email')
    + lead(`Hello ${safe(firstOf(name) || 'there')}. Enter this code in EBUTECH, or tap the button. It expires in ${minutes} minutes.`)
    + codeBlock('Verification code', code)
    + button(link, 'Verify my email')
    + small(`Did not create an EBUTECH account? Ignore this email. ${NEVER_SHARE}`);
  await deliver({
    from: process.env.EMAIL_FROM,
    to: email,
    subject: `${code} is your EBUTECH verification code`,
    html: emailShell({ preheader: `Confirm your email. Your code is ${code}`, bodyHtml }),
    text: txt(`Hello ${firstOf(name) || 'there'},`, `Your EBUTECH verification code is ${code}. It expires in ${minutes} minutes.`,
      link ? `Or verify with this link: ${link}` : '', `If you did not create an account, ignore this email. ${NEVER_SHARE}`),
  });
  logger.info(`Client email verification sent to ${email}`);
};

module.exports = {
  sendWorkerEmailVerification,
  sendWorkerPinChangeCode,
  sendWorkerPinChangedNotice,
  sendClientEmailVerification,
  sendClientPasswordResetCode,
  sendClientWalletPinResetEmail,
  sendClientWelcomeEmail,
  sendClientBookingsList,
  sendContactFormEmail,
  sendClientAutoReply,
  sendClientAssignmentEmail,
  sendWorkerAssignmentEmail,
  sendPasswordResetEmail,
  sendApplicationReceivedEmail,
  sendApplicationAdminEmail,
  sendApplicationStatusEmail,
  sendTestEmail,
  sendNewDeviceLoginEmail,
  sendWorkerLoginSetupEmail,
  sendClientWorkerEnRouteEmail,
  sendClientArrivalCodeEmail,
  sendClientRatingRequest,
  sendClientPaymentRequestEmail,
  sendClientPaymentReceiptEmail,
  sendShopOrderPaidEmail,
  sendShopOrderAdminEmail,
  sendSupportAlertEmail,
  sendPaymentsAlertEmail,
  sendPaymentAccountVerifyEmail,
  sendPaymentSettingsNoticeEmail,
  sendWorkerPayoutEmail,
  sendPayoutAccountChangedEmail,
  sendClientAdditionalChargeEmail,
  sendClientWorkPaymentRequestEmail,
  sendClientPriceAdjustmentEmail,
  sendClientRefundDecisionEmail,
  emailEnabled,
  verifyEmailTransport,
  // For scripts/check-emails.js.
  __safe: safe,
  __emailShell: emailShell,
  __manualPayBlock: manualPayBlock,
  __manualPayText: manualPayText,
  __esc: esc,
};
