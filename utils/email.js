// utils/email.js
// Email sending utility using Nodemailer.
//
// All templates share one visual language ("emailShell" below): clean white
// card on a soft gray background, an SF-Pro-style system font stack, no
// emojis, generous spacing. Brand gold is used sparingly as an accent rather
// than as a loud banner color, so the emails read as premium/professional
// rather than promotional.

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

const SUPPORT_EMAIL = process.env.ADMIN_EMAIL || 'ebutechglobalhubinnovation@gmail.com';
const SUPPORT_PHONE = '+234 816 012 5533';
const SUPPORT_PHONE_TEL = '+2348160125533';

// System font stack that renders as each platform's native UI font
// (SF Pro on iOS/macOS Mail, Roboto on Android/Gmail, Segoe UI on Outlook/Windows).
const FONT_STACK =
  "-apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Segoe UI', Roboto, Helvetica, Arial, sans-serif";

const COLOR = {
  bg: '#eef0f3',        // page backdrop behind the card
  card: '#ffffff',
  text: '#1d1d1f',
  textSoft: '#6b7280',
  border: '#e6e7eb',
  gold: '#c8891a',      // warm brand gold — used for accents/links
  goldBg: '#fbf3e3',
  dark: '#1d1d1f',
  header: '#16171c',    // near-black header band the emblem sits on
};

// The real EBUTECH emblem (the gold "E" in the ring, as used in the site nav).
// Emails can only reference absolute URLs, so it's built on the canonical
// origin — the same single source of truth every link resolves through, so a
// domain change carries the logo with it. The emblem is chrome + gold on a
// transparent field, designed to read against dark, which is exactly why the
// header band it sits on is near-black rather than white.
function logoSrc() {
  return siteConfig.canonicalOrigin() + '/images/logo36.png';
}

/**
 * Shared shell every email is built on. One clean, centered 600px card:
 *   • a dark header band carrying the real EBUTECH emblem
 *   • a thin gold rule for brand warmth
 *   • the body HTML, generously spaced
 *   • a quiet footer with support + legal links, built from siteConfig
 *
 * Table-based and fully inline-styled for broad email-client support
 * (Gmail, Apple Mail, Outlook). No external CSS, no web fonts, no gradients
 * that Outlook would drop.
 */
function emailShell({ preheader = '', bodyHtml, footerNote = '' }) {
  const year = new Date().getFullYear();
  const helpUrl = siteConfig.url(siteConfig.LINKS.contact);
  const termsUrl = siteConfig.url(siteConfig.LINKS.terms);
  const privacyUrl = siteConfig.url(siteConfig.LINKS.privacy);
  const footLink = (href, label) =>
    `<a href="${href}" style="color:${COLOR.textSoft};text-decoration:none;font-family:${FONT_STACK};">${label}</a>`;

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<meta name="color-scheme" content="light only" />
<meta name="supported-color-schemes" content="light" />
</head>
<body style="margin:0;padding:0;background:${COLOR.bg};font-family:${FONT_STACK};-webkit-font-smoothing:antialiased;">
  <!-- Preheader (hidden preview text in the inbox list) -->
  <div style="display:none;max-height:0;overflow:hidden;opacity:0;mso-hide:all;">${preheader}</div>
  <div style="display:none;max-height:0;overflow:hidden;opacity:0;mso-hide:all;">&#8203;&#8203;&#8203;&#8203;&#8203;&#8203;&#8203;&#8203;&#8203;&#8203;</div>

  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:${COLOR.bg};">
    <tr>
      <td align="center" style="padding:40px 16px;">
        <table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:600px;background:${COLOR.card};border:1px solid ${COLOR.border};border-radius:16px;overflow:hidden;box-shadow:0 1px 4px rgba(20,20,25,0.06);">

          <!-- Header: real emblem on a dark band -->
          <tr>
            <td bgcolor="${COLOR.header}" style="background:${COLOR.header};padding:30px 40px;text-align:center;">
              <img src="${logoSrc()}" width="46" height="46" alt="EBUTECH" style="display:inline-block;width:46px;height:46px;border:0;outline:none;text-decoration:none;" />
            </td>
          </tr>
          <!-- Gold hairline -->
          <tr><td bgcolor="${COLOR.gold}" style="background:${COLOR.gold};height:3px;line-height:3px;font-size:0;">&nbsp;</td></tr>

          <!-- Body -->
          <tr>
            <td style="padding:40px 44px;">
              ${bodyHtml}
            </td>
          </tr>

          <!-- Footer -->
          <tr>
            <td style="padding:26px 44px 30px;border-top:1px solid ${COLOR.border};text-align:center;">
              ${footerNote ? `<p style="margin:0 0 14px;font-size:12.5px;color:${COLOR.textSoft};line-height:1.6;font-family:${FONT_STACK};">${footerNote}</p>` : ''}
              <p style="margin:0 0 6px;font-size:13px;font-weight:600;color:${COLOR.text};font-family:${FONT_STACK};">EBUTECH Global Hub Innovation</p>
              <p style="margin:0 0 14px;font-size:12px;color:${COLOR.textSoft};line-height:1.6;font-family:${FONT_STACK};">Port Harcourt, Rivers State, Nigeria</p>
              <p style="margin:0 0 14px;font-size:12px;color:${COLOR.textSoft};font-family:${FONT_STACK};">
                ${footLink(helpUrl, 'Help')}
                <span style="color:${COLOR.border};">&nbsp;&middot;&nbsp;</span>
                ${footLink(termsUrl, 'Terms')}
                <span style="color:${COLOR.border};">&nbsp;&middot;&nbsp;</span>
                ${footLink(privacyUrl, 'Privacy')}
              </p>
              <p style="margin:0;font-size:11.5px;color:${COLOR.textSoft};font-family:${FONT_STACK};">
                &copy; ${year} EBUTECH Global Hub Innovation. All rights reserved.
              </p>
            </td>
          </tr>

        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}

/** Solid, high-contrast pill button (bulletproof across clients). */
function emailButton({ href, label }) {
  return `
    <table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:28px auto 4px;">
      <tr>
        <td align="center" bgcolor="${COLOR.dark}" style="border-radius:980px;background:${COLOR.dark};">
          <a href="${href}" style="display:inline-block;padding:14px 34px;font-size:15px;font-weight:600;color:#ffffff;text-decoration:none;border-radius:980px;font-family:${FONT_STACK};">
            ${label}
          </a>
        </td>
      </tr>
    </table>`;
}

/** A single label/value row used in the info cards below */
function infoRow(label, value) {
  return `
    <tr>
      <td style="padding:10px 0;border-bottom:1px solid ${COLOR.border};font-size:13px;color:${COLOR.textSoft};width:150px;vertical-align:top;font-family:${FONT_STACK};">${label}</td>
      <td style="padding:10px 0;border-bottom:1px solid ${COLOR.border};font-size:14px;color:${COLOR.text};font-weight:500;vertical-align:top;font-family:${FONT_STACK};">${value}</td>
    </tr>`;
}

/**
 * The full list of services on a booking, numbered.
 *
 * NUMBERED, not bulleted, and that choice is for the worker: "3 of 3" is a
 * checklist they can work down and a client can agree to, where three bullets
 * read as one vague job. The count is in the label so the size of the job is
 * legible before anybody reads the items.
 *
 * Returns '' for a single-service booking, so the caller renders nothing rather
 * than a one-item list repeating the row above it.
 */
function scopeRow(label, names) {
  const list = Array.isArray(names) ? names.filter(Boolean) : [];
  if (list.length < 2) return '';
  const items = list.map((n, i) => `
    <tr>
      <td style="padding:3px 8px 3px 0;font-size:13px;color:${COLOR.textSoft};width:22px;vertical-align:top;font-family:${FONT_STACK};">${i + 1}.</td>
      <td style="padding:3px 0;font-size:14px;color:${COLOR.text};font-weight:600;vertical-align:top;font-family:${FONT_STACK};">${n}</td>
    </tr>`).join('');
  return `
    <tr>
      <td style="padding:10px 0;border-bottom:1px solid ${COLOR.border};font-size:13px;color:${COLOR.textSoft};width:150px;vertical-align:top;font-family:${FONT_STACK};">${label} (${list.length})</td>
      <td style="padding:10px 0;border-bottom:1px solid ${COLOR.border};vertical-align:top;">
        <table role="presentation" cellpadding="0" cellspacing="0">${items}</table>
      </td>
    </tr>`;
}

function infoCard(rowsHtml) {
  return `
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:20px 0;">
      ${rowsHtml}
    </table>`;
}

/* ══════════════════════════════════════════════════════════════════════
   1. ADMIN NOTIFICATION — sent to EBUTECH when a client submits a request
   ══════════════════════════════════════════════════════════════════════ */
const sendContactFormEmail = async ({
  name, email, phone, serviceLabel, message,
  state, address, propertyType, preferredDate, segment,
  serviceCategoryName, specificServiceName, submittedAt,
  // Every service on the booking, in the order the client ticked them. A
  // homeowner asking for switches, sockets and a rewire is one visit, and an
  // admin quoting for it has to see all three — the old email showed the first
  // and the other two were invisible to everybody.
  serviceNames = [],
  trackingCode,
  /* What EBUTECH quoted this client, snapshotted on the booking. The
     dispatcher needs the figure the client already has in their head, because
     it is the number the worker will be held to on the doorstep. */
  estimate = null,
  portalUrl,
}) => {
  const allServices = (Array.isArray(serviceNames) && serviceNames.length)
    ? serviceNames : [specificServiceName].filter(Boolean);
  const multi = allServices.length > 1;

  const SEGMENT_LABEL = {
    residential: 'Residential',
    commercial: 'Commercial',
    institutions: 'Institutions',
    general: 'General',
  };

  const rows = [
    infoRow('Client Name', name),
    ...(trackingCode ? [infoRow('Booking Ref', trackingCode)] : []),
    infoRow('Booked From', SEGMENT_LABEL[segment] || 'General'),
    infoRow('Phone Number', `<a href="tel:${phone}" style="color:${COLOR.gold};text-decoration:none;">${phone}</a>`),
    infoRow('Email', `<a href="mailto:${email}" style="color:${COLOR.gold};text-decoration:none;">${email}</a>`),
    infoRow('Address', address || 'Remote, delivered online'),
    infoRow('State', state),
    infoRow('Service Category', serviceCategoryName || serviceLabel),
    /* One row when there is one service, a numbered list when there are
       several. The dispatcher's first question is "how big is this", and a
       count in the label answers it before they read a word. */
    multi
      ? scopeRow('Services Booked', allServices)
      : infoRow('Selected Service', allServices[0] || serviceLabel),
    infoRow('Property Type', propertyType || '-'),
    /* WHAT THE CLIENT WAS SHOWN. Not a nicety: the dispatcher assigning this
       needs to know what figure the client already has in their head, because
       it is the number the worker will be held to on the doorstep. Absent on a
       booking with no priced cell, which reads correctly as "we quoted
       nothing" rather than as a missing field. */
    ...(estimate && estimate.typical
      ? [infoRow('Client was quoted',
        `<strong>₦${Number(estimate.typical).toLocaleString('en-NG')}</strong>`
        + ` <span style="color:${COLOR.textSoft};font-size:13px;">`
        + `(₦${Number(estimate.min || 0).toLocaleString('en-NG')}`
        + `–₦${Number(estimate.max || 0).toLocaleString('en-NG')}`
        + `${estimate.basis === 'partial' ? ', part priced on site' : ''}`
        + `${estimate.excludesMaterials ? ', excludes materials' : ''})</span>`)]
      : []),
    infoRow('Preferred Date', preferredDate ? new Date(preferredDate).toDateString() : '-'),
    infoRow('Submission Time', (submittedAt || new Date()).toLocaleString('en-NG', { dateStyle: 'medium', timeStyle: 'short' })),
  ].join('');

  const bodyHtml = `
    <h1 style="margin:0 0 6px;font-size:22px;font-weight:700;color:${COLOR.text};letter-spacing:-0.3px;font-family:${FONT_STACK};">
      New Service Request
    </h1>
    <p style="margin:0 0 4px;font-size:14.5px;color:${COLOR.textSoft};line-height:1.6;font-family:${FONT_STACK};">
      A client has submitted a new service request through the website.
    </p>

    ${infoCard(rows)}

    <div style="background:${COLOR.bg};border-radius:12px;padding:16px 18px;margin:20px 0;">
      <p style="margin:0 0 6px;font-size:12px;font-weight:700;color:${COLOR.textSoft};text-transform:uppercase;letter-spacing:0.6px;font-family:${FONT_STACK};">Job Description</p>
      <p style="margin:0;font-size:14px;color:${COLOR.text};line-height:1.65;font-family:${FONT_STACK};">${message}</p>
    </div>

    <p style="margin:24px 0 0;font-size:14px;color:${COLOR.textSoft};line-height:1.6;text-align:center;font-family:${FONT_STACK};">
      Review this request and assign a verified professional from the admin portal.
    </p>
    <div style="text-align:center;">
      ${emailButton({ href: portalUrl, label: 'Open Admin Portal' })}
    </div>`;

  const html = emailShell({
    preheader: multi
      ? `New ${allServices.length}-service request from ${name}, ${serviceCategoryName || serviceLabel}`
      : `New service request from ${name}, ${serviceLabel}`,
    bodyHtml,
  });

  await deliver({
    from: process.env.EMAIL_FROM,
    to: process.env.ADMIN_EMAIL,
    replyTo: email,
    /* The count is in the SUBJECT on a multi-service booking. An admin triaging
       an inbox on a phone decides what to open from the subject alone, and a
       five-service job is a different decision from a one-service job. */
    subject: multi
      ? `New Service Request (${allServices.length} services): ${serviceCategoryName || serviceLabel}, ${name}`
      : `New Service Request: ${serviceLabel}, ${name}`,
    html,
    text: `New service request\n\nClient Name: ${name}\nBooked From: ${SEGMENT_LABEL[segment] || 'General'}\nPhone: ${phone}\nEmail: ${email}\nAddress: ${address || 'Remote, delivered online'}\nState: ${state}\nService Category: ${serviceCategoryName || serviceLabel}\n${multi ? `Services Booked (${allServices.length}):\n${allServices.map((n, i) => `  ${i + 1}. ${n}`).join('\n')}\n` : `Selected Service: ${allServices[0] || serviceLabel}\n`}Property Type: ${propertyType || '-'}\n${estimate && estimate.typical ? `Client was quoted: \u20a6${Number(estimate.typical).toLocaleString('en-NG')} (\u20a6${Number(estimate.min || 0).toLocaleString('en-NG')}-\u20a6${Number(estimate.max || 0).toLocaleString('en-NG')})\n` : ''}Preferred Date: ${preferredDate || '-'}\nJob Description: ${message}\n\nOpen Admin Portal: ${portalUrl}`,
  });
  logger.info(`Admin notification email sent for ${name} (${email})`);
};

/* ══════════════════════════════════════════════════════════════════════
   2. CLIENT CONFIRMATION — auto-reply sent to the client right after submit
   ══════════════════════════════════════════════════════════════════════ */
