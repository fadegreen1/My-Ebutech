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

const EMAIL_USER = (process.env.EMAIL_USER || '').trim();
// Gmail shows App Passwords as "abcd efgh ijkl mnop" (with spaces). If pasted
// verbatim, Gmail rejects the login and no email is ever sent. Strip whitespace
// so a password copied with spaces still authenticates.
const EMAIL_PASS = (process.env.EMAIL_PASS || '').replace(/\s+/g, '');

// Fail fast on a blocked/unreachable port instead of hanging the request for
// the ~2-minute OS default. These are generous enough for a slow mobile link
// but short enough that the port fallback below kicks in quickly.
const SMTP_TIMEOUTS = {
  connectionTimeout: 12000, // TCP connect
  greetingTimeout: 10000,   // wait for the server 220 banner
  socketTimeout: 20000,     // inactivity once connected
};

// Build a transport bound to one specific port.
//   • 465 → implicit TLS  (secure: true)
//   • 587 → STARTTLS      (secure: false + requireTLS so it's never cleartext)
function buildTransport(port) {
  return nodemailer.createTransport({
    host: process.env.EMAIL_HOST,
    port,
    secure: port === 465,
    requireTLS: port !== 465,
    auth: { user: EMAIL_USER, pass: EMAIL_PASS },
    ...SMTP_TIMEOUTS,
  });
}

// Ports to try, configured one first then the alternate. Many mobile/ISP
// networks (notably MTN/Airtel hotspots in Nigeria — the same failure mode the
// .env.example calls out for MongoDB) silently block outbound 587. That shows
// up as "connect ETIMEDOUT <gmail-ip>:587" and no mail is ever delivered.
// Falling back to 465 (implicit TLS) recovers delivery on those networks.
function candidatePorts() {
  const configured = parseInt(process.env.EMAIL_PORT, 10) || 587;
  const alternate = configured === 465 ? 587 : 465;
  return [...new Set([configured, alternate])];
}

// Only connection-level failures are worth retrying on the other port. An auth
// or content error would fail identically on 465, so we surface it immediately.
const RETRYABLE = /ETIMEDOUT|ECONNREFUSED|ECONNRESET|ESOCKET|EHOSTUNREACH|ENETUNREACH|EPIPE|timed?\s*out/i;

// Remember the port that last delivered so we don't re-probe a blocked one on
// every send once we've found the one that works on this network.
let preferredPort = null;

async function robustSendMail(mailOptions) {
  const ports = candidatePorts();
  if (preferredPort) {
    ports.sort((a, b) => (a === preferredPort ? -1 : b === preferredPort ? 1 : 0));
  }

  let lastErr;
  for (let i = 0; i < ports.length; i++) {
    const port = ports[i];
    try {
      const info = await buildTransport(port).sendMail(mailOptions);
      if (preferredPort !== port) {
        preferredPort = port;
        logger.info(`SMTP delivering via ${process.env.EMAIL_HOST}:${port}`);
      }
      return info;
    } catch (err) {
      lastErr = err;
      const retryable = RETRYABLE.test(err.code || '') || RETRYABLE.test(err.message || '');
      if (preferredPort === port) preferredPort = null; // a previously-good port went bad
      if (!retryable || i === ports.length - 1) throw err;
      logger.warn(`SMTP send via port ${port} failed (${err.code || err.message}); retrying on alternate port`);
    }
  }
  throw lastErr;
}

// Kept under the original name so every call site (createTransporter().sendMail)
// stays unchanged: returns a thin object whose sendMail() transparently applies
// the timeouts and port fallback above.
const createTransporter = () => ({ sendMail: robustSendMail });

const SUPPORT_EMAIL = process.env.ADMIN_EMAIL || 'ebutechglobalhubinnovation@gmail.com';
const SUPPORT_PHONE = '+234 816 012 5533';
const SUPPORT_PHONE_TEL = '+2348160125533';

// System font stack that renders as each platform's native UI font
// (SF Pro on iOS/macOS Mail, Roboto on Android/Gmail, Segoe UI on Outlook/Windows).
const FONT_STACK =
  "-apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Segoe UI', Roboto, Helvetica, Arial, sans-serif";

const COLOR = {
  bg: '#f5f5f7',
  card: '#ffffff',
  text: '#1d1d1f',
  textSoft: '#6e6e73',
  border: '#d2d2d7',
  gold: '#c8891a',
  goldBg: '#fbf3e3',
  dark: '#1d1d1f',
};

