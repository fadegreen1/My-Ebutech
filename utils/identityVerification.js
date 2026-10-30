// utils/identityVerification.js
// Provider-agnostic hook for live selfie / government-ID face-match verification.
//
// IMPORTANT: automated liveness + face-match is a paid third-party KYC service.
// It cannot actually match a face without an account and API keys with one of the
// Nigerian providers below. Until those are configured, the applicant's selfie is
// still captured and stored, and the record is marked "pending_review" for an
// admin to verify manually — the application flow is never blocked.
//
// To enable automated verification, add credentials to .env and implement the
// provider call in verifyIdentity() (the request/response shape differs per
// provider — see their docs):
//   • Smile ID   — https://docs.usesmileid.com   (SMILE_ID_PARTNER_ID / SMILE_ID_API_KEY)
//   • Prembly    — https://docs.prembly.com       (PREMBLY_APP_ID / PREMBLY_API_KEY)
//   • VerifyMe   — https://developers.verifyme.ng
//   • Youverify  — https://doc.youverify.co

'use strict';

const logger = require('./logger');

function activeProvider() {
  if (process.env.SMILE_ID_PARTNER_ID && process.env.SMILE_ID_API_KEY) return 'smileid';
  if (process.env.PREMBLY_API_KEY) return 'prembly';
  if (process.env.VERIFYME_API_KEY) return 'verifyme';
  if (process.env.YOUVERIFY_API_KEY) return 'youverify';
  return null;
}

/**
 * @param {object} args
 * @param {string} args.selfiePath   absolute path to the captured selfie image
 * @param {string} args.idPath       absolute path to the uploaded government ID
 * @param {string} [args.idNumber]   raw ID number (NIN/BVN etc.) if collected
 * @returns {Promise<{status:string, provider:string, reference?:string, matchScore?:number}>}
 */
async function verifyIdentity(args) {
  const provider = activeProvider();

  if (!provider) {
    // No KYC provider configured — capture-and-manual-review mode.
    return { status: 'pending_review', provider: 'manual' };
  }

  try {
    // ─────────────────────────────────────────────────────────────────────
    // Implement the real provider call here once credentials are set. Example
    // shape (Smile ID SmartSelfie™ / Enhanced KYC) — left as a documented stub
    // so nothing pretends to verify a face without a live account:
    //
    //   const result = await callSmileID({ selfiePath, idPath, idNumber });
    //   return {
    //     status: result.ResultCode === '1012' ? 'verified' : 'failed',
    //     provider,
    //     reference: result.SmileJobID,
    //     matchScore: result.ConfidenceValue,
    //   };
    // ─────────────────────────────────────────────────────────────────────
    logger.warn(`Identity provider "${provider}" configured but verifyIdentity() call not yet implemented — marking pending_review.`);
    return { status: 'pending_review', provider };
  } catch (err) {
    logger.error(`Identity verification (${provider}) failed: ${err.message}`);
    return { status: 'pending_review', provider };
  }
}

module.exports = { verifyIdentity, activeProvider };