const sendClientAutoReply = async ({
  name, email, serviceCategoryName, specificServiceName, serviceLabel,
  // Everything they ticked. Reading their own order back to them is how
  // somebody catches a mis-tap before a worker is standing in their hallway.
  serviceNames = [],
  trackingCode, trackUrl,
}) => {

  const category = serviceCategoryName || (serviceLabel || '').split('›')[0].trim();
  const specific = specificServiceName || (serviceLabel || '').split('›').pop().trim();
  const allServices = (Array.isArray(serviceNames) && serviceNames.length)
    ? serviceNames : [specific].filter(Boolean);
  const multi = allServices.length > 1;

  // Booking reference + a one-tap link to the public status tracker.
  const trackBlock = trackingCode ? `
    <div style="border:1px solid ${COLOR.border};border-radius:12px;padding:18px 20px;margin:0 0 22px;text-align:center;">
      <p style="margin:0 0 6px;font-size:12px;font-weight:700;color:${COLOR.textSoft};text-transform:uppercase;letter-spacing:0.6px;font-family:${FONT_STACK};">Your booking reference</p>
      <p style="margin:0 0 14px;font-size:22px;font-weight:700;color:${COLOR.text};letter-spacing:1px;font-family:${FONT_STACK};">${trackingCode}</p>
      ${trackUrl ? `<a href="${trackUrl}" style="display:inline-block;background:${COLOR.gold};color:#1a1a1a;font-weight:700;font-size:14px;text-decoration:none;padding:11px 22px;border-radius:9px;font-family:${FONT_STACK};">Track your booking</a>` : ''}
    </div>` : '';

  const bodyHtml = `
    <p style="margin:0 0 4px;font-size:13px;font-weight:700;color:${COLOR.gold};text-transform:uppercase;letter-spacing:0.6px;font-family:${FONT_STACK};">
      We've received your request
    </p>
    <h1 style="margin:0 0 18px;font-size:24px;font-weight:700;color:${COLOR.text};letter-spacing:-0.3px;font-family:${FONT_STACK};">
      Hello, ${name}
    </h1>
    <p style="margin:0 0 20px;font-size:15px;color:${COLOR.textSoft};line-height:1.7;font-family:${FONT_STACK};">
      Thank you for reaching out to EBUTECH. We've successfully received your ${multi ? `request for ${allServices.length} services` : 'enquiry'}:
    </p>

    <div style="background:${COLOR.goldBg};border-radius:12px;padding:18px 20px;margin:0 0 22px;${multi ? '' : 'text-align:center;'}">
      ${multi ? `
      <p style="margin:0 0 10px;font-size:12px;font-weight:700;color:${COLOR.textSoft};text-transform:uppercase;letter-spacing:0.6px;font-family:${FONT_STACK};">${category}</p>
      <table role="presentation" cellpadding="0" cellspacing="0" style="width:100%;">
        ${allServices.map((n, i) => `
        <tr>
          <td style="padding:4px 10px 4px 0;font-size:14px;color:${COLOR.gold};font-weight:700;width:22px;vertical-align:top;font-family:${FONT_STACK};">${i + 1}.</td>
          <td style="padding:4px 0;font-size:15px;font-weight:600;color:${COLOR.text};vertical-align:top;font-family:${FONT_STACK};">${n}</td>
        </tr>`).join('')}
      </table>
      <p style="margin:12px 0 0;font-size:13px;color:${COLOR.textSoft};line-height:1.6;font-family:${FONT_STACK};">
        All ${allServices.length} will be handled in one visit by one professional.
      </p>` : `
      <p style="margin:0;font-size:15px;font-weight:600;color:${COLOR.text};font-family:${FONT_STACK};">
        ${category} <span style="color:${COLOR.gold};">&rarr;</span> ${specific}
      </p>`}
    </div>

    <p style="margin:0 0 22px;font-size:15px;color:${COLOR.textSoft};line-height:1.7;font-family:${FONT_STACK};">
      Our team is currently reviewing your request and will assign the most suitable professional shortly.
    </p>

    ${trackBlock}

    <div style="border-top:1px solid ${COLOR.border};padding-top:20px;">
      <p style="margin:0 0 4px;font-size:12px;font-weight:700;color:${COLOR.textSoft};text-transform:uppercase;letter-spacing:0.6px;font-family:${FONT_STACK};">Need immediate assistance?</p>
      <p style="margin:0;font-size:14.5px;color:${COLOR.text};line-height:1.8;font-family:${FONT_STACK};">
        Phone: <a href="tel:${SUPPORT_PHONE_TEL}" style="color:${COLOR.gold};text-decoration:none;">${SUPPORT_PHONE}</a><br/>
        Email: <a href="mailto:${SUPPORT_EMAIL}" style="color:${COLOR.gold};text-decoration:none;">${SUPPORT_EMAIL}</a>
      </p>
    </div>

    <p style="margin:26px 0 0;font-size:15px;color:${COLOR.text};line-height:1.7;font-family:${FONT_STACK};">
      Thank you for choosing EBUTECH.
    </p>
    <p style="margin:16px 0 0;font-size:15px;color:${COLOR.text};font-family:${FONT_STACK};">
      Regards,<br/>The EBUTECH Team
    </p>`;

  const html = emailShell({
    preheader: `We've received your ${specific} request`,
    bodyHtml,
  });

  await deliver({
    from: process.env.EMAIL_FROM,
    to: email,
    subject: `We've received your request | EBUTECH`,
    html,
    text: `Hello, ${name}\n\nThank you for reaching out to EBUTECH. We've successfully received your enquiry for:\n${category} -> ${specific}\n\nOur team is currently reviewing your request and will assign the most suitable professional shortly.\n${trackingCode ? `\nYour booking reference: ${trackingCode}\n${trackUrl ? `Track your booking: ${trackUrl}\n` : ''}` : ''}\nNeed immediate assistance?\nPhone: ${SUPPORT_PHONE}\nEmail: ${SUPPORT_EMAIL}\n\nThank you for choosing EBUTECH.\n\nRegards,\nThe EBUTECH Team`,
  });
  logger.info(`Client confirmation email sent to ${email}`);
};

/* ══════════════════════════════════════════════════════════════════════
   3. CLIENT ASSIGNMENT EMAIL — sent once admin assigns a worker
   ══════════════════════════════════════════════════════════════════════ */
const sendClientAssignmentEmail = async ({ name, email, worker }) => {

  const bodyHtml = `
    <h1 style="margin:0 0 18px;font-size:24px;font-weight:700;color:${COLOR.text};letter-spacing:-0.3px;font-family:${FONT_STACK};">
      Hello, ${name}
    </h1>
    <p style="margin:0 0 26px;font-size:15px;color:${COLOR.textSoft};line-height:1.7;font-family:${FONT_STACK};">
      Your request has been reviewed and one of our professionals has been assigned to assist you.
    </p>

    <div style="background:${COLOR.bg};border-radius:12px;padding:22px 24px;margin:0 0 24px;">
      <p style="margin:0 0 14px;font-size:12px;font-weight:700;color:${COLOR.textSoft};text-transform:uppercase;letter-spacing:0.6px;font-family:${FONT_STACK};">Assigned Professional</p>
      ${infoCard([
        infoRow('Name', worker.name),
        infoRow('Phone Number', `<a href="tel:${worker.phone}" style="color:${COLOR.gold};text-decoration:none;">${worker.phone}</a>`),
        infoRow('Profession', worker.profession),
      ].join(''))}
      <div style="text-align:center;margin-top:18px;">
        <p style="margin:0 0 6px;font-size:12px;font-weight:700;color:${COLOR.textSoft};text-transform:uppercase;letter-spacing:0.6px;font-family:${FONT_STACK};">Verification Code</p>
        <p style="margin:0;font-size:26px;font-weight:800;letter-spacing:2px;color:${COLOR.text};font-family:${FONT_STACK};">${worker.verificationCode}</p>
      </div>
    </div>

    <p style="margin:0 0 20px;font-size:14.5px;color:${COLOR.textSoft};line-height:1.7;font-family:${FONT_STACK};">
      Please verify this code with the technician when they arrive, before allowing work to begin.
    </p>

    <p style="margin:0 0 20px;font-size:15px;color:${COLOR.textSoft};line-height:1.7;font-family:${FONT_STACK};">
      We appreciate your patience.
    </p>

    <p style="margin:26px 0 0;font-size:15px;color:${COLOR.text};line-height:1.7;font-family:${FONT_STACK};">
      Thank you for choosing EBUTECH.
    </p>
    <p style="margin:16px 0 0;font-size:15px;color:${COLOR.text};font-family:${FONT_STACK};">
      Regards,<br/>The EBUTECH Team
    </p>`;

  const html = emailShell({
    preheader: `${worker.name} has been assigned to your request`,
    bodyHtml,
  });

  await deliver({
    from: process.env.EMAIL_FROM,
    to: email,
    subject: `A professional has been assigned to your request | EBUTECH`,
    html,
    text: `Hello, ${name}\n\nYour request has been reviewed and one of our professionals has been assigned to assist you.\n\nAssigned Professional\nName: ${worker.name}\nPhone: ${worker.phone}\nProfession: ${worker.profession}\nVerification Code: ${worker.verificationCode}\n\nPlease verify this code with the technician when they arrive, before allowing work to begin.\n\nThank you for choosing EBUTECH.\n\nRegards,\nThe EBUTECH Team`,
  });
  logger.info(`Client assignment email sent to ${email} (worker: ${worker.name})`);
};

/* ══════════════════════════════════════════════════════════════════════
   4. WORKER ASSIGNMENT EMAIL — sent to the technician being assigned
   ══════════════════════════════════════════════════════════════════════ */
const sendWorkerAssignmentEmail = async ({ worker, job }) => {

  const rows = [
    infoRow('Client Name', job.clientName),
    infoRow('Client Phone', `<a href="tel:${job.clientPhone}" style="color:${COLOR.gold};text-decoration:none;">${job.clientPhone}</a>`),
    infoRow('Client Address', job.address),
    infoRow('State', job.state),
    infoRow('Property Type', job.propertyType || '-'),
    infoRow('Service Category', job.serviceCategoryName),
    /* THE WHOLE SCOPE, NUMBERED, and this is the most important instance of it
       in the product. A worker who arrives expecting to change a switch and is
       asked to rewire a building either refuses in a client's hallway or does
       it for the price of a switch. Both are how EBUTECH loses a worker. */
    (Array.isArray(job.serviceNames) && job.serviceNames.length > 1)
      ? scopeRow('Services To Do', job.serviceNames)
      : infoRow('Service Requested', job.specificServiceName),
    infoRow('Scheduled Date', job.preferredDate ? new Date(job.preferredDate).toDateString() : 'To be confirmed with client'),
    infoRow('Assignment Time', job.assignedAt.toLocaleString('en-NG', { dateStyle: 'medium', timeStyle: 'short' })),
  ].join('');

  const bodyHtml = `
    <h1 style="margin:0 0 18px;font-size:24px;font-weight:700;color:${COLOR.text};letter-spacing:-0.3px;font-family:${FONT_STACK};">
      New Job Assignment
    </h1>
    <p style="margin:0 0 24px;font-size:15px;color:${COLOR.textSoft};line-height:1.7;font-family:${FONT_STACK};">
      Hello ${worker.name}, you've been assigned to a new client job. Please contact the client below to confirm arrival before heading to the location.
    </p>

    <div style="background:${COLOR.bg};border-radius:12px;padding:18px 20px;margin:0 0 22px;">
      <p style="margin:0 0 6px;font-size:12px;font-weight:700;color:${COLOR.textSoft};text-transform:uppercase;letter-spacing:0.6px;font-family:${FONT_STACK};">Job Description</p>
      <p style="margin:0;font-size:14px;color:${COLOR.text};line-height:1.65;font-family:${FONT_STACK};">${job.message}</p>
    </div>

    ${infoCard(rows)}

    <p style="margin:24px 0 0;font-size:14px;color:${COLOR.textSoft};line-height:1.7;font-family:${FONT_STACK};">
      Please represent EBUTECH professionally on-site. Your verification code is <strong style="color:${COLOR.text};">${worker.verificationCode}</strong>. The client may ask for it before work begins.
    </p>`;

  const html = emailShell({
    preheader: (Array.isArray(job.serviceNames) && job.serviceNames.length > 1)
      ? `New job assignment: ${job.serviceNames.length} services for ${job.clientName}`
      : `New job assignment: ${job.specificServiceName} for ${job.clientName}`,
    bodyHtml,
  });

  await deliver({
    from: process.env.EMAIL_FROM,
    to: worker.email,
    subject: `New Job Assignment | EBUTECH`,
    html,
    text: `New Job Assignment\n\nClient Name: ${job.clientName}\nClient Phone: ${job.clientPhone}\nAddress: ${job.address}\nState: ${job.state}\nProperty Type: ${job.propertyType || '-'}\nService Category: ${job.serviceCategoryName}\n${(Array.isArray(job.serviceNames) && job.serviceNames.length > 1) ? `Services To Do (${job.serviceNames.length}):\n${job.serviceNames.map((n, i) => `  ${i + 1}. ${n}`).join('\n')}\n` : `Service Requested: ${job.specificServiceName}\n`}Scheduled Date: ${job.preferredDate || 'To be confirmed with client'}\n\nJob Description:\n${job.message}\n\nYour Verification Code: ${worker.verificationCode}\n\nPlease contact the client before arrival.`,
  });
  logger.info(`Worker assignment email sent to ${worker.email} (${worker.name})`);
};

/* ══════════════════════════════════════════════════════════════════════
   5. ADMIN PASSWORD RESET (unchanged flow, restyled to match)
   ══════════════════════════════════════════════════════════════════════ */
const sendPasswordResetEmail = async ({ name, email, resetURL }) => {

  const bodyHtml = `
    <h1 style="margin:0 0 18px;font-size:24px;font-weight:700;color:${COLOR.text};letter-spacing:-0.3px;font-family:${FONT_STACK};">
      Password Reset Request
    </h1>
    <p style="margin:0 0 8px;font-size:15px;color:${COLOR.textSoft};line-height:1.7;font-family:${FONT_STACK};">
      Hello ${name}, we received a request to reset your admin account password.
    </p>
    <p style="margin:0 0 4px;font-size:15px;color:${COLOR.textSoft};line-height:1.7;font-family:${FONT_STACK};">
      This link expires in <strong style="color:${COLOR.text};">1 hour</strong>.
    </p>
    <div style="text-align:center;">
      ${emailButton({ href: resetURL, label: 'Reset My Password' })}
    </div>
    <p style="margin:26px 0 0;font-size:13px;color:${COLOR.textSoft};line-height:1.6;font-family:${FONT_STACK};">
      If you did not request this, you can safely ignore this email. Your password will not change.
    </p>
    <p style="margin:14px 0 0;font-size:12px;color:${COLOR.textSoft};word-break:break-all;font-family:${FONT_STACK};">
      Or copy this link: ${resetURL}
    </p>`;

  const html = emailShell({
    preheader: 'Reset your EBUTECH admin password',
    bodyHtml,
    footerNote: 'EBUTECH Admin System',
  });

  await deliver({
    from: process.env.EMAIL_FROM,
    to: email,
    subject: 'EBUTECH Admin: Password Reset Link',
    html,
    text: `Hello ${name},\n\nClick this link to reset your password (valid for 1 hour):\n${resetURL}\n\nIf you did not request this, ignore this email.`,
  });
  logger.info(`Password reset email sent to ${email}`);
};

/* ══════════════════════════════════════════════════════════════════════
   6. PROFESSIONAL APPLICATION — confirmation to the applicant on submit
   ══════════════════════════════════════════════════════════════════════ */