/**
 * Shared shell every email is built on: centered 560px card, logo lockup at
 * top, arbitrary body HTML in the middle, small footer at the bottom.
 *
 * The <img src=""> below is intentionally left blank — paste a hosted logo
 * URL into it once you have one. Until then the text wordmark next to it
 * renders as the visible logo, so the email never shows a broken-image icon.
 */
function emailShell({ preheader = '', bodyHtml, footerNote = '' }) {
  const year = new Date().getFullYear();
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<meta name="color-scheme" content="light" />
</head>
<body style="margin:0;padding:0;background:${COLOR.bg};font-family:${FONT_STACK};">
  <!-- Preheader (hidden preview text in inbox list) -->
  <div style="display:none;max-height:0;overflow:hidden;opacity:0;">${preheader}</div>

  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${COLOR.bg};padding:32px 16px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:${COLOR.card};border-radius:16px;overflow:hidden;">

          <!-- Logo lockup -->
          <tr>
            <td style="padding:36px 40px 20px;text-align:center;border-bottom:1px solid ${COLOR.border};">
              <!-- Replace src="" with a hosted logo URL when ready; the text wordmark below renders in the meantime -->
              <img src="" alt="EBUTECH Logo" style="display:block;height:0;width:0;margin:0 auto;" />
              <span style="display:inline-block;background:${COLOR.dark};color:${COLOR.gold};font-weight:800;font-size:15px;letter-spacing:0.5px;padding:8px 14px;border-radius:8px;font-family:${FONT_STACK};">
                EBUTECH
              </span>
            </td>
          </tr>

          <!-- Body -->
          <tr>
            <td style="padding:40px;">
              ${bodyHtml}
            </td>
          </tr>

          <!-- Footer -->
          <tr>
            <td style="padding:24px 40px 32px;border-top:1px solid ${COLOR.border};text-align:center;">
              ${footerNote ? `<p style="margin:0 0 10px;font-size:12.5px;color:${COLOR.textSoft};line-height:1.6;">${footerNote}</p>` : ''}
              <p style="margin:0;font-size:12px;color:${COLOR.textSoft};">
                &copy; ${year} EBUTECH Global Hub Innovation &middot; Port Harcourt, Rivers State, Nigeria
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

/** Apple-style pill button */
function emailButton({ href, label }) {
  return `
    <table role="presentation" cellpadding="0" cellspacing="0" style="margin:28px auto 4px;">
      <tr>
        <td style="border-radius:980px;background:${COLOR.dark};">
          <a href="${href}" style="display:inline-block;padding:13px 30px;font-size:15px;font-weight:600;color:#ffffff;text-decoration:none;border-radius:980px;font-family:${FONT_STACK};">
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
  state, address, propertyType, preferredDate,
  serviceCategoryName, specificServiceName, submittedAt,
  portalUrl,
}) => {
  const transporter = createTransporter();

  const rows = [
    infoRow('Client Name', name),
    infoRow('Phone Number', `<a href="tel:${phone}" style="color:${COLOR.gold};text-decoration:none;">${phone}</a>`),
    infoRow('Email', `<a href="mailto:${email}" style="color:${COLOR.gold};text-decoration:none;">${email}</a>`),
    infoRow('Address', address),
    infoRow('State', state),
    infoRow('Service Category', serviceCategoryName || serviceLabel),
    infoRow('Selected Service', specificServiceName || serviceLabel),
    infoRow('Property Type', propertyType || '—'),
    infoRow('Preferred Date', preferredDate ? new Date(preferredDate).toDateString() : '—'),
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
    preheader: `New service request from ${name} — ${serviceLabel}`,
    bodyHtml,
  });

  await transporter.sendMail({
    from: process.env.EMAIL_FROM,
    to: process.env.ADMIN_EMAIL,
    replyTo: email,
    subject: `New Service Request — ${serviceLabel} — ${name}`,
    html,
    text: `New service request\n\nClient Name: ${name}\nPhone: ${phone}\nEmail: ${email}\nAddress: ${address}\nState: ${state}\nService Category: ${serviceCategoryName || serviceLabel}\nSelected Service: ${specificServiceName || serviceLabel}\nProperty Type: ${propertyType || '—'}\nPreferred Date: ${preferredDate || '—'}\nJob Description: ${message}\n\nOpen Admin Portal: ${portalUrl}`,
  });
  logger.info(`Admin notification email sent for ${name} (${email})`);
};

/* ══════════════════════════════════════════════════════════════════════
   2. CLIENT CONFIRMATION — auto-reply sent to the client right after submit
   ══════════════════════════════════════════════════════════════════════ */
const sendClientAutoReply = async ({ name, email, serviceCategoryName, specificServiceName, serviceLabel }) => {
  const transporter = createTransporter();

  const category = serviceCategoryName || (serviceLabel || '').split('›')[0].trim();
  const specific = specificServiceName || (serviceLabel || '').split('›').pop().trim();

  const bodyHtml = `
    <p style="margin:0 0 4px;font-size:13px;font-weight:700;color:${COLOR.gold};text-transform:uppercase;letter-spacing:0.6px;font-family:${FONT_STACK};">
      We've received your request
    </p>
    <h1 style="margin:0 0 18px;font-size:24px;font-weight:700;color:${COLOR.text};letter-spacing:-0.3px;font-family:${FONT_STACK};">
      Hello, ${name}
    </h1>
    <p style="margin:0 0 20px;font-size:15px;color:${COLOR.textSoft};line-height:1.7;font-family:${FONT_STACK};">
      Thank you for reaching out to EBUTECH. We've successfully received your enquiry for:
    </p>

    <div style="background:${COLOR.goldBg};border-radius:12px;padding:18px 20px;margin:0 0 22px;text-align:center;">
      <p style="margin:0;font-size:15px;font-weight:600;color:${COLOR.text};font-family:${FONT_STACK};">
        ${category} <span style="color:${COLOR.gold};">&rarr;</span> ${specific}
      </p>
    </div>

    <p style="margin:0 0 26px;font-size:15px;color:${COLOR.textSoft};line-height:1.7;font-family:${FONT_STACK};">
      Our team is currently reviewing your request and will assign the most suitable professional shortly.
    </p>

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

  await transporter.sendMail({
    from: process.env.EMAIL_FROM,
    to: email,
    subject: `We've received your request — EBUTECH`,
    html,
    text: `Hello, ${name}\n\nThank you for reaching out to EBUTECH. We've successfully received your enquiry for:\n${category} -> ${specific}\n\nOur team is currently reviewing your request and will assign the most suitable professional shortly.\n\nNeed immediate assistance?\nPhone: ${SUPPORT_PHONE}\nEmail: ${SUPPORT_EMAIL}\n\nThank you for choosing EBUTECH.\n\nRegards,\nThe EBUTECH Team`,
  });
  logger.info(`Client confirmation email sent to ${email}`);
};

/* ══════════════════════════════════════════════════════════════════════
   3. CLIENT ASSIGNMENT EMAIL — sent once admin assigns a worker
   ══════════════════════════════════════════════════════════════════════ */
const sendClientAssignmentEmail = async ({ name, email, worker }) => {
  const transporter = createTransporter();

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

  await transporter.sendMail({
    from: process.env.EMAIL_FROM,
    to: email,
    subject: `A professional has been assigned to your request — EBUTECH`,
    html,
    text: `Hello, ${name}\n\nYour request has been reviewed and one of our professionals has been assigned to assist you.\n\nAssigned Professional\nName: ${worker.name}\nPhone: ${worker.phone}\nProfession: ${worker.profession}\nVerification Code: ${worker.verificationCode}\n\nPlease verify this code with the technician when they arrive, before allowing work to begin.\n\nThank you for choosing EBUTECH.\n\nRegards,\nThe EBUTECH Team`,
  });
  logger.info(`Client assignment email sent to ${email} (worker: ${worker.name})`);
};

/* ══════════════════════════════════════════════════════════════════════
   4. WORKER ASSIGNMENT EMAIL — sent to the technician being assigned
   ══════════════════════════════════════════════════════════════════════ */
const sendWorkerAssignmentEmail = async ({ worker, job }) => {
  const transporter = createTransporter();

  const rows = [
    infoRow('Client Name', job.clientName),
    infoRow('Client Phone', `<a href="tel:${job.clientPhone}" style="color:${COLOR.gold};text-decoration:none;">${job.clientPhone}</a>`),
    infoRow('Client Address', job.address),
    infoRow('State', job.state),
    infoRow('Property Type', job.propertyType || '—'),
    infoRow('Service Category', job.serviceCategoryName),
    infoRow('Service Requested', job.specificServiceName),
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
      Please represent EBUTECH professionally on-site. Your verification code is <strong style="color:${COLOR.text};">${worker.verificationCode}</strong> — the client may ask for it before work begins.
    </p>`;

  const html = emailShell({
    preheader: `New job assignment: ${job.specificServiceName} for ${job.clientName}`,
    bodyHtml,
  });

  await transporter.sendMail({
    from: process.env.EMAIL_FROM,
    to: worker.email,
    subject: `New Job Assignment — EBUTECH`,
    html,
    text: `New Job Assignment\n\nClient Name: ${job.clientName}\nClient Phone: ${job.clientPhone}\nAddress: ${job.address}\nState: ${job.state}\nProperty Type: ${job.propertyType || '—'}\nService Category: ${job.serviceCategoryName}\nService Requested: ${job.specificServiceName}\nScheduled Date: ${job.preferredDate || 'To be confirmed with client'}\n\nJob Description:\n${job.message}\n\nYour Verification Code: ${worker.verificationCode}\n\nPlease contact the client before arrival.`,
  });
  logger.info(`Worker assignment email sent to ${worker.email} (${worker.name})`);
};

/* ══════════════════════════════════════════════════════════════════════
   5. ADMIN PASSWORD RESET (unchanged flow, restyled to match)
   ══════════════════════════════════════════════════════════════════════ */
const sendPasswordResetEmail = async ({ name, email, resetURL }) => {
  const transporter = createTransporter();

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
      If you did not request this, you can safely ignore this email — your password will not change.
    </p>
    <p style="margin:14px 0 0;font-size:12px;color:${COLOR.textSoft};word-break:break-all;font-family:${FONT_STACK};">
      Or copy this link: ${resetURL}
    </p>`;

  const html = emailShell({
    preheader: 'Reset your EBUTECH admin password',
    bodyHtml,
    footerNote: 'EBUTECH Admin System',
  });

  await transporter.sendMail({
    from: process.env.EMAIL_FROM,
    to: email,
    subject: 'EBUTECH Admin — Password Reset Link',
    html,
    text: `Hello ${name},\n\nClick this link to reset your password (valid for 1 hour):\n${resetURL}\n\nIf you did not request this, ignore this email.`,
  });
  logger.info(`Password reset email sent to ${email}`);
};

/* ══════════════════════════════════════════════════════════════════════
   6. PROFESSIONAL APPLICATION — confirmation to the applicant on submit
   ══════════════════════════════════════════════════════════════════════ */
const sendApplicationReceivedEmail = async ({ name, email, profession }) => {
  const transporter = createTransporter();
  const bodyHtml = `
    <p style="margin:0 0 4px;font-size:13px;font-weight:700;color:${COLOR.gold};text-transform:uppercase;letter-spacing:0.6px;font-family:${FONT_STACK};">Application received</p>
    <h1 style="margin:0 0 18px;font-size:24px;font-weight:700;color:${COLOR.text};letter-spacing:-0.3px;font-family:${FONT_STACK};">Hello, ${name}</h1>
    <p style="margin:0 0 20px;font-size:15px;color:${COLOR.textSoft};line-height:1.7;font-family:${FONT_STACK};">
      Thank you for applying to join the EBUTECH professional network${profession ? ` as a <strong style="color:${COLOR.text};">${profession}</strong>` : ''}. We've received your application and our team will begin reviewing it shortly.
    </p>
    <p style="margin:0 0 20px;font-size:15px;color:${COLOR.textSoft};line-height:1.7;font-family:${FONT_STACK};">
      As part of our verification process we may contact you for additional documents or to schedule a short interview. We'll keep you updated by email at every stage.
    </p>
    <p style="margin:26px 0 0;font-size:15px;color:${COLOR.text};font-family:${FONT_STACK};">Regards,<br/>The EBUTECH Recruitment Team</p>`;
  await transporter.sendMail({
    from: process.env.EMAIL_FROM,
    to: email,
    subject: 'We received your application — EBUTECH',
    html: emailShell({ preheader: 'Your EBUTECH professional application has been received', bodyHtml }),
    text: `Hello ${name},\n\nThank you for applying to join the EBUTECH professional network${profession ? ` as a ${profession}` : ''}. We've received your application and will begin reviewing it shortly. We'll keep you updated by email.\n\nRegards,\nThe EBUTECH Recruitment Team`,
  });
  logger.info(`Application confirmation email sent to ${email}`);
};

/* ══════════════════════════════════════════════════════════════════════
   7. PROFESSIONAL APPLICATION — admin notification of a new application
   ══════════════════════════════════════════════════════════════════════ */
const sendApplicationAdminEmail = async ({ name, profession, years, email, phone, portalUrl }) => {
  const transporter = createTransporter();
  const rows = [
    infoRow('Applicant', name),
    infoRow('Profession', profession || '—'),
    infoRow('Experience', years !== undefined && years !== null ? `${years} year(s)` : '—'),
    infoRow('Email', `<a href="mailto:${email}" style="color:${COLOR.gold};text-decoration:none;">${email}</a>`),
    infoRow('Phone', `<a href="tel:${phone}" style="color:${COLOR.gold};text-decoration:none;">${phone}</a>`),
  ].join('');
  const bodyHtml = `
    <h1 style="margin:0 0 6px;font-size:22px;font-weight:700;color:${COLOR.text};letter-spacing:-0.3px;font-family:${FONT_STACK};">New Professional Application</h1>
    <p style="margin:0 0 4px;font-size:14.5px;color:${COLOR.textSoft};line-height:1.6;font-family:${FONT_STACK};">A new applicant has submitted the "Become an EBUTECH Professional" form.</p>
    ${infoCard(rows)}
    <p style="margin:24px 0 0;font-size:14px;color:${COLOR.textSoft};line-height:1.6;text-align:center;font-family:${FONT_STACK};">Review the full application, documents and verification in the admin portal.</p>
    <div style="text-align:center;">${emailButton({ href: portalUrl, label: 'Open Admin Portal' })}</div>`;
  await transporter.sendMail({
    from: process.env.EMAIL_FROM,
    to: process.env.ADMIN_EMAIL,
    replyTo: email,
    subject: `New Professional Application — ${profession || 'Applicant'} — ${name}`,
    html: emailShell({ preheader: `New application from ${name} — ${profession || ''}`, bodyHtml }),
    text: `New Professional Application\n\nApplicant: ${name}\nProfession: ${profession || '—'}\nExperience: ${years ?? '—'} year(s)\nEmail: ${email}\nPhone: ${phone}\n\nOpen Admin Portal: ${portalUrl}`,
  });
  logger.info(`Application admin notification sent for ${name} (${email})`);
};

/* ══════════════════════════════════════════════════════════════════════
   8. PROFESSIONAL APPLICATION — status updates to the applicant
   ══════════════════════════════════════════════════════════════════════ */
const sendApplicationStatusEmail = async ({ name, email, kind, note }) => {
  const transporter = createTransporter();
  const M = {
    screening:  { subject: 'Your application is under review — EBUTECH', eyebrow: 'Screening started', title: `Hi ${name}, your application is under review`, body: 'Our team has started screening your application and verifying your details. We\'ll be in touch with the outcome or any next steps shortly.' },
    interview:  { subject: 'Interview invitation — EBUTECH', eyebrow: 'Next step', title: `Hi ${name}, we'd like to speak with you`, body: 'Your application has progressed to the interview stage. A member of our team will reach out to arrange a convenient time.' },
    approved:   { subject: 'Your application has been approved — EBUTECH', eyebrow: 'Approved', title: `Congratulations, ${name}`, body: 'Your application has been approved. We\'ll follow up shortly with the next steps to complete your onboarding as a verified EBUTECH professional.' },
    rejected:   { subject: 'Update on your application — EBUTECH', eyebrow: 'Application update', title: `Hi ${name}, thank you for applying`, body: 'After careful review, we\'re unable to move forward with your application at this time. We genuinely appreciate your interest and encourage you to apply again in the future.' },
    hired:      { subject: 'Welcome to EBUTECH', eyebrow: 'Welcome aboard', title: `Welcome to the team, ${name}`, body: 'You are now part of the EBUTECH professional network. Our team will share your onboarding details and how job assignments will reach you. We\'re glad to have you on board.' },
    'info-required': { subject: 'Additional documents required — EBUTECH', eyebrow: 'Action needed', title: `Hi ${name}, we need a little more`, body: 'To continue reviewing your application, we need some additional information or documents:' },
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
  await transporter.sendMail({
    from: process.env.EMAIL_FROM,
    to: email,
    subject: m.subject,
    html: emailShell({ preheader: m.title, bodyHtml }),
    text: `${m.title}\n\n${m.body}${(kind === 'info-required' && note) ? `\n\n${note}` : ''}\n\nRegards,\nThe EBUTECH Recruitment Team`,
  });
  logger.info(`Application status email (${kind}) sent to ${email}`);
};

module.exports = {
  sendContactFormEmail,
  sendClientAutoReply,
  sendClientAssignmentEmail,
  sendWorkerAssignmentEmail,
  sendPasswordResetEmail,
  sendApplicationReceivedEmail,
  sendApplicationAdminEmail,
  sendApplicationStatusEmail,
};
