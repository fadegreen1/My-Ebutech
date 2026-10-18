// utils/supportRedact.js
// Take card numbers, PINs, one-time codes and passwords out of a support
// message before it is stored, and before any of it reaches an AI provider.
//
// People paste these into support chats. The message is kept for two years,
// read by several people and, when the assistant is on, sent to a third
// party. None of that is a place for a card number. What was removed is
// replaced with one plain marker, and `redacted: true` lets the clients tell
// the sender why.
//
// PURE: no imports. scripts/check-support.js executes it.

'use strict';

const MARK = '[removed for your safety]';

/** The Luhn check every payment card number passes and most other numbers fail. */
function luhn(digits) {
  let sum = 0;
  let alt = false;
  for (let i = digits.length - 1; i >= 0; i -= 1) {
    let n = digits.charCodeAt(i) - 48;
    if (alt) { n *= 2; if (n > 9) n -= 9; }
    sum += n;
    alt = !alt;
  }
  return sum % 10 === 0;
}

const SECRET_WORDS = 'pin|otp|cvv|cvc|cvv2|passcode|pass code|password|security code|one[- ]time code|verification code|token';

function redact(input) {
  let text = String(input == null ? '' : input);
  let redacted = false;

  // 1. Card numbers: 13 to 19 digits, spaces or dashes allowed, Luhn-valid.
  //    A phone number or an order number does not pass Luhn often enough to
  //    matter, and the length rule keeps 11-digit phones out entirely.
  text = text.replace(/(?:\d[ -]?){12,18}\d/g, (m) => {
    const d = m.replace(/\D/g, '');
    if (d.length >= 13 && d.length <= 19 && luhn(d)) { redacted = true; return MARK; }
    return m;
  });

  // 2. A secret word, up to three words of filler, then something with a
  //    digit in it: "my pin is 4821", "OTP: 552 901", "cvv 123".
  const withDigits = new RegExp(`\\b(${SECRET_WORDS})\\b((?:[\\s:=\\-#]+[A-Za-z]+){0,3}[\\s:=\\-#]+)(\\d[\\d\\s-]{2,11}\\d|\\d{3,})`, 'gi');
  text = text.replace(withDigits, (m, word, gap) => { redacted = true; return `${word}${gap}${MARK}`; });

  // 3. A password written out: "my password is sunshine22", "password: Abuja!".
  text = text.replace(/\b(password|passcode)(\s*(?:is|:|=)\s*)(\S{4,})/gi, (m, word, gap, value) => {
    if (value === MARK) return m;
    redacted = true;
    return `${word}${gap}${MARK}`;
  });

  return { text, redacted };
}

module.exports = { redact, luhn, MARK };