const sendApplicationReceivedEmail = async ({ name, email, profession, reference }) => {
  /* The reference goes in the applicant's OWN inbox and nowhere else. It is
     what they quote when they follow up, and it is why this email is worth
     sending at all — a "we got it" with nothing in it is just noise. */
  const refBlock = reference ? `
    <table role="presentation" cellpadding="0" cellspacing="0" style="width:100%;margin:0 0 22px;border-collapse:collapse;">
      <tr><td style="padding:16px 18px;background:#faf7ef;border:1px solid ${COLOR.gold};border-radius:10px;text-align:center;font-family:${FONT_STACK};">
        <div style="font-size:12px;font-weight:700;letter-spacing:0.8px;text-transform:uppercase;color:${COLOR.textSoft};">Your reference</div>
        <div style="margin-top:6px;font-size:23px;font-weight:800;letter-spacing:1.5px;color:${COLOR.text};">${reference}</div>
        <div style="margin-top:6px;font-size:12.5px;color:${COLOR.textSoft};">Quote this if you contact us about your application.</div>
      </td></tr>
    </table>` : '';
  const bodyHtml = `
    <p style="margin:0 0 4px;font-size:13px;font-weight:700;color:${COLOR.gold};text-transform:uppercase;letter-spacing:0.6px;font-family:${FONT_STACK};">Application received</p>
    <h1 style="margin:0 0 18px;font-size:24px;font-weight:700;color:${COLOR.text};letter-spacing:-0.3px;font-family:${FONT_STACK};">Hello, ${name}</h1>
    <p style="margin:0 0 20px;font-size:15px;color:${COLOR.textSoft};line-height:1.7;font-family:${FONT_STACK};">
      Thank you for applying to join the EBUTECH professional network${profession ? ` as a <strong style="color:${COLOR.text};">${profession}</strong>` : ''}. We've received your application and our team will begin reviewing it shortly.
    </p>
    ${refBlock}
    <p style="margin:0 0 20px;font-size:15px;color:${COLOR.textSoft};line-height:1.7;font-family:${FONT_STACK};">
      As part of our verification process we may contact you for additional documents or to schedule a short interview. We'll keep you updated by email at every stage.
    </p>
    <p style="margin:26px 0 0;font-size:15px;color:${COLOR.text};font-family:${FONT_STACK};">Regards,<br/>The EBUTECH Recruitment Team</p>`;
  await deliver({
    from: process.env.EMAIL_FROM,
    to: email,
    subject: reference
      ? `We received your application (${reference}) | EBUTECH`
      : 'We received your application | EBUTECH',
    html: emailShell({ preheader: 'Your EBUTECH professional application has been received', bodyHtml }),
    text: `Hello ${name},\n\nThank you for applying to join the EBUTECH professional network${profession ? ` as a ${profession}` : ''}. We've received your application and will begin reviewing it shortly.\n${reference ? `\nYour reference: ${reference}\nQuote this if you contact us about your application.\n` : ''}\nWe'll keep you updated by email.\n\nRegards,\nThe EBUTECH Recruitment Team`,
  });
  logger.info(`Application confirmation email sent to ${email}`);
};

/* ══════════════════════════════════════════════════════════════════════
   7. PROFESSIONAL APPLICATION — admin notification of a new application
   ══════════════════════════════════════════════════════════════════════ */
const sendApplicationAdminEmail = async ({ name, profession, years, email, phone, portalUrl, reference }) => {
  const rows = [
    reference ? infoRow('Reference', reference) : '',
    infoRow('Applicant', name),
    infoRow('Profession', profession || '-'),
    infoRow('Experience', years !== undefined && years !== null ? `${years} year(s)` : '-'),
    infoRow('Email', `<a href="mailto:${email}" style="color:${COLOR.gold};text-decoration:none;">${email}</a>`),
    infoRow('Phone', `<a href="tel:${phone}" style="color:${COLOR.gold};text-decoration:none;">${phone}</a>`),
  ].join('');
  const bodyHtml = `
    <h1 style="margin:0 0 6px;font-size:22px;font-weight:700;color:${COLOR.text};letter-spacing:-0.3px;font-family:${FONT_STACK};">New Professional Application</h1>
    <p style="margin:0 0 4px;font-size:14.5px;color:${COLOR.textSoft};line-height:1.6;font-family:${FONT_STACK};">A new applicant has submitted the "Become an EBUTECH Professional" form.</p>
    ${infoCard(rows)}
    <p style="margin:24px 0 0;font-size:14px;color:${COLOR.textSoft};line-height:1.6;text-align:center;font-family:${FONT_STACK};">Review the full application, documents and verification in the admin portal.</p>
    <div style="text-align:center;">${emailButton({ href: portalUrl, label: 'Open Admin Portal' })}</div>`;
  await deliver({
    from: process.env.EMAIL_FROM,
    to: process.env.ADMIN_EMAIL,
    replyTo: email,
    subject: `New Professional Application: ${profession || 'Applicant'}, ${name}`,
    html: emailShell({ preheader: `New application from ${name}, ${profession || ''}`, bodyHtml }),
    text: `New Professional Application\n\n${reference ? `Reference: ${reference}\n` : ''}Applicant: ${name}\nProfession: ${profession || '-'}\nExperience: ${years ?? '-'} year(s)\nEmail: ${email}\nPhone: ${phone}\n\nOpen Admin Portal: ${portalUrl}`,
  });
  logger.info(`Application admin notification sent for ${name} (${email})`);
};

/* ══════════════════════════════════════════════════════════════════════
   8. PROFESSIONAL APPLICATION — status updates to the applicant
   ══════════════════════════════════════════════════════════════════════ */
const sendApplicationStatusEmail = async ({ name, email, kind, note }) => {
  const M = {
    screening:  { subject: 'Your application is under review | EBUTECH', eyebrow: 'Screening started', title: `Hi ${name}, your application is under review`, body: 'Our team has started screening your application and verifying your details. We\'ll be in touch with the outcome or any next steps shortly.' },
    interview:  { subject: 'Interview invitation | EBUTECH', eyebrow: 'Next step', title: `Hi ${name}, we'd like to speak with you`, body: 'Your application has progressed to the interview stage. A member of our team will reach out to arrange a convenient time.' },
    approved:   { subject: 'Your application has been approved | EBUTECH', eyebrow: 'Approved', title: `Congratulations, ${name}`, body: 'Your application has been approved. We\'ll follow up shortly with the next steps to complete your onboarding as a verified EBUTECH professional.' },
    rejected:   { subject: 'Update on your application | EBUTECH', eyebrow: 'Application update', title: `Hi ${name}, thank you for applying`, body: 'After careful review, we\'re unable to move forward with your application at this time. We genuinely appreciate your interest and encourage you to apply again in the future.' },
    hired:      { subject: 'Welcome to EBUTECH', eyebrow: 'Welcome aboard', title: `Welcome to the team, ${name}`, body: 'You are now part of the EBUTECH professional network. Our team will share your onboarding details and how job assignments will reach you. We\'re glad to have you on board.' },
    'info-required': { subject: 'Additional documents required | EBUTECH', eyebrow: 'Action needed', title: `Hi ${name}, we need a little more`, body: 'To continue reviewing your application, we need some additional information or documents:' },
  };
  const m = M[kind] || M.screening;
  const noteBlock = (kind === 'info-required' && note)
    ? `<div style="background:${COLOR.goldBg};border-radius:12px;padding:16px 18px;margin:18px 0;"><p style="margin:0;font-size:14.5px;color:${COLOR.text};line-height:1.65;font-family:${FONT_STACK};">${note}</p></div>
       <p style="margin:0 0 8px;font-size:14.5px;color:${COLOR.textSoft};line-height:1.7;font-family:${FONT_STACK};">Please reply to this email with the requested items and we'll continue your review.</p>`
    : '';
  const bodyHtml = `
    <p style="margin:0 0 4px;font-size:13px;font-weight:700;color:${COLOR.gold};text-transform:uppercase;letter-spacing:0.6px;font-family:${FONT_STACK};">${m.eyebrow}</p>
    <h1 style="margin:0 0 18px;font-size:23px;font-weight:700;color:${COLOR.text};letter-spacing:-0.3px;font-family:${FONT_STACK};">${m.title}</h1>
    <p style="margin:0 0 16px;font-size:15px;color:${COLOR.textSoft};line-height:1.7;font-family:${FONT_STACK};">${m.body}</p>
    ${noteBlock}
    <p style="margin:26px 0 0;font-size:15px;color:${COLOR.text};font-family:${FONT_STACK};">Regards,<br/>The EBUTECH Recruitment Team</p>`;
  await deliver({
    from: process.env.EMAIL_FROM,
    to: email,
    subject: m.subject,
    html: emailShell({ preheader: m.title, bodyHtml }),
    text: `${m.title}\n\n${m.body}${(kind === 'info-required' && note) ? `\n\n${note}` : ''}\n\nRegards,\nThe EBUTECH Recruitment Team`,
  });
  logger.info(`Application status email (${kind}) sent to ${email}`);
};

/* ══════════════════════════════════════════════════════════════════════
   9. TEST EMAIL — one-click delivery check from the admin dashboard
   ══════════════════════════════════════════════════════════════════════ */
const sendTestEmail = async ({ to }) => {
  const provider = (process.env.EMAIL_PROVIDER || 'smtp').toLowerCase();
  const bodyHtml = `
    <h1 style="margin:0 0 14px;font-size:22px;font-weight:700;color:${COLOR.text};letter-spacing:-0.3px;font-family:${FONT_STACK};">Email delivery is working</h1>
    <p style="margin:0 0 16px;font-size:15px;color:${COLOR.textSoft};line-height:1.7;font-family:${FONT_STACK};">
      If you're reading this, EBUTECH can successfully send emails. This is a test message triggered from the admin dashboard.
    </p>
    <div style="background:${COLOR.bg};border-radius:12px;padding:14px 16px;margin:8px 0 0;">
      <p style="margin:0;font-size:13px;color:${COLOR.textSoft};font-family:${FONT_STACK};">Transport: <strong style="color:${COLOR.text};">${provider}</strong> &middot; Sent: ${new Date().toLocaleString('en-NG', { dateStyle: 'medium', timeStyle: 'short' })}</p>
    </div>`;
  await deliver({
    from: process.env.EMAIL_FROM,
    to,
    subject: 'EBUTECH: Test email',
    html: emailShell({ preheader: 'EBUTECH email delivery test', bodyHtml, footerNote: 'Test message from the EBUTECH admin dashboard.' }),
    text: `Email delivery is working.\n\nThis is a test message from the EBUTECH admin dashboard (transport: ${provider}).`,
  });
  logger.info(`Test email sent to ${to} via ${provider}`);
};

/* ══════════════════════════════════════════════════════════════════════
   10. SECURITY — new-device sign-in alert for the main admin account
   Sent to the main admin email whenever the admin signs in from a new
   device/location (the previous session is signed out automatically).
   ══════════════════════════════════════════════════════════════════════ */
const sendNewDeviceLoginEmail = async ({ to, name, device, location, ip, time, evicted }) => {
  const rows = [
    infoRow('Account', name || 'EBUTECH Admin'),
    infoRow('Device', device || 'Unknown device'),
    infoRow('Location', location || 'Unknown location'),
    infoRow('IP address', ip || '-'),
    infoRow('Signed in', time || new Date().toLocaleString('en-NG', { dateStyle: 'medium', timeStyle: 'short' })),
  ].join('');
  const bodyHtml = `
    <p style="margin:0 0 4px;font-size:13px;font-weight:700;color:${COLOR.gold};text-transform:uppercase;letter-spacing:0.6px;font-family:${FONT_STACK};">Security alert</p>
    <h1 style="margin:0 0 14px;font-size:22px;font-weight:700;color:${COLOR.text};letter-spacing:-0.3px;font-family:${FONT_STACK};">New sign-in to your admin account</h1>
    <p style="margin:0 0 4px;font-size:15px;color:${COLOR.textSoft};line-height:1.7;font-family:${FONT_STACK};">
      Your EBUTECH admin account was just accessed from a new device.${evicted ? ' For your security, any other signed-in device has been signed out. Only this new device is now active.' : ''}
    </p>
    ${infoCard(rows)}
    <p style="margin:20px 0 0;font-size:14px;color:${COLOR.textSoft};line-height:1.65;font-family:${FONT_STACK};">
      If this was you, no action is needed. <strong style="color:${COLOR.text};">If you don't recognise this sign-in, change your password immediately</strong> from the admin dashboard Settings tab.
    </p>`;
  await deliver({
    from: process.env.EMAIL_FROM,
    to,
    subject: 'Security alert: new sign-in to your EBUTECH admin account',
    html: emailShell({ preheader: `New admin sign-in from ${location || 'a new device'}`, bodyHtml, footerNote: 'EBUTECH Admin Security' }),
    text: `New sign-in to your EBUTECH admin account.\n\nAccount: ${name || 'EBUTECH Admin'}\nDevice: ${device || 'Unknown'}\nLocation: ${location || 'Unknown'}\nIP: ${ip || '-'}\nSigned in: ${time || new Date().toISOString()}\n${evicted ? '\nAny other signed-in device has been signed out.\n' : ''}\nIf this wasn't you, change your password immediately.`,
  });
  logger.info(`New-device login alert sent to ${to}`);
};

/* ══════════════════════════════════════════════════════════════════════
   WORKER PORTAL — set-your-PIN link (sent when a worker is approved)
   ══════════════════════════════════════════════════════════════════════ */
const sendWorkerLoginSetupEmail = async ({ name, email, workerNumber, setupUrl }) => {
  const bodyHtml = `
    <p style="margin:0 0 4px;font-size:13px;font-weight:700;color:${COLOR.gold};text-transform:uppercase;letter-spacing:0.6px;font-family:${FONT_STACK};">You're approved</p>
    <h1 style="margin:0 0 16px;font-size:24px;font-weight:700;color:${COLOR.text};letter-spacing:-0.3px;font-family:${FONT_STACK};">Welcome to EBUTECH, ${name || 'professional'}</h1>
    <p style="margin:0 0 18px;font-size:15px;color:${COLOR.textSoft};line-height:1.7;font-family:${FONT_STACK};">
      Your application has been approved. Set up your worker profile to start receiving jobs near you.
    </p>
    <div style="background:${COLOR.goldBg};border-radius:12px;padding:18px 20px;margin:0 0 8px;text-align:center;">
      <p style="margin:0 0 4px;font-size:12px;font-weight:700;color:${COLOR.textSoft};text-transform:uppercase;letter-spacing:0.6px;font-family:${FONT_STACK};">Your Worker Number</p>
      <p style="margin:0;font-size:22px;font-weight:700;color:${COLOR.text};letter-spacing:1px;font-family:${FONT_STACK};">${workerNumber}</p>
    </div>
    ${emailButton({ href: setupUrl, label: 'Set your PIN & log in' })}
    <p style="margin:18px 0 0;font-size:13px;color:${COLOR.textSoft};line-height:1.7;font-family:${FONT_STACK};">
      Keep your Worker Number and PIN private. You'll use them to sign in to your worker profile. This setup link expires in 7 days.
    </p>
    <p style="margin:12px 0 0;font-size:13px;color:${COLOR.textSoft};line-height:1.7;font-family:${FONT_STACK};">
      By setting up your profile and accepting jobs, you agree to the
      <a href="${siteConfig.url(siteConfig.LINKS.workerAgreement)}" style="color:${COLOR.gold};text-decoration:none;font-weight:600;">Worker Agreement</a>.
      Please read it. It explains the codes you'll use, how you're paid, and the conduct expected of every EBUTECH professional.
    </p>`;
  const agreementUrl = siteConfig.url(siteConfig.LINKS.workerAgreement);
  await deliver({
    from: process.env.EMAIL_FROM,
    to: email,
    subject: 'Your EBUTECH worker profile is ready',
    html: emailShell({ preheader: 'Set up your EBUTECH worker profile', bodyHtml, footerNote: 'If you did not apply to EBUTECH, please ignore this email.' }),
    text: `Welcome to EBUTECH, ${name || ''}\n\nYour application is approved.\nYour Worker Number: ${workerNumber}\nSet your PIN and log in: ${setupUrl}\n\nKeep your Worker Number and PIN private. This link expires in 7 days.\n\nBy setting up your profile and accepting jobs you agree to the Worker Agreement: ${agreementUrl}`,
  });
  logger.info(`Worker setup email sent to ${email}`);
};

/* ══════════════════════════════════════════════════════════════════════
   CLIENT — "your professional is on the way"
   ══════════════════════════════════════════════════════════════════════ */
const sendClientWorkerEnRouteEmail = async ({ name, email, worker, travel }) => {
  // Written by utils/travelEstimate.js so every surface says the same words.
  // Absent whenever nothing is known — an email that says "about 6 km away" is
  // useful; one that says "distance unavailable" is just noise about our own
  // plumbing, which is not the client's problem.
  const line = travel && travel.line ? travel.line : '';
  const rows = [
    infoRow('Professional', worker.name),
    infoRow('Trade', worker.profession),
    line ? infoRow('Distance', line) : '',
    worker.phone ? infoRow('Phone', `<a href="tel:${worker.phone}" style="color:${COLOR.gold};text-decoration:none;">${worker.phone}</a>`) : '',
    infoRow('Worker ID', worker.verificationCode || '-'),
  ].join('');
  const bodyHtml = `
    <p style="margin:0 0 4px;font-size:13px;font-weight:700;color:${COLOR.gold};text-transform:uppercase;letter-spacing:0.6px;font-family:${FONT_STACK};">On the way</p>
    <h1 style="margin:0 0 16px;font-size:23px;font-weight:700;color:${COLOR.text};letter-spacing:-0.3px;font-family:${FONT_STACK};">Your professional is on the way</h1>
    <p style="margin:0 0 18px;font-size:15px;color:${COLOR.textSoft};line-height:1.7;font-family:${FONT_STACK};">
      Hello ${name}, the verified professional below is heading to your location. When they arrive, they'll show an arrival code you'll receive to confirm it's really them.
    </p>
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0">${rows}</table>`;
  await deliver({
    from: process.env.EMAIL_FROM,
    to: email,
    subject: 'Your EBUTECH professional is on the way',
    html: emailShell({ preheader: line ? `${worker.name}, ${line}` : `${worker.name} is on the way`, bodyHtml }),
    text: `Hello ${name},\n\nYour verified professional is on the way:\nProfessional: ${worker.name}\nTrade: ${worker.profession}\n${line ? `Distance: ${line}\n` : ''}${worker.phone ? `Phone: ${worker.phone}\n` : ''}Worker ID: ${worker.verificationCode || '-'}\n\nWhen they arrive they'll show an arrival code to confirm it's really them.`,
  });
  logger.info(`En-route email sent to ${email}`);
};

/* ══════════════════════════════════════════════════════════════════════
   CLIENT — one-time arrival code (anti-fraud validation)
   ══════════════════════════════════════════════════════════════════════ */
// Start-of-work code. The same email covers both kinds of job, because it is
// the same code doing the same job: proving the CLIENT agreed work could begin.
// Only the framing differs — on site someone is standing at the door, remotely
// nobody is coming and the QR (which exists so a worker can scan rather than
// type at your gate) has nothing to be scanned by.
const sendClientArrivalCodeEmail = async ({ name, email, code, qrUrl, worker, remote }) => {
  const who = worker && worker.name ? `<strong>${worker.name}</strong> (${worker.profession})` : 'your professional';
  const showQr = qrUrl && !remote;
  const label = remote ? 'Start code' : 'Arrival code';
  const bodyHtml = `
    <p style="margin:0 0 4px;font-size:13px;font-weight:700;color:${COLOR.gold};text-transform:uppercase;letter-spacing:0.6px;font-family:${FONT_STACK};">${remote ? 'Ready to start' : 'Arrival check'}</p>
    <h1 style="margin:0 0 16px;font-size:23px;font-weight:700;color:${COLOR.text};letter-spacing:-0.3px;font-family:${FONT_STACK};">${remote ? 'Your professional is ready to start' : 'Confirm your professional has arrived'}</h1>
    <p style="margin:0 0 18px;font-size:15px;color:${COLOR.textSoft};line-height:1.7;font-family:${FONT_STACK};">
      ${remote
    ? `Hello ${name}, ${who} has accepted your job and is ready to begin. Give them this code when you are happy for work to start. It is what starts the job on your booking. Only share it with them.`
    : `Hello ${name}, ${who} has arrived. Give them this code (or let them scan the QR) to confirm they are the real EBUTECH professional. Only share it with the person at your location.`}
    </p>
    <div style="background:${COLOR.goldBg};border-radius:12px;padding:22px 20px;margin:0 0 18px;text-align:center;">
      <p style="margin:0 0 6px;font-size:12px;font-weight:700;color:${COLOR.textSoft};text-transform:uppercase;letter-spacing:0.6px;font-family:${FONT_STACK};">${label}</p>
      <p style="margin:0 0 ${showQr ? '16px' : '0'};font-size:34px;font-weight:800;color:${COLOR.text};letter-spacing:8px;font-family:${FONT_STACK};">${code}</p>
      ${showQr ? `<img src="${qrUrl}" width="180" height="180" alt="Arrival QR code" style="display:block;margin:0 auto;border-radius:10px;background:#fff;padding:8px;" />
      <p style="margin:10px 0 0;font-size:11.5px;color:${COLOR.textSoft};font-family:${FONT_STACK};">The professional can scan this instead of typing the code.</p>` : ''}
    </div>
    <p style="margin:0;font-size:13px;color:${COLOR.textSoft};line-height:1.7;font-family:${FONT_STACK};">
      For your safety: never pay anyone directly. When the job is done, EBUTECH will send you an official payment link with the account to pay into.
    </p>`;
  await deliver({
    from: process.env.EMAIL_FROM,
    to: email,
    subject: `Your EBUTECH ${remote ? 'start' : 'arrival'} code: ${code}`,
    html: emailShell({
      preheader: `${label}: ${code}`,
      bodyHtml,
      footerNote: remote
        ? 'Only share this code with your assigned professional.'
        : 'Only share this code with the professional at your location.',
    }),
    text: remote
      ? `Hello ${name},\n\nYour professional has accepted your job and is ready to begin. Give them this start code when you are happy for work to start:\n\nStart code: ${code}\n\nOnly share it with your assigned professional. Never pay anyone directly. EBUTECH will send an official payment link when the job is done.`
      : `Hello ${name},\n\nYour professional has arrived. Give them this arrival code to confirm they are the real EBUTECH professional:\n\nArrival code: ${code}\n\nOnly share it with the person at your location. Never pay anyone directly. EBUTECH will send an official payment link when the job is done.`,
  });
  logger.info(`${remote ? 'Start' : 'Arrival'}-code email sent to ${email}`);
};

/* ══════════════════════════════════════════════════════════════════════
   CLIENT — "rate your professional" (after the job is completed)
   ══════════════════════════════════════════════════════════════════════ */
const sendClientRatingRequest = async ({ name, email, workerName, rateUrl }) => {
  const bodyHtml = `
    <p style="margin:0 0 4px;font-size:13px;font-weight:700;color:${COLOR.gold};text-transform:uppercase;letter-spacing:0.6px;font-family:${FONT_STACK};">Job completed</p>
    <h1 style="margin:0 0 16px;font-size:23px;font-weight:700;color:${COLOR.text};letter-spacing:-0.3px;font-family:${FONT_STACK};">How did it go, ${name}?</h1>
    <p style="margin:0 0 8px;font-size:15px;color:${COLOR.textSoft};line-height:1.7;font-family:${FONT_STACK};">
      Thank you for choosing EBUTECH${workerName ? `. We hope <strong>${workerName}</strong> did a great job` : ''}. Please take a moment to rate your professional. It helps us keep quality high and reward our best workers.
    </p>
    ${emailButton({ href: rateUrl, label: 'Rate your professional' })}
    <p style="margin:18px 0 0;font-size:13px;color:${COLOR.textSoft};line-height:1.7;font-family:${FONT_STACK};">
      A reminder for your safety: only pay via the official EBUTECH payment link. Never pay a worker directly.
    </p>`;
  await deliver({
    from: process.env.EMAIL_FROM,
    to: email,
    subject: 'How was your EBUTECH service?',
    html: emailShell({ preheader: 'Rate your EBUTECH professional', bodyHtml }),
    text: `How did it go, ${name}?\n\nThank you for choosing EBUTECH${workerName ? `. We hope ${workerName} did a great job` : ''}.\nRate your professional: ${rateUrl}\n\nFor your safety: only pay via the official EBUTECH payment link, never a worker directly.`,
  });
  logger.info(`Rating request sent to ${email}`);
};

/* ══════════════════════════════════════════════════════════════════════
   CLIENT — payment request (job completed, pay EBUTECH — never the worker)
   ══════════════════════════════════════════════════════════════════════ */
/**
 * "Your job is complete, here's what to pay."
 *
 * SECURITY — this email deliberately contains NO payment-provider link.
 * It used to carry the raw Paystack checkout URL as a "Pay securely online"
 * button. That works, but it trains customers to tap payment links in their
 * inbox, and a spoofed EBUTECH email pointing at a lookalike checkout page is
 * cheap to send and very hard for a non-technical customer to spot. Once that
 * habit exists, no amount of warning copy undoes it.
 *
 * So the only link here is to EBUTECH's own domain (the booking tracker). From
 * there the app — or the website — hands over the real, server-issued checkout.
 * That gives customers one simple, checkable rule, stated in the email itself:
 * EBUTECH never emails a payment link; pay in the app or at our own address.
 */
const sendClientPaymentRequestEmail = async ({ name, email, amount, account, narration, payerName, code, trackUrl }) => {
  const naira = '₦' + Number(amount || 0).toLocaleString('en-NG');
  const acctBlock = account && account.accountNumber ? `
    <div style="background:${COLOR.goldBg};border-radius:12px;padding:18px 20px;margin:0 0 16px;">
      <p style="margin:0 0 8px;font-size:12px;font-weight:700;color:${COLOR.textSoft};text-transform:uppercase;letter-spacing:0.6px;font-family:${FONT_STACK};">Pay by bank transfer to</p>
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="font-family:${FONT_STACK};">
        <tr><td style="padding:3px 0;font-size:13px;color:${COLOR.textSoft};">Bank</td><td style="padding:3px 0;font-size:14px;font-weight:600;color:${COLOR.text};text-align:right;">${esc(account.bank || '-')}</td></tr>
        <tr><td style="padding:3px 0;font-size:13px;color:${COLOR.textSoft};">Account Number</td><td style="padding:3px 0;font-size:16px;font-weight:800;letter-spacing:1px;color:${COLOR.text};text-align:right;">${esc(account.accountNumber)}</td></tr>
        <tr><td style="padding:3px 0;font-size:13px;color:${COLOR.textSoft};">Account Name</td><td style="padding:3px 0;font-size:14px;font-weight:600;color:${COLOR.text};text-align:right;">${esc(account.accountName || 'EBUTECH')}</td></tr>
        ${narration ? `<tr><td style="padding:3px 0;font-size:13px;color:${COLOR.textSoft};">Write this as the description</td><td style="padding:3px 0;font-size:16px;font-weight:800;letter-spacing:1px;color:${COLOR.text};text-align:right;">${esc(narration)}</td></tr>` : ''}
        ${payerName ? `<tr><td style="padding:3px 0;font-size:13px;color:${COLOR.textSoft};">Send it from an account named</td><td style="padding:3px 0;font-size:14px;font-weight:600;color:${COLOR.text};text-align:right;">${esc(payerName)}</td></tr>` : ''}
      </table>
      ${payerName ? `<p style="margin:10px 0 0;font-size:12.5px;color:${COLOR.textSoft};line-height:1.6;font-family:${FONT_STACK};">Send exactly ${naira}, in one transfer, from a bank account in your own name (${esc(payerName)}). EBUTECH confirms bank transfers by hand and only when the amount and the name match: anything else is returned to you, not applied.</p>` : ''}
    </div>` : '';
  const bodyHtml = `
    <p style="margin:0 0 4px;font-size:13px;font-weight:700;color:${COLOR.gold};text-transform:uppercase;letter-spacing:0.6px;font-family:${FONT_STACK};">Payment for your job</p>
    <h1 style="margin:0 0 14px;font-size:23px;font-weight:700;color:${COLOR.text};letter-spacing:-0.3px;font-family:${FONT_STACK};">Your job is complete, ${esc(name)}</h1>
    <div style="text-align:center;margin:0 0 18px;">
      <p style="margin:0 0 2px;font-size:12px;font-weight:700;color:${COLOR.textSoft};text-transform:uppercase;letter-spacing:0.6px;font-family:${FONT_STACK};">Amount to pay</p>
      <p style="margin:0;font-size:32px;font-weight:800;color:${COLOR.text};font-family:${FONT_STACK};">${naira}</p>
    </div>
    ${acctBlock}
    ${trackUrl ? emailButton({ href: trackUrl, label: 'Open your booking to pay' }) : ''}
    <div style="background:#fff6f6;border:1px solid #f2caca;border-radius:10px;padding:14px 16px;margin:18px 0 0;">
      <p style="margin:0;font-size:13px;color:#9a2b2b;line-height:1.6;font-family:${FONT_STACK};">
        <strong>Important:</strong> Pay only the amount above, and only to the EBUTECH account shown here or through the EBUTECH app.<br /><br />
        <strong>EBUTECH will never email you a payment link.</strong> If you get an email or SMS with a link asking you to pay, it is not from us. Open the EBUTECH app instead. Never pay a worker or a personal account directly.
      </p>
    </div>
    ${code ? `<p style="margin:16px 0 0;font-size:13px;color:${COLOR.textSoft};font-family:${FONT_STACK};">Your booking reference is <strong style="color:${COLOR.text};">${code}</strong>. You can open it in the EBUTECH app at any time.</p>` : ''}`;
  await deliver({
    from: process.env.EMAIL_FROM,
    to: email,
    subject: `Payment for your EBUTECH job: ${naira}`,
    html: emailShell({ preheader: `Amount to pay: ${naira}`, bodyHtml, footerNote: 'Pay only via the official EBUTECH account or link. Never pay a worker directly.' }),
    text: `Your job is complete, ${name}.\n\nAmount to pay: ${naira}\n${account && account.accountNumber ? `\nPay by transfer to:\nBank: ${account.bank || '-'}\nAccount Number: ${account.accountNumber}\nAccount Name: ${account.accountName || 'EBUTECH'}\n${narration ? `Write ${narration} as the transfer description.\n` : ''}${payerName ? `Send exactly ${naira}, in one transfer, from a bank account in your own name (${payerName}). Staff confirm it only when the amount and the name match.\n` : ''}` : ''}\nOr pay in the EBUTECH app${code ? `, booking ${code}` : ''}.\n\nIMPORTANT: Pay only this amount, only to the EBUTECH account above or in the app. EBUTECH will NEVER email or text you a payment link. If you receive one, it is not from us. Never pay a worker or a personal account directly.\n${trackUrl ? `\nYour booking: ${trackUrl}` : ''}`,
  });
  logger.info(`Payment request email sent to ${email}`);
};

/* ══════════════════════════════════════════════════════════════════════
   CLIENT — payment receipt (confirmed)
   ══════════════════════════════════════════════════════════════════════ */
/**
 * "A worker reported doing something the booking never listed, and EBUTECH has
 * agreed with them."
 *
 * The hardest message in the product. A bill arriving on a job the client
 * considers finished and paid for is exactly the shape of the scam every one of
 * them is warned about, so this email has three jobs: say what the extra work
 * was, say that EBUTECH reviewed and approved it rather than the worker
 * demanding it, and make the "pay EBUTECH, never a worker" line impossible to
 * miss. Drop any one of those and an honest correction reads as a shakedown.
 */
/* ── WORKER-TYPED TEXT GOES INTO HTML, SO IT GETS ESCAPED ────────────────────
 *
 * The emails below carry things a WORKER typed on their phone: the itemised
 * materials list ("2 × 4mm twin-and-earth"), and the reason they are asking for
 * more money. Both go into an HTML document that lands in a client's inbox.
 *
 * Every other field in this file is either EBUTECH's own copy or a value a
 * validator has already constrained to a known list — which is why
 * `middleware/validators.js` keeps a whitelist for `propertyType`, with a
 * comment saying exactly that. Free text from a worker has no such whitelist
 * and cannot have one, so it is escaped here instead.
 *
 * An ampersand in "screws & rawl plugs" would otherwise render as mojibake, and
 * an angle bracket would end a tag. Those are the everyday failures; the
 * reason it is mandatory rather than tidy is the other one.
 */
const esc = (v) => String(v == null ? '' : v)
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;')
  .replace(/'/g, '&#39;');

/* PAY EBUTECH BY BANK TRANSFER, while the main admin has Paystack switched
   off (utils/paymentMode.js): the company account, and the reference the
   client must write as the transfer description so staff can match it. */
function manualPayBlock(manual) {
  if (!manual || !manual.accountNumber) return '';
  const row = (k, v, big) => `<tr><td style="padding:3px 0;font-size:13px;color:${COLOR.textSoft};">${k}</td><td style="padding:3px 0;font-size:${big ? 16 : 14}px;font-weight:${big ? 800 : 600};${big ? 'letter-spacing:1px;' : ''}color:${COLOR.text};text-align:right;">${esc(v)}</td></tr>`;
  return `
    <div style="background:${COLOR.goldBg};border-radius:12px;padding:18px 20px;margin:0 0 16px;">
      <p style="margin:0 0 8px;font-size:12px;font-weight:700;color:${COLOR.textSoft};text-transform:uppercase;letter-spacing:0.6px;font-family:${FONT_STACK};">Pay EBUTECH by bank transfer</p>
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="font-family:${FONT_STACK};">
        ${row('Bank', manual.bankName)}${row('Account Number', manual.accountNumber, true)}${row('Account Name', manual.accountName)}
        ${manual.narration ? row('Write this as the description', manual.narration, true) : ''}
        ${manual.payerName ? row('Send it from an account named', manual.payerName) : ''}
      </table>
      <p style="margin:10px 0 0;font-size:12.5px;color:${COLOR.textSoft};line-height:1.6;font-family:${FONT_STACK};">Send exactly the amount due, in one transfer, from a bank account in your own name${manual.payerName ? ` (${esc(manual.payerName)})` : ''}. EBUTECH confirms bank transfers by hand, usually within a working day, and only when the amount and the name match: anything else is returned to you, not applied.</p>
    </div>`;
}
function manualPayText(manual) {
  if (!manual || !manual.accountNumber) return '';
  return `\nPay EBUTECH by bank transfer:\nBank: ${manual.bankName}\nAccount Number: ${manual.accountNumber}\nAccount Name: ${manual.accountName}\n`
    + (manual.narration ? `Write ${manual.narration} as the transfer description.\n` : '')
    + `Send exactly the amount due, in one transfer, from a bank account in your own name${manual.payerName ? ` (${manual.payerName})` : ''}. Staff confirm it only when the amount and the name match; anything else is returned to you.\n`;
}

/**
 * "A worker is asking you for money, mid-job, and here is exactly why."
 *
 * The hardest email in the product to get right, and the itemised table is the
 * reason it works at all. "Pay ₦180,000" is a demand a client has no way to
 * evaluate. "1 × 200Ah battery, 1 × 1.5kVA inverter, 4 × mounting rails —
 * ₦180,000" is something they can check against a shop price, question on the
 * spot, and recognise later on a receipt.
 *
 * It also has to be unmistakably NOT the thing every client is warned about:
 * a worker ringing them for a transfer. Hence the amount is collected by
 * EBUTECH, said plainly, in a box, every time.
 */
const sendClientWorkPaymentRequestEmail = async ({
  name, email, code, purpose, purposeLabel, purposeHint, amount, reason, items,
  workerName, blocksWork, checkoutUrl, manual, trackUrl,
}) => {
  const naira = '₦' + Number(amount || 0).toLocaleString('en-NG');
  const first = workerName ? String(workerName).split(' ')[0] : 'Your professional';
  const label = purposeLabel || 'Payment';

  const itemRows = (items || []).length
    ? `
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:14px 0 0;border-top:1px solid ${COLOR.border};">
        ${(items || []).map((i) => `
        <tr>
          <td style="padding:9px 0 0;font-size:14px;color:${COLOR.text};font-family:${FONT_STACK};">
            ${i.qty > 1 ? `<strong>${esc(i.qty)} ×</strong> ` : ''}${esc(i.name)}
          </td>
          <td style="padding:9px 0 0;font-size:14px;color:${COLOR.textSoft};text-align:right;font-family:${FONT_STACK};white-space:nowrap;">
            ${i.amount ? '₦' + Number(i.amount).toLocaleString('en-NG') : ''}
          </td>
        </tr>`).join('')}
      </table>`
    : '';

  const bodyHtml = `
    <p style="margin:0 0 4px;font-size:13px;font-weight:700;color:${COLOR.gold};text-transform:uppercase;letter-spacing:0.6px;font-family:${FONT_STACK};">
      ${esc(label)} · booking ${esc(code)}
    </p>
    <h1 style="margin:0 0 18px;font-size:24px;font-weight:700;color:${COLOR.text};letter-spacing:-0.3px;font-family:${FONT_STACK};">
      Hello, ${esc(name)}
    </h1>
    <p style="margin:0 0 20px;font-size:15px;color:${COLOR.textSoft};line-height:1.7;font-family:${FONT_STACK};">
      ${esc(first)} has asked EBUTECH to collect <strong style="color:${COLOR.text};">${naira}</strong>
      on your job${purposeHint ? `, ${esc(purposeHint).toLowerCase()}` : ''}
      ${blocksWork ? '<strong style="color:' + COLOR.text + '"> Work can start as soon as this is paid.</strong>' : ''}
    </p>

    <div style="background:${COLOR.goldBg};border-radius:12px;padding:18px 20px;margin:0 0 22px;">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
        <tr>
          <td style="font-size:14px;color:${COLOR.textSoft};font-family:${FONT_STACK};">What for</td>
          <td style="font-size:15px;font-weight:700;color:${COLOR.text};text-align:right;font-family:${FONT_STACK};">${esc(label)}</td>
        </tr>
        <tr>
          <td style="padding-top:8px;font-size:14px;color:${COLOR.textSoft};font-family:${FONT_STACK};">Amount</td>
          <td style="padding-top:8px;font-size:19px;font-weight:800;color:${COLOR.text};text-align:right;font-family:${FONT_STACK};">${naira}</td>
        </tr>
      </table>
      ${itemRows}
      ${reason ? `<p style="margin:14px 0 0;padding-top:12px;border-top:1px solid ${COLOR.border};font-size:13.5px;color:${COLOR.textSoft};line-height:1.6;font-family:${FONT_STACK};"><strong style="color:${COLOR.text};">Why:</strong> ${esc(reason)}</p>` : ''}
    </div>

    ${checkoutUrl ? `
    <div style="text-align:center;margin:0 0 22px;">
      <a href="${esc(checkoutUrl)}" style="display:inline-block;background:${COLOR.gold};color:#1a1a1a;font-weight:700;font-size:15px;text-decoration:none;padding:13px 28px;border-radius:9px;font-family:${FONT_STACK};">Pay ${naira}</a>
    </div>` : ''}
    ${manualPayBlock(manual)}

    <!-- Non-negotiable, on every one of these. A request for money arriving
         mid-job is exactly the shape of the scam clients are warned about, and
         this box is what separates the two. -->
    <div style="border:1px solid ${COLOR.border};border-radius:12px;padding:16px 18px;margin:0 0 22px;">
      <p style="margin:0 0 6px;font-size:12px;font-weight:700;color:${COLOR.textSoft};text-transform:uppercase;letter-spacing:0.6px;font-family:${FONT_STACK};">Pay EBUTECH, never a worker</p>
      <p style="margin:0;font-size:13.5px;color:${COLOR.textSoft};line-height:1.65;font-family:${FONT_STACK};">
        This amount is collected by EBUTECH. If anyone asks you to transfer money to them
        directly, or to hand over cash, that is not us. Please report it.
      </p>
    </div>

    <p style="margin:0;font-size:14.5px;color:${COLOR.textSoft};line-height:1.7;font-family:${FONT_STACK};">
      Not what you agreed? Do not pay it. Reply to this email or call
      <a href="tel:${SUPPORT_PHONE_TEL}" style="color:${COLOR.gold};text-decoration:none;">${SUPPORT_PHONE}</a>
      and EBUTECH will take it up. ${trackUrl ? `You can also <a href="${esc(trackUrl)}" style="color:${COLOR.gold};text-decoration:none;">open your booking</a>.` : ''}
    </p>`;

  const html = emailShell({
    preheader: `${label} on booking ${code}: ${naira}`,
    bodyHtml,
  });

  await deliver({
    from: process.env.EMAIL_FROM,
    to: email,
    subject: `${label}: ${naira} on your EBUTECH booking ${code}`,
    html,
    text: `Hello ${name},\n\n`
      + `${workerName || 'Your professional'} has asked EBUTECH to collect ${naira} on booking ${code}.\n\n`
      + `What for: ${label}\nAmount: ${naira}\n`
      + ((items || []).length
        ? `\n${(items || []).map((i) => `  - ${i.qty > 1 ? `${i.qty} x ` : ''}${i.name}`
          + `${i.amount ? `: ₦${Number(i.amount).toLocaleString('en-NG')}` : ''}`).join('\n')}\n`
        : '')
      + `${reason ? `\nWhy: ${reason}\n` : ''}`
      + `${blocksWork ? '\nWork can start as soon as this is paid.\n' : ''}`
      + `${checkoutUrl ? `\nPay here: ${checkoutUrl}\n` : ''}${manualPayText(manual)}`
      + `\nPAY EBUTECH, NEVER A WORKER. If anyone asks you to transfer money to them directly, or to hand over cash, that is not us.\n`
      + `\nNot what you agreed? Do not pay it. Reply to this email or call ${SUPPORT_PHONE}.`,
  });
  logger.info(`Work payment request email sent to ${email} for ${code} (${purpose}, ${naira})`);
};

/**
 * "Your professional has asked for a little more, and here is their reason."
 *
 * The client has to ANSWER this before anybody travels, which makes it the
 * rare email in this product that blocks a job until it is read. So it leads
 * with the decision rather than the amount, and it carries the worker's reason
 * prominently — that sentence is the entire thing being decided on, and an
 * email that showed only a figure would be asking somebody to agree to nothing.
 *
 * It also says the cap out loud. A ceiling a client can read is a different
 * proposition from an open box, and knowing ₦10,000 is the most anyone can ever
 * add is most of what makes this acceptable.
 */
const sendClientPriceAdjustmentEmail = async ({
  name, email, code, amount, reason, workerName, estimateTypical, cap, trackUrl,
}) => {
  const naira = '₦' + Number(amount || 0).toLocaleString('en-NG');
  const ceiling = '₦' + Number(cap || 10000).toLocaleString('en-NG');
  const first = workerName ? String(workerName).split(' ')[0] : 'Your professional';
  const newTotal = estimateTypical
    ? '₦' + Number(Number(estimateTypical) + Number(amount || 0)).toLocaleString('en-NG')
    : null;

  const bodyHtml = `
    <p style="margin:0 0 4px;font-size:13px;font-weight:700;color:${COLOR.gold};text-transform:uppercase;letter-spacing:0.6px;font-family:${FONT_STACK};">
      Your answer is needed · booking ${esc(code)}
    </p>
    <h1 style="margin:0 0 18px;font-size:24px;font-weight:700;color:${COLOR.text};letter-spacing:-0.3px;font-family:${FONT_STACK};">
      ${esc(first)} has asked about the price
    </h1>
    <p style="margin:0 0 20px;font-size:15px;color:${COLOR.textSoft};line-height:1.7;font-family:${FONT_STACK};">
      They would like to add <strong style="color:${COLOR.text};">${naira}</strong> to this job.
      <strong style="color:${COLOR.text};">Nobody is travelling until you answer</strong>, and you
      can say no. The original price stands if you do.
    </p>

    <div style="background:${COLOR.goldBg};border-radius:12px;padding:18px 20px;margin:0 0 22px;">
      <p style="margin:0 0 6px;font-size:12px;font-weight:700;color:${COLOR.textSoft};text-transform:uppercase;letter-spacing:0.6px;font-family:${FONT_STACK};">Their reason</p>
      <p style="margin:0 0 14px;font-size:15px;color:${COLOR.text};line-height:1.7;font-family:${FONT_STACK};">${esc(reason)}</p>
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-top:1px solid ${COLOR.border};">
        <tr>
          <td style="padding-top:12px;font-size:14px;color:${COLOR.textSoft};font-family:${FONT_STACK};">They are asking for</td>
          <td style="padding-top:12px;font-size:19px;font-weight:800;color:${COLOR.text};text-align:right;font-family:${FONT_STACK};">${naira}</td>
        </tr>
        ${newTotal ? `
        <tr>
          <td style="padding-top:8px;font-size:14px;color:${COLOR.textSoft};font-family:${FONT_STACK};">Expected total if you accept</td>
          <td style="padding-top:8px;font-size:15px;font-weight:700;color:${COLOR.text};text-align:right;font-family:${FONT_STACK};">${newTotal}</td>
        </tr>` : ''}
      </table>
    </div>

    ${trackUrl ? `
    <div style="text-align:center;margin:0 0 22px;">
      <a href="${esc(trackUrl)}" style="display:inline-block;background:${COLOR.gold};color:#1a1a1a;font-weight:700;font-size:15px;text-decoration:none;padding:13px 28px;border-radius:9px;font-family:${FONT_STACK};">Accept or decline</a>
    </div>` : ''}

    <!-- The cap, said out loud. A ceiling a client can read in advance is a
         different proposition from an open box, and it is most of what makes
         a worker-set figure acceptable at all. -->
    <div style="border:1px solid ${COLOR.border};border-radius:12px;padding:16px 18px;margin:0 0 22px;">
      <p style="margin:0 0 6px;font-size:12px;font-weight:700;color:${COLOR.textSoft};text-transform:uppercase;letter-spacing:0.6px;font-family:${FONT_STACK};">There is a limit on this</p>
      <p style="margin:0;font-size:13.5px;color:${COLOR.textSoft};line-height:1.65;font-family:${FONT_STACK};">
        ${ceiling} is the most a professional can ever add to a job, they can only ask once, and
        they cannot set off until you agree. Anything bigger than that is repriced by EBUTECH, not
        by them.
      </p>
    </div>

    <p style="margin:0;font-size:14.5px;color:${COLOR.textSoft};line-height:1.7;font-family:${FONT_STACK};">
      Not sure? Reply to this email or call
      <a href="tel:${SUPPORT_PHONE_TEL}" style="color:${COLOR.gold};text-decoration:none;">${SUPPORT_PHONE}</a>
      and we will look at the job with you.
    </p>`;

  const html = emailShell({
    preheader: `${first} has asked to add ${naira} to booking ${code}. Your answer is needed`,
    bodyHtml,
  });

  await deliver({
    from: process.env.EMAIL_FROM,
    to: email,
    subject: `${first} has asked about the price on booking ${code}`,
    html,
    text: `Hello ${name},\n\n`
      + `${workerName || 'Your professional'} would like to add ${naira} to booking ${code}.\n\n`
      + `Their reason: ${reason}\n\n`
      + `${newTotal ? `Expected total if you accept: ${newTotal}\n\n` : ''}`
      + `Nobody is travelling until you answer, and you can say no. The original price stands.\n\n`
      + `${ceiling} is the most a professional can ever add, they can only ask once, and they cannot `
      + `set off until you agree.\n\n`
      + `${trackUrl ? `Accept or decline: ${trackUrl}\n\n` : ''}`
      + `Not sure? Reply to this email or call ${SUPPORT_PHONE}.`,
  });
  logger.info(`Price adjustment email sent to ${email} for ${code} (${naira})`);
};

/**
 * "You told us something was wrong with the money, and here is our answer."
 *
 * REFUNDS ARE MANUAL AND THIS EMAIL SAYS SO WITHOUT SAYING IT. It never claims
 * money has moved — it says what EBUTECH decided and, where a refund is owed,
 * that it is being sent and roughly when. An automatic refund rail does not
 * exist in this product on purpose: a refund is somebody checking what actually
 * happened on a job, and a one-click button on an admin screen is how a wrong
 * one gets issued at speed.
 */
const sendClientRefundDecisionEmail = async ({
  name, email, code, kindLabel, outcome, amount, note, trackUrl,
}) => {
  const naira = amount ? '₦' + Number(amount).toLocaleString('en-NG') : null;
  const upheld = outcome === 'refund' || outcome === 'upheld';

  const headline = outcome === 'refund'
    ? `A refund of ${naira} is on its way`
    : upheld ? 'We have sorted this out' : 'We have looked into this';

  const bodyHtml = `
    <p style="margin:0 0 4px;font-size:13px;font-weight:700;color:${COLOR.gold};text-transform:uppercase;letter-spacing:0.6px;font-family:${FONT_STACK};">
      Your report · booking ${esc(code)}
    </p>
    <h1 style="margin:0 0 18px;font-size:24px;font-weight:700;color:${COLOR.text};letter-spacing:-0.3px;font-family:${FONT_STACK};">
      ${esc(headline)}
    </h1>
    <p style="margin:0 0 20px;font-size:15px;color:${COLOR.textSoft};line-height:1.7;font-family:${FONT_STACK};">
      Thank you for telling us${kindLabel ? `. You reported: <strong style="color:${COLOR.text};">${esc(kindLabel)}</strong>` : ''}.
      A person at EBUTECH has looked at your job and what was charged on it.
    </p>

    ${note ? `
    <div style="background:${COLOR.goldBg};border-radius:12px;padding:18px 20px;margin:0 0 22px;">
      <p style="margin:0 0 6px;font-size:12px;font-weight:700;color:${COLOR.textSoft};text-transform:uppercase;letter-spacing:0.6px;font-family:${FONT_STACK};">What we found</p>
      <p style="margin:0;font-size:14.5px;color:${COLOR.text};line-height:1.7;font-family:${FONT_STACK};">${esc(note)}</p>
    </div>` : ''}

    ${outcome === 'refund' ? `
    <div style="border:1px solid ${COLOR.border};border-radius:12px;padding:16px 18px;margin:0 0 22px;">
      <p style="margin:0 0 6px;font-size:12px;font-weight:700;color:${COLOR.textSoft};text-transform:uppercase;letter-spacing:0.6px;font-family:${FONT_STACK};">Your refund</p>
      <p style="margin:0;font-size:14.5px;color:${COLOR.text};line-height:1.7;font-family:${FONT_STACK};">
        <strong>${naira}</strong> is being returned to the account you paid from. Bank transfers
        usually land within 3–5 working days. We will not ask you for your bank details to do
        this. If anyone does, that is not us.
      </p>
    </div>` : ''}

    <p style="margin:0;font-size:14.5px;color:${COLOR.textSoft};line-height:1.7;font-family:${FONT_STACK};">
      Still not right? Reply to this email or call
      <a href="tel:${SUPPORT_PHONE_TEL}" style="color:${COLOR.gold};text-decoration:none;">${SUPPORT_PHONE}</a>.
      ${trackUrl ? `You can also <a href="${esc(trackUrl)}" style="color:${COLOR.gold};text-decoration:none;">open your booking</a>.` : ''}
    </p>`;

  const html = emailShell({ preheader: `${headline}, booking ${code}`, bodyHtml });

  await deliver({
    from: process.env.EMAIL_FROM,
    to: email,
    subject: outcome === 'refund'
      ? `Refund of ${naira} on your EBUTECH booking ${code}`
      : `We have looked into your report on booking ${code}`,
    html,
    text: `Hello ${name},\n\n${headline}.\n\n`
      + `${kindLabel ? `You reported: ${kindLabel}\n` : ''}`
      + `${note ? `\nWhat we found: ${note}\n` : ''}`
      + `${outcome === 'refund'
        ? `\n${naira} is being returned to the account you paid from. Bank transfers usually land `
          + 'within 3-5 working days. We will not ask you for your bank details to do this.\n'
        : ''}`
      + `\nStill not right? Reply to this email or call ${SUPPORT_PHONE}.`,
  });
  logger.info(`Refund decision email sent to ${email} for ${code} (${outcome})`);
};

const sendClientAdditionalChargeEmail = async ({
  name, email, amount, serviceName, workerName, code, note, checkoutUrl, manual, trackUrl,
}) => {
  const naira = '₦' + Number(amount || 0).toLocaleString('en-NG');

  const bodyHtml = `
    <p style="margin:0 0 4px;font-size:13px;font-weight:700;color:${COLOR.gold};text-transform:uppercase;letter-spacing:0.6px;font-family:${FONT_STACK};">
      Extra work on booking ${code}
    </p>
    <h1 style="margin:0 0 18px;font-size:24px;font-weight:700;color:${COLOR.text};letter-spacing:-0.3px;font-family:${FONT_STACK};">
      Hello, ${name}
    </h1>
    <p style="margin:0 0 20px;font-size:15px;color:${COLOR.textSoft};line-height:1.7;font-family:${FONT_STACK};">
      ${workerName ? workerName.split(' ')[0] : 'Your professional'} reported doing work on your job
      that was not on the original booking. <strong style="color:${COLOR.text};">EBUTECH has reviewed
      and approved it</strong>, and there is an additional amount to settle.
    </p>

    <div style="background:${COLOR.goldBg};border-radius:12px;padding:18px 20px;margin:0 0 22px;">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
        <tr>
          <td style="font-size:14px;color:${COLOR.textSoft};font-family:${FONT_STACK};">Extra work</td>
          <td style="font-size:15px;font-weight:700;color:${COLOR.text};text-align:right;font-family:${FONT_STACK};">${serviceName || 'Additional work'}</td>
        </tr>
        <tr>
          <td style="padding-top:8px;font-size:14px;color:${COLOR.textSoft};font-family:${FONT_STACK};">Amount</td>
          <td style="padding-top:8px;font-size:19px;font-weight:800;color:${COLOR.text};text-align:right;font-family:${FONT_STACK};">${naira}</td>
        </tr>
      </table>
      ${note ? `<p style="margin:12px 0 0;font-size:13.5px;color:${COLOR.textSoft};line-height:1.6;font-family:${FONT_STACK};">${note}</p>` : ''}
    </div>

    <p style="margin:0 0 18px;font-size:15px;color:${COLOR.textSoft};line-height:1.7;font-family:${FONT_STACK};">
      Your original payment and receipt are unchanged. This is a separate amount for the extra work only.
    </p>

    ${checkoutUrl ? `
    <div style="text-align:center;margin:0 0 22px;">
      <a href="${esc(checkoutUrl)}" style="display:inline-block;background:${COLOR.gold};color:#1a1a1a;font-weight:700;font-size:15px;text-decoration:none;padding:13px 28px;border-radius:9px;font-family:${FONT_STACK};">Pay ${naira}</a>
    </div>` : ''}
    ${manualPayBlock(manual)}

    <!-- The one sentence that keeps this distinguishable from the fraud every
         client is warned about. -->
    <div style="border:1px solid ${COLOR.border};border-radius:12px;padding:16px 18px;margin:0 0 22px;">
      <p style="margin:0 0 6px;font-size:12px;font-weight:700;color:${COLOR.textSoft};text-transform:uppercase;letter-spacing:0.6px;font-family:${FONT_STACK};">Pay EBUTECH, never a worker</p>
      <p style="margin:0;font-size:13.5px;color:${COLOR.textSoft};line-height:1.65;font-family:${FONT_STACK};">
        This amount is collected by EBUTECH. If anyone asks you to transfer money to them directly,
        that is not us. Please report it.
      </p>
    </div>

    <p style="margin:0;font-size:14.5px;color:${COLOR.textSoft};line-height:1.7;font-family:${FONT_STACK};">
      Does this not look right? Reply to this email or call
      <a href="tel:${SUPPORT_PHONE_TEL}" style="color:${COLOR.gold};text-decoration:none;">${SUPPORT_PHONE}</a>
      and we will look at it again. ${trackUrl ? `You can also <a href="${trackUrl}" style="color:${COLOR.gold};text-decoration:none;">open your booking</a>.` : ''}
    </p>`;

  const html = emailShell({
    preheader: `Extra work on booking ${code}: ${naira}`,
    bodyHtml,
  });

  await deliver({
    from: process.env.EMAIL_FROM,
    to: email,
    subject: `Additional ${naira} on your EBUTECH booking ${code}`,
    html,
    text: `Hello ${name},\n\n`
      + `${workerName || 'Your professional'} reported doing work on booking ${code} that was not on `
      + `the original booking. EBUTECH has reviewed and approved it.\n\n`
      + `Extra work: ${serviceName || 'Additional work'}\nAmount: ${naira}\n`
      + `${note ? `Note: ${note}\n` : ''}`
      + `\nYour original payment and receipt are unchanged. This is a separate amount for the extra work only.\n`
      + `${checkoutUrl ? `\nPay here: ${checkoutUrl}\n` : ''}${manualPayText(manual)}`
      + `\nPAY EBUTECH, NEVER A WORKER. If anyone asks you to transfer money to them directly, that is not us.\n`
      + `\nDoes this not look right? Reply to this email or call ${SUPPORT_PHONE}.`,
  });
  logger.info(`Additional-charge email sent to ${email} for ${code} (${naira})`);
};

const sendClientPaymentReceiptEmail = async ({ name, email, amount, trackUrl }) => {
  const naira = '₦' + Number(amount || 0).toLocaleString('en-NG');
  const bodyHtml = `
    <p style="margin:0 0 4px;font-size:13px;font-weight:700;color:#1c7a41;text-transform:uppercase;letter-spacing:0.6px;font-family:${FONT_STACK};">Payment received</p>
    <h1 style="margin:0 0 14px;font-size:23px;font-weight:700;color:${COLOR.text};letter-spacing:-0.3px;font-family:${FONT_STACK};">Thank you for choosing EBUTECH, ${name}</h1>
    <p style="margin:0 0 16px;font-size:15px;color:${COLOR.textSoft};line-height:1.7;font-family:${FONT_STACK};">
      We've received your payment of <strong>${naira}</strong> and your job is now complete. We'd love your feedback on the professional who served you.
    </p>
    ${trackUrl ? emailButton({ href: trackUrl, label: 'Rate your professional' }) : ''}`;
  await deliver({
    from: process.env.EMAIL_FROM,
    to: email,
    subject: 'Payment received, thank you for choosing EBUTECH',
    html: emailShell({ preheader: `Payment received: ${naira}`, bodyHtml }),
    text: `Thank you for choosing EBUTECH, ${name}.\n\nWe've received your payment of ${naira} and your job is complete.\n${trackUrl ? `\nRate your professional: ${trackUrl}` : ''}`,
  });
  logger.info(`Payment receipt email sent to ${email}`);
};

/* ══════════════════════════════════════════════════════════════════════
   SHOP: an order from the EBUTECH shop has been paid
   ══════════════════════════════════════════════════════════════════════
   The receipt for a product order (the solar tank first). What was bought,
   what it cost, where it is going, and a link back to the order in the
   account, where its progress (packed, on its way, delivered) is shown.
   Every figure is the ORDER's, copied when it was placed, so this email and
   the order page can never disagree. */
const sendShopOrderPaidEmail = async ({ name, email, order, orderUrl }) => {
  const naira = (n) => '₦' + Number(n || 0).toLocaleString('en-NG');
  const cell = `padding:7px 0;font-size:15px;color:${COLOR.text};font-family:${FONT_STACK};`;
  const soft = `padding:7px 0;font-size:14px;color:${COLOR.textSoft};font-family:${FONT_STACK};`;
  const lines = (order.items || []).map((l) => `
      <tr>
        <td style="${cell}">${esc(l.name)}${l.qty > 1 ? ` <span style="color:${COLOR.textSoft};">× ${l.qty}</span>` : ''}</td>
        <td align="right" style="${cell}white-space:nowrap;">${naira(l.lineNaira)}</td>
      </tr>`).join('');
  const d = order.delivery || {};
  const bodyHtml = `
    <p style="margin:0 0 4px;font-size:13px;font-weight:700;color:#1c7a41;text-transform:uppercase;letter-spacing:0.6px;font-family:${FONT_STACK};">Order paid</p>
    <h1 style="margin:0 0 14px;font-size:23px;font-weight:700;color:${COLOR.text};letter-spacing:-0.3px;font-family:${FONT_STACK};">Thank you, ${esc(name)}</h1>
    <p style="margin:0 0 18px;font-size:15px;color:${COLOR.textSoft};line-height:1.7;font-family:${FONT_STACK};">
      We have your payment for order <strong style="color:${COLOR.text};">${esc(order.number)}</strong>. We will tell you when it is packed and on its way.
    </p>
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 6px;">
      ${lines}
      <tr><td style="${soft}">Delivery</td><td align="right" style="${soft}white-space:nowrap;">${order.deliveryNaira ? naira(order.deliveryNaira) : 'Free'}</td></tr>
      <tr>
        <td style="${cell}font-weight:700;">Total paid</td>
        <td align="right" style="${cell}font-weight:700;white-space:nowrap;">${naira(order.totalNaira)}</td>
      </tr>
    </table>
    <p style="margin:18px 0 0;font-size:14px;color:${COLOR.textSoft};line-height:1.7;font-family:${FONT_STACK};">
      Delivering to ${esc(d.name)}, ${esc(d.address)}, ${esc(d.state)}.
    </p>
    ${orderUrl ? emailButton({ href: orderUrl, label: 'See your order' }) : ''}`;
  await deliver({
    from: process.env.EMAIL_FROM,
    to: email,
    subject: `Order ${order.number} is paid. Thank you for buying from EBUTECH`,
    html: emailShell({ preheader: `Order ${order.number}: ${naira(order.totalNaira)} paid`, bodyHtml }),
    text: `Thank you, ${name}.\n\nWe have your payment for order ${order.number}.\n\n`
      + (order.items || []).map((l) => `${l.name}${l.qty > 1 ? ` x ${l.qty}` : ''}: ${naira(l.lineNaira)}`).join('\n')
      + `\nDelivery: ${order.deliveryNaira ? naira(order.deliveryNaira) : 'Free'}`
      + `\nTotal paid: ${naira(order.totalNaira)}\n`
      + `\nDelivering to ${d.name}, ${d.address}, ${d.state}.\n`
      + (orderUrl ? `\nSee your order: ${orderUrl}\n` : '')
      + `\nA question about it? Reply to this email or call ${SUPPORT_PHONE}.`,
  });
  logger.info(`Shop order paid email sent to ${email} for ${order.number}`);
};

/* ══════════════════════════════════════════════════════════════════════
   SUPPORT: a conversation needs a person
   ══════════════════════════════════════════════════════════════════════
   Sent when EBUTECH Support hands a conversation to the team (a money,
   refund, safety or fraud message, a question the assistant could not
   answer, or the customer asking for a person). To SUPPORT_EMAIL, else
   ADMIN_EMAIL; skipped quietly when neither is set.

   NO CUSTOMER DETAILS AND NO MESSAGE TEXT: an inbox is read on phones in
   public and forwarded. Why, how urgent, and the link to the inbox, where
   the conversation is behind the team's sign-in. */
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
  const bodyHtml = `
    <p style="margin:0 0 4px;font-size:13px;font-weight:700;color:${urgent ? '#b42318' : '#b54708'};text-transform:uppercase;letter-spacing:0.6px;font-family:${FONT_STACK};">${urgent ? 'Urgent: ' : ''}EBUTECH Support</p>
    <h1 style="margin:0 0 14px;font-size:21px;font-weight:700;color:${COLOR.text};font-family:${FONT_STACK};">${esc(who)} needs a person: ${esc(what)}</h1>
    <p style="margin:0 0 12px;font-size:15px;color:${COLOR.text};line-height:1.7;font-family:${FONT_STACK};">Reply from the Support inbox. The conversation and its history are there.</p>
    ${adminUrl ? emailButton({ href: adminUrl, label: 'Open the Support inbox' }) : ''}`;
  await deliver({
    from: process.env.EMAIL_FROM,
    to,
    subject: `${urgent ? 'URGENT ' : ''}Support: ${what}`,
    html: emailShell({ preheader: `${who} needs a person`, bodyHtml }),
    text: `${who} needs a person: ${what}.

Reply from the Support inbox${adminUrl ? `: ${adminUrl}` : '.'}
`,
  });
};

/* ══════════════════════════════════════════════════════════════════════
   SHOP: a new paid order, for the office
   ══════════════════════════════════════════════════════════════════════
   The buyer has their receipt (above); this is the other half: somebody at
   EBUTECH has a parcel to pack. Who, what, where, and the link to the
   dashboard. Sent to ADMIN_EMAIL; skipped quietly when that is not set. */
const sendShopOrderAdminEmail = async ({ order, adminUrl }) => {
  if (!process.env.ADMIN_EMAIL) return;
  const naira = (n) => '₦' + Number(n || 0).toLocaleString('en-NG');
  const d = order.delivery || {};
  const lines = (order.items || []).map((l) => `${l.name} x ${l.qty}: ${naira(l.lineNaira)}`);
  const bodyHtml = `
    <p style="margin:0 0 4px;font-size:13px;font-weight:700;color:#1c7a41;text-transform:uppercase;letter-spacing:0.6px;font-family:${FONT_STACK};">New paid order</p>
    <h1 style="margin:0 0 14px;font-size:23px;font-weight:700;color:${COLOR.text};font-family:${FONT_STACK};">${esc(order.number)}: ${esc(naira(order.totalNaira))}</h1>
    <p style="margin:0 0 12px;font-size:15px;color:${COLOR.text};line-height:1.7;font-family:${FONT_STACK};">${lines.map(esc).join('<br>')}</p>
    <p style="margin:0 0 12px;font-size:14px;color:${COLOR.textSoft};line-height:1.7;font-family:${FONT_STACK};">
      Deliver to <strong style="color:${COLOR.text};">${esc(d.name)}</strong>, ${esc(d.phone)}<br>${esc(d.address)}, ${esc(d.state)}${d.notes ? `<br><em>${esc(d.notes)}</em>` : ''}
    </p>
    ${adminUrl ? emailButton({ href: adminUrl, label: 'Open the dashboard' }) : ''}`;
  await deliver({
    from: process.env.EMAIL_FROM,
    to: process.env.ADMIN_EMAIL,
    subject: `Store order ${order.number} paid: ${naira(order.totalNaira)}`,
    html: emailShell({ preheader: `${order.number} is paid and needs packing`, bodyHtml }),
    text: `New paid order ${order.number}: ${naira(order.totalNaira)}\n\n${lines.join('\n')}\n\n`
      + `Deliver to ${d.name}, ${d.phone}\n${d.address}, ${d.state}${d.notes ? `\n${d.notes}` : ''}\n`
      + (adminUrl ? `\nDashboard: ${adminUrl}\n` : ''),
  });
  logger.info(`Shop admin alert sent for ${order.number}`);
};

/**
 * PAYMENTS NEED A PERSON. Sent to ADMIN_EMAIL when money arrived that could
 * not be applied automatically (a different amount, a bill already paid
 * another way, a payment nobody can match), when a webhook keeps failing, or
 * when a wallet's balance and its ledger disagree. Says what and where to
 * look; never an account number, never a secret.
 */
const sendPaymentsAlertEmail = async ({ title, lines = [], adminUrl }) => {
  if (!process.env.ADMIN_EMAIL) return;
  const bodyHtml = `
    <p style="margin:0 0 4px;font-size:13px;font-weight:700;color:#b54708;text-transform:uppercase;letter-spacing:0.6px;font-family:${FONT_STACK};">Payments need attention</p>
    <h1 style="margin:0 0 14px;font-size:21px;font-weight:700;color:${COLOR.text};font-family:${FONT_STACK};">${esc(title)}</h1>
    <p style="margin:0 0 12px;font-size:15px;color:${COLOR.text};line-height:1.7;font-family:${FONT_STACK};">${lines.map(esc).join('<br>')}</p>
    ${adminUrl ? emailButton({ href: adminUrl, label: 'Open payments review' }) : ''}`;
  await deliver({
    from: process.env.EMAIL_FROM,
    to: process.env.ADMIN_EMAIL,
    subject: `Payments: ${title}`,
    html: emailShell({ preheader: title, bodyHtml }),
    text: `${title}\n\n${lines.join('\n')}\n` + (adminUrl ? `\nReview: ${adminUrl}\n` : ''),
  });
};

/* ══════════════════════════════════════════════════════════════════════
   THE COMPANY ACCOUNT (models/PaymentSettings.js), to ADMIN_EMAIL only
   ══════════════════════════════════════════════════════════════════════ */
const maskNumber = (n) => {
  const d = String(n || '').replace(/\D/g, '');
  return d.length > 4 ? `${'*'.repeat(d.length - 4)}${d.slice(-4)}` : d;
};

/** The one-time code that makes a new company account real. */
const sendPaymentAccountVerifyEmail = async ({ code, link, bankName, accountNumber, accountName, bankVerified, requestedBy, minutes }) => {
  if (!process.env.ADMIN_EMAIL) throw new Error('ADMIN_EMAIL is not set');
  const bodyHtml = `
    <p style="margin:0 0 4px;font-size:13px;font-weight:700;color:#b54708;text-transform:uppercase;letter-spacing:0.6px;font-family:${FONT_STACK};">Confirm the company account</p>
    <h1 style="margin:0 0 14px;font-size:21px;font-weight:700;color:${COLOR.text};font-family:${FONT_STACK};">Is this EBUTECH's account?</h1>
    <p style="margin:0 0 12px;font-size:15px;color:${COLOR.text};line-height:1.7;font-family:${FONT_STACK};">
      ${esc(requestedBy || 'An admin')} asked to make this the account clients pay into while Paystack is off:<br>
      <strong>${esc(bankName)}</strong>, account ending <strong>${esc(maskNumber(accountNumber))}</strong>, <strong>${esc(accountName)}</strong>
      ${bankVerified ? '<br>The bank confirmed the account name.' : '<br>The bank could not be asked to confirm the name, so check it yourself.'}
    </p>
    <p style="margin:0 0 6px;font-size:13px;color:${COLOR.textSoft};font-family:${FONT_STACK};">Your code</p>
    <p style="margin:0 0 18px;font-size:30px;font-weight:800;letter-spacing:6px;color:${COLOR.text};font-family:${FONT_STACK};">${esc(code)}</p>
    ${emailButton({ href: link, label: 'Review and confirm' })}
    <p style="margin:16px 0 0;font-size:13px;color:${COLOR.textSoft};line-height:1.6;font-family:${FONT_STACK};">
      It works for ${esc(String(minutes))} minutes, only for a signed-in main admin. If you did not ask for this, do nothing: the account is not changed, and someone may have your admin password.
    </p>`;
  await deliver({
    from: process.env.EMAIL_FROM,
    to: process.env.ADMIN_EMAIL,
    subject: 'Confirm the EBUTECH company account',
    html: emailShell({ preheader: `Your code is ${code}`, bodyHtml }),
    text: `Confirm the EBUTECH company account\n\n${requestedBy || 'An admin'} asked to make ${bankName}, account ending ${maskNumber(accountNumber)}, ${accountName} the account clients pay into while Paystack is off.\n\nYour code: ${code}\nReview and confirm: ${link}\n\nIt works for ${minutes} minutes, only for a signed-in main admin. If you did not ask for this, do nothing.\n`,
  });
};

/** Something about how EBUTECH takes money changed. Always sent. */
const sendPaymentSettingsNoticeEmail = async ({ title, lines = [], adminUrl }) => {
  if (!process.env.ADMIN_EMAIL) return;
  const bodyHtml = `
    <p style="margin:0 0 4px;font-size:13px;font-weight:700;color:#b54708;text-transform:uppercase;letter-spacing:0.6px;font-family:${FONT_STACK};">Payment settings changed</p>
    <h1 style="margin:0 0 14px;font-size:21px;font-weight:700;color:${COLOR.text};font-family:${FONT_STACK};">${esc(title)}</h1>
    <p style="margin:0 0 12px;font-size:15px;color:${COLOR.text};line-height:1.7;font-family:${FONT_STACK};">${lines.map(esc).join('<br>')}</p>
    ${adminUrl ? emailButton({ href: adminUrl, label: 'Open payment settings' }) : ''}
    <p style="margin:16px 0 0;font-size:13px;color:${COLOR.textSoft};line-height:1.6;font-family:${FONT_STACK};">If this was not you, sign in and change it back, then change the admin passwords.</p>`;
  await deliver({
    from: process.env.EMAIL_FROM,
    to: process.env.ADMIN_EMAIL,
    subject: `Payments: ${title}`,
    html: emailShell({ preheader: title, bodyHtml }),
    text: `${title}\n\n${lines.join('\n')}\n${adminUrl ? `\n${adminUrl}\n` : ''}\nIf this was not you, sign in and change it back, then change the admin passwords.\n`,
  });
};

/* ══════════════════════════════════════════════════════════════════════
   WORKER — payout being processed / paid (amount shown in USD, like X)
   ══════════════════════════════════════════════════════════════════════ */
const sendWorkerPayoutEmail = async ({ name, email, amountUsd, status, portalUrl }) => {
  const usd = '$' + Number(amountUsd || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const isPaid = status === 'paid';
  const eyebrow = isPaid ? 'Payout sent' : 'Payout processing';
  const headline = isPaid ? `Your payout has been sent 🎉` : `Your payout is being processed 🎉`;
  const line = isPaid
    ? `We've sent <strong>${usd}</strong> to your account. Thank you for your great work with EBUTECH.`
    : `A payout of <strong>${usd}</strong> is being processed and will be deposited to your account within 2 business days.`;
  const bodyHtml = `
    <p style="margin:0 0 4px;font-size:13px;font-weight:700;color:${COLOR.gold};text-transform:uppercase;letter-spacing:0.6px;font-family:${FONT_STACK};">${eyebrow}</p>
    <h1 style="margin:0 0 14px;font-size:23px;font-weight:700;color:${COLOR.text};letter-spacing:-0.3px;font-family:${FONT_STACK};">${headline}</h1>
    <div style="background:${COLOR.goldBg};border-radius:12px;padding:22px 20px;margin:0 0 18px;text-align:center;">
      <p style="margin:0 0 4px;font-size:12px;font-weight:700;color:${COLOR.textSoft};text-transform:uppercase;letter-spacing:0.6px;font-family:${FONT_STACK};">Payout</p>
      <p style="margin:0;font-size:32px;font-weight:800;color:${COLOR.text};font-family:${FONT_STACK};">${usd}</p>
    </div>
    <p style="margin:0 0 8px;font-size:15px;color:${COLOR.textSoft};line-height:1.7;font-family:${FONT_STACK};">Hello ${name || 'there'}, ${line}</p>
    ${portalUrl ? emailButton({ href: portalUrl, label: 'View your earnings' }) : ''}`;
  await deliver({
    from: process.env.EMAIL_FROM,
    to: email,
    subject: isPaid ? `Payout sent: ${usd} | EBUTECH` : `Payout processing: ${usd} | EBUTECH`,
    html: emailShell({ preheader: `${eyebrow}: ${usd}`, bodyHtml }),
    text: `${headline}\n\nHello ${name || 'there'}, ${isPaid ? `we've sent ${usd} to your account.` : `a payout of ${usd} is being processed and will arrive within 2 business days.`}\n${portalUrl ? `\nView your earnings: ${portalUrl}` : ''}`,
  });
  logger.info(`Payout email (${status}) sent to ${email}: ${usd}`);
};

/* ══════════════════════════════════════════════════════════════════════
   WORKER — the payout account was set or changed
   This is a SECURITY notice, not a receipt, and it is written like one. It
   goes out on every change including the worker's own, because the whole
   value of it is reaching a worker whose session someone else is sitting in:
   an attacker who redirects a payout cannot stop this landing in the real
   worker's inbox. Carries the last four digits only, and no amounts.
   ══════════════════════════════════════════════════════════════════════ */
const sendPayoutAccountChangedEmail = async ({ name, email, bankName, last4, isChange, holdUntil }) => {
  const verb = isChange ? 'changed' : 'set up';
  const when = holdUntil
    ? new Date(holdUntil).toLocaleString('en-NG', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
    : null;
  const bodyHtml = `
    <p style="margin:0 0 4px;font-size:13px;font-weight:700;color:${COLOR.gold};text-transform:uppercase;letter-spacing:0.6px;font-family:${FONT_STACK};">Security notice</p>
    <h1 style="margin:0 0 14px;font-size:23px;font-weight:700;color:${COLOR.text};letter-spacing:-0.3px;font-family:${FONT_STACK};">Your payout account was ${verb}</h1>
    <p style="margin:0 0 18px;font-size:15px;color:${COLOR.textSoft};line-height:1.7;font-family:${FONT_STACK};">Hello ${name || 'there'}, the bank account EBUTECH sends your payouts to was just ${verb}.</p>
    <div style="background:${COLOR.goldBg};border-radius:12px;padding:18px 20px;margin:0 0 18px;text-align:center;font-family:${FONT_STACK};">
      <p style="margin:0;font-size:18px;font-weight:800;color:${COLOR.text};">${bankName || 'Bank'} &middot; ****${last4 || ''}</p>
    </div>
    ${when ? `<p style="margin:0 0 18px;font-size:15px;color:${COLOR.textSoft};line-height:1.7;font-family:${FONT_STACK};">For your protection, payouts are paused until <strong style="color:${COLOR.text};">${when}</strong> while this change settles.</p>` : ''}
    <p style="margin:0 0 8px;font-size:15px;color:${COLOR.text};line-height:1.7;font-family:${FONT_STACK};"><strong>If this was not you, contact EBUTECH immediately.</strong> Someone may have access to your account.</p>
    <p style="margin:18px 0 0;font-size:13px;color:${COLOR.textSoft};line-height:1.6;font-family:${FONT_STACK};">EBUTECH will never ask you for your PIN, by phone, email or message.</p>`;
  await deliver({
    from: process.env.EMAIL_FROM,
    to: email,
    subject: `Security: your payout account was ${verb} | EBUTECH`,
    html: emailShell({ preheader: `Your EBUTECH payout account was ${verb}`, bodyHtml }),
    text: `Your payout account was ${verb}.\n\nHello ${name || 'there'}, the bank account EBUTECH sends your payouts to was just ${verb}: ${bankName || 'Bank'} ****${last4 || ''}.\n${when ? `\nFor your protection, payouts are paused until ${when} while this change settles.\n` : ''}\nIF THIS WAS NOT YOU, CONTACT EBUTECH IMMEDIATELY.\n\nEBUTECH will never ask you for your PIN.`,
  });
  logger.info(`Payout-account ${verb} notice sent to ${email}`);
};

/* ══════════════════════════════════════════════════════════════════════
   CLIENT — "find my bookings" recovery list
   Clients have no accounts, so a reinstalled app loses their tracking codes.
   This is the recovery path: the list only ever goes to the address that owns
   the bookings, never back over the API.
   ══════════════════════════════════════════════════════════════════════ */
const STAGE_WORDS = {
  requested: 'Received', assigned: 'Professional assigned', en_route: 'On the way',
  arrived: 'Arrived', in_progress: 'In progress', completed: 'Completed',
  awaiting_payment: 'Awaiting payment', paid: 'Paid', closed: 'Closed', cancelled: 'Cancelled',
};

const sendClientBookingsList = async ({ email, bookings = [], trackUrl }) => {
  const rows = bookings.map((b) => {
    const when = b.createdAt ? new Date(b.createdAt).toLocaleDateString('en-NG', { day: 'numeric', month: 'short', year: 'numeric' }) : '';
    return `<tr>
      <td style="padding:12px 0;border-bottom:1px solid ${COLOR.border};font-family:${FONT_STACK};">
        <p style="margin:0;font-size:15px;font-weight:700;color:${COLOR.text};letter-spacing:1px;">${b.code}</p>
        <p style="margin:3px 0 0;font-size:13px;color:${COLOR.textSoft};">${b.service || 'Service'}${b.state ? ` · ${b.state}` : ''}${when ? ` · ${when}` : ''}</p>
      </td>
      <td style="padding:12px 0;border-bottom:1px solid ${COLOR.border};text-align:right;font-family:${FONT_STACK};">
        <span style="font-size:12px;font-weight:700;color:${COLOR.gold};">${STAGE_WORDS[b.stage] || b.stage || ''}</span>
      </td>
    </tr>`;
  }).join('');

  const bodyHtml = `
    <p style="margin:0 0 4px;font-size:13px;font-weight:700;color:${COLOR.gold};text-transform:uppercase;letter-spacing:0.6px;font-family:${FONT_STACK};">Your bookings</p>
    <h1 style="margin:0 0 16px;font-size:23px;font-weight:700;color:${COLOR.text};letter-spacing:-0.3px;font-family:${FONT_STACK};">Here are your EBUTECH booking codes</h1>
    <p style="margin:0 0 18px;font-size:15px;color:${COLOR.textSoft};line-height:1.7;font-family:${FONT_STACK};">
      You asked us to send the bookings linked to this email address. Use a code below to track a job in the EBUTECH app or on the website.
    </p>
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0">${rows}</table>
    ${trackUrl ? emailButton({ href: trackUrl, label: 'Track a booking' }) : ''}
    <p style="margin:18px 0 0;font-size:12.5px;color:${COLOR.textSoft};line-height:1.7;font-family:${FONT_STACK};">
      If you didn't request this, you can ignore this email. Nothing has changed on your bookings.
    </p>`;

  await deliver({
    from: process.env.EMAIL_FROM,
    to: email,
    subject: 'Your EBUTECH booking codes',
    html: emailShell({ preheader: `${bookings.length} booking${bookings.length === 1 ? '' : 's'} found`, bodyHtml }),
    text: `Your EBUTECH bookings:\n\n${bookings.map((b) => `${b.code}, ${b.service || 'Service'} (${STAGE_WORDS[b.stage] || b.stage})`).join('\n')}\n\nTrack a booking: ${trackUrl || ''}\n\nIf you didn't request this, ignore this email.`,
  });
  logger.info(`Bookings-list email sent to ${email} (${bookings.length} bookings)`);
};

/* ══════════════════════════════════════════════════════════════════════
   WORKER — email verification code (unlocks the app's worker section)
   ══════════════════════════════════════════════════════════════════════ */
const sendWorkerEmailVerification = async ({ name, email, code, minutes = 15 }) => {
  const bodyHtml = `
    <p style="margin:0 0 4px;font-size:13px;font-weight:700;color:${COLOR.gold};text-transform:uppercase;letter-spacing:0.6px;font-family:${FONT_STACK};">Professional access</p>
    <h1 style="margin:0 0 16px;font-size:23px;font-weight:700;color:${COLOR.text};letter-spacing:-0.3px;font-family:${FONT_STACK};">Verify your email to unlock the EBUTECH app</h1>
    <p style="margin:0 0 18px;font-size:15px;color:${COLOR.textSoft};line-height:1.7;font-family:${FONT_STACK};">
      Hello ${name || 'there'}, enter this code in the EBUTECH app to unlock the professional section. It expires in ${minutes} minutes.
    </p>
    <div style="background:${COLOR.goldBg};border-radius:12px;padding:22px 20px;margin:0 0 18px;text-align:center;">
      <p style="margin:0 0 6px;font-size:12px;font-weight:700;color:${COLOR.textSoft};text-transform:uppercase;letter-spacing:0.6px;font-family:${FONT_STACK};">Verification code</p>
      <p style="margin:0;font-size:34px;font-weight:800;color:${COLOR.text};letter-spacing:8px;font-family:${FONT_STACK};">${code}</p>
    </div>
    <p style="margin:0 0 6px;font-size:13px;color:${COLOR.textSoft};line-height:1.7;font-family:${FONT_STACK};">
      This code only unlocks the professional section of the app. You'll still sign in with your Worker Number and PIN.
    </p>
    <p style="margin:0;font-size:13px;color:${COLOR.textSoft};line-height:1.7;font-family:${FONT_STACK};">
      Never share this code, your Worker Number, or your PIN with anyone, including anyone claiming to be from EBUTECH. If you didn't request this, ignore this email and tell us.
    </p>`;

  await deliver({
    from: process.env.EMAIL_FROM,
    to: email,
    subject: `${code} is your EBUTECH verification code`,
    html: emailShell({ preheader: `Your code is ${code}`, bodyHtml }),
    text: `Hello ${name || 'there'},\n\nYour EBUTECH verification code is ${code}. It expires in ${minutes} minutes.\n\nThis code only unlocks the professional section of the app. You still sign in with your Worker Number and PIN.\n\nNever share this code, your Worker Number, or your PIN with anyone.`,
  });
  logger.info(`Worker email verification sent to ${email}`);
};

/* ══════════════════════════════════════════════════════════════════════
   WORKER: change PIN. The code that proves the mailbox, and the notice
   afterwards, so a change the worker did not make is seen at once.
   ══════════════════════════════════════════════════════════════════════ */
const sendWorkerPinChangeCode = async ({ name, email, code, minutes = 10 }) => {
  const bodyHtml = `
    <p style="margin:0 0 4px;font-size:13px;font-weight:700;color:${COLOR.gold};text-transform:uppercase;letter-spacing:0.6px;font-family:${FONT_STACK};">Security</p>
    <h1 style="margin:0 0 16px;font-size:23px;font-weight:700;color:${COLOR.text};letter-spacing:-0.3px;font-family:${FONT_STACK};">Your code to change your PIN</h1>
    <p style="margin:0 0 18px;font-size:15px;color:${COLOR.textSoft};line-height:1.7;font-family:${FONT_STACK};">
      Hello ${name || 'there'}, enter this code in EBUTECH to set a new PIN. It expires in ${minutes} minutes.
    </p>
    <div style="background:${COLOR.goldBg};border-radius:12px;padding:22px 20px;margin:0 0 18px;text-align:center;">
      <p style="margin:0 0 6px;font-size:12px;font-weight:700;color:${COLOR.textSoft};text-transform:uppercase;letter-spacing:0.6px;font-family:${FONT_STACK};">Code</p>
      <p style="margin:0;font-size:34px;font-weight:800;color:${COLOR.text};letter-spacing:8px;font-family:${FONT_STACK};">${code}</p>
    </div>
    <p style="margin:0;font-size:13px;color:${COLOR.textSoft};line-height:1.7;font-family:${FONT_STACK};">
      If you did not ask to change your PIN, ignore this email and tell EBUTECH Support. Never share this code with anyone, including anyone claiming to be from EBUTECH.
    </p>`;
  await deliver({
    from: process.env.EMAIL_FROM,
    to: email,
    subject: `${code} is your code to change your EBUTECH PIN`,
    html: emailShell({ preheader: `Your code is ${code}`, bodyHtml }),
    text: `Hello ${name || 'there'},\n\nYour code to change your EBUTECH PIN is ${code}. It expires in ${minutes} minutes.\n\nIf you did not ask for this, ignore this email and tell EBUTECH Support. Never share this code with anyone.`,
  });
  logger.info('Worker PIN change code sent');
};

const sendWorkerPinChangedNotice = async ({ name, email }) => {
  const bodyHtml = `
    <p style="margin:0 0 4px;font-size:13px;font-weight:700;color:${COLOR.gold};text-transform:uppercase;letter-spacing:0.6px;font-family:${FONT_STACK};">Security</p>
    <h1 style="margin:0 0 16px;font-size:23px;font-weight:700;color:${COLOR.text};letter-spacing:-0.3px;font-family:${FONT_STACK};">Your PIN was changed</h1>
    <p style="margin:0 0 18px;font-size:15px;color:${COLOR.textSoft};line-height:1.7;font-family:${FONT_STACK};">
      Hello ${name || 'there'}, the PIN on your EBUTECH professional account was just changed. Every other device was signed out.
    </p>
    <p style="margin:0;font-size:13px;color:${COLOR.textSoft};line-height:1.7;font-family:${FONT_STACK};">
      If this was not you, contact EBUTECH Support straight away so we can lock your account.
    </p>`;
  await deliver({
    from: process.env.EMAIL_FROM,
    to: email,
    subject: 'Your EBUTECH PIN was changed',
    html: emailShell({ preheader: 'Your PIN was just changed', bodyHtml }),
    text: `Hello ${name || 'there'},\n\nThe PIN on your EBUTECH professional account was just changed, and every other device was signed out.\n\nIf this was not you, contact EBUTECH Support straight away.`,
  });
  logger.info('Worker PIN changed notice sent');
};

/* ══════════════════════════════════════════════════════════════════════
   CLIENT — password reset code (email sign-in)
   ══════════════════════════════════════════════════════════════════════ */
const sendClientPasswordResetCode = async ({ name, email, code, minutes = 15 }) => {
  const bodyHtml = `
    <p style="margin:0 0 4px;font-size:13px;font-weight:700;color:${COLOR.gold};text-transform:uppercase;letter-spacing:0.6px;font-family:${FONT_STACK};">Password reset</p>
    <h1 style="margin:0 0 16px;font-size:23px;font-weight:700;color:${COLOR.text};letter-spacing:-0.3px;font-family:${FONT_STACK};">Reset your EBUTECH password</h1>
    <p style="margin:0 0 18px;font-size:15px;color:${COLOR.textSoft};line-height:1.7;font-family:${FONT_STACK};">
      Hello ${name || 'there'}, enter this code in the EBUTECH app to set a new password. It expires in ${minutes} minutes.
    </p>
    <div style="background:${COLOR.goldBg};border-radius:12px;padding:22px 20px;margin:0 0 18px;text-align:center;">
      <p style="margin:0 0 6px;font-size:12px;font-weight:700;color:${COLOR.textSoft};text-transform:uppercase;letter-spacing:0.6px;font-family:${FONT_STACK};">Reset code</p>
      <p style="margin:0;font-size:34px;font-weight:800;color:${COLOR.text};letter-spacing:8px;font-family:${FONT_STACK};">${code}</p>
    </div>
    <p style="margin:0;font-size:13px;color:${COLOR.textSoft};line-height:1.7;font-family:${FONT_STACK};">
      If you didn't request this, you can safely ignore this email. Your password will not change. Never share this code with anyone, including anyone claiming to be from EBUTECH.
    </p>`;

  await deliver({
    from: process.env.EMAIL_FROM,
    to: email,
    subject: `${code} is your EBUTECH password reset code`,
    html: emailShell({ preheader: `Your reset code is ${code}`, bodyHtml }),
    text: `Hello ${name || 'there'},\n\nYour EBUTECH password reset code is ${code}. It expires in ${minutes} minutes.\n\nIf you didn't request this, ignore this email. Your password will not change. Never share this code with anyone.`,
  });
  logger.info(`Client password-reset code sent to ${email}`);
};

/* ══════════════════════════════════════════════════════════════════════
   CLIENT — forgot your EBUPAY PIN

   A LINK, NOT A CODE, and that is the difference from the reset above. A
   six-digit code read out over the phone is a code somebody else can be
   talked into reading out; a link only works in the inbox it landed in.
   Since this is the one control between an unlocked phone and the money,
   it is the stricter of the two mechanisms and the shorter-lived.

   The token rides in the URL FRAGMENT (walletController builds it), which
   browsers never send to a server. Nothing here may move it into the path
   or the query — that would put it in access logs and Referer headers.
   ══════════════════════════════════════════════════════════════════════ */
const sendClientWalletPinResetEmail = async ({ name, email, resetUrl, minutes = 30 }) => {
  const bodyHtml = `
    <p style="margin:0 0 4px;font-size:13px;font-weight:700;color:${COLOR.gold};text-transform:uppercase;letter-spacing:0.6px;font-family:${FONT_STACK};">EBUPAY</p>
    <h1 style="margin:0 0 16px;font-size:23px;font-weight:700;color:${COLOR.text};letter-spacing:-0.3px;font-family:${FONT_STACK};">Change your payment PIN</h1>
    <p style="margin:0 0 18px;font-size:15px;color:${COLOR.textSoft};line-height:1.7;font-family:${FONT_STACK};">
      Hello ${name || 'there'}, use the button below to set a new EBUPAY PIN. The link expires in ${minutes} minutes and works once.
    </p>
    ${emailButton({ href: resetUrl, label: 'Set a new PIN' })}
    <p style="margin:18px 0 0;font-size:13px;color:${COLOR.textSoft};line-height:1.7;font-family:${FONT_STACK};">
      Your balance is untouched until a new PIN is set. If you didn't ask for this, ignore this email and your current PIN keeps working. EBUTECH will never ask you for your PIN.
    </p>`;

  await deliver({
    from: process.env.EMAIL_FROM,
    to: email,
    subject: 'Change your EBUPAY payment PIN',
    html: emailShell({ preheader: 'Set a new EBUPAY PIN', bodyHtml }),
    text: `Hello ${name || 'there'},\n\nSet a new EBUPAY payment PIN here:\n${resetUrl}\n\nThe link expires in ${minutes} minutes and works once. If you didn't ask for this, ignore this email. Your current PIN keeps working. EBUTECH will never ask you for your PIN.`,
  });
  logger.info(`EBUPAY PIN reset link sent to ${email}`);
};

/* ══════════════════════════════════════════════════════════════════════
   CLIENT — welcome (sent when an account is created with email)
   ══════════════════════════════════════════════════════════════════════ */
const sendClientWelcomeEmail = async ({ name, email }) => {
  const bodyHtml = `
    <p style="margin:0 0 4px;font-size:13px;font-weight:700;color:${COLOR.gold};text-transform:uppercase;letter-spacing:0.6px;font-family:${FONT_STACK};">Welcome</p>
    <h1 style="margin:0 0 16px;font-size:24px;font-weight:700;color:${COLOR.text};letter-spacing:-0.3px;font-family:${FONT_STACK};">Welcome to EBUTECH${name ? `, ${name}` : ''}</h1>
    <p style="margin:0 0 18px;font-size:15px;color:${COLOR.textSoft};line-height:1.7;font-family:${FONT_STACK};">
      Your account is ready. You can now book verified electricians, plumbers, cleaners and other professionals, and track each one to your door.
    </p>
    <p style="margin:0;font-size:13px;color:${COLOR.textSoft};line-height:1.7;font-family:${FONT_STACK};">
      If you didn't create this account, please ignore this email or contact us.
    </p>`;
  await deliver({
    from: process.env.EMAIL_FROM,
    to: email,
    subject: 'Welcome to EBUTECH',
    html: emailShell({ preheader: 'Your EBUTECH account is ready', bodyHtml }),
    text: `Welcome to EBUTECH${name ? `, ${name}` : ''}.\n\nYour account is ready. You can now book verified professionals and track each one to your door.\n\nIf you didn't create this account, please ignore this email.`,
  });
  logger.info(`Client welcome email sent to ${email}`);
};

/* ══════════════════════════════════════════════════════════════════════
   CLIENT — verify your email (code + magic link)
   ══════════════════════════════════════════════════════════════════════ */
const sendClientEmailVerification = async ({ name, email, code, link, minutes = 30 }) => {
  const bodyHtml = `
    <p style="margin:0 0 4px;font-size:13px;font-weight:700;color:${COLOR.gold};text-transform:uppercase;letter-spacing:0.6px;font-family:${FONT_STACK};">Verify your email</p>
    <h1 style="margin:0 0 16px;font-size:23px;font-weight:700;color:${COLOR.text};letter-spacing:-0.3px;font-family:${FONT_STACK};">Confirm your email address</h1>
    <p style="margin:0 0 18px;font-size:15px;color:${COLOR.textSoft};line-height:1.7;font-family:${FONT_STACK};">
      Hello ${name || 'there'}, welcome to EBUTECH. Confirm this is your email to start booking. Tap the button below, or enter this code in the app. It expires in ${minutes} minutes.
    </p>
    <div style="background:${COLOR.goldBg};border-radius:12px;padding:22px 20px;margin:0 0 6px;text-align:center;">
      <p style="margin:0 0 6px;font-size:12px;font-weight:700;color:${COLOR.textSoft};text-transform:uppercase;letter-spacing:0.6px;font-family:${FONT_STACK};">Verification code</p>
      <p style="margin:0;font-size:34px;font-weight:800;color:${COLOR.text};letter-spacing:8px;font-family:${FONT_STACK};">${code}</p>
    </div>
    ${link ? emailButton({ href: link, label: 'Verify my email' }) : ''}
    <p style="margin:18px 0 0;font-size:13px;color:${COLOR.textSoft};line-height:1.7;font-family:${FONT_STACK};">
      If you didn't create an EBUTECH account, you can safely ignore this email. Never share this code with anyone.
    </p>`;

  await deliver({
    from: process.env.EMAIL_FROM,
    to: email,
    subject: `${code} is your EBUTECH verification code`,
    html: emailShell({ preheader: `Confirm your email. Your code is ${code}`, bodyHtml }),
    text: `Hello ${name || 'there'},\n\nConfirm your EBUTECH email to start booking.\n\nYour verification code is ${code} (expires in ${minutes} minutes).${link ? `\n\nOr verify with this link:\n${link}` : ''}\n\nIf you didn't create an account, ignore this email. Never share this code.`,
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
};
