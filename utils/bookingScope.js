// utils/bookingScope.js — "which bookings are yours", the ONE rule.
//
// Used by the booking list, the profile counts, EBUPAY's pay-a-job, the
// in-app transfer and EBUTECH Support's context (through the controllers that
// re-export it). A second, looser copy of this rule is how one account reads,
// or pays for, another's job, so there is exactly one.
//
// A booking is yours when:
//   · it was made while signed in to THIS account (`clientAccount`), or
//   · its email is your account's email AND you have proved that inbox
//     (`emailVerifiedAt`), or
//   · its phone is your account's phone AND you have proved that number.
//
// THE VERIFIED-EMAIL RULE IS THE SECURITY FIX (NEW-64). Email used to match
// whether or not it was proved, so anybody could register an account with a
// stranger's address and immediately read that stranger's bookings: their
// address, phone, the professional, and every booking code, which with the
// same email also fetched the arrival code and could cancel the job. An
// unverified account still sees what it booked itself, through
// `clientAccount`; older bookings by email appear the moment the email is
// verified.

function bookingQuery(client) {
  const or = [];
  if (client && client._id) or.push({ clientAccount: client._id });
  if (client && client.email && client.emailVerifiedAt) {
    or.push({ email: String(client.email).toLowerCase() });
  }
  if (client && client.phoneVerifiedAt) {
    // phone10, never the raw `phone`: digits first, then the last ten.
    const last10 = String(client.phone || '').replace(/\D/g, '').slice(-10);
    if (last10.length === 10) or.push({ phone10: last10 });
  }
  return or.length ? { $or: or } : { _id: null };  // never match everything
}

/** The same rule, for one booking already in hand (EBUCHAT's access check). */
function ownsBooking(booking, client) {
  if (!booking || !client) return false;
  if (booking.clientAccount && client._id && String(booking.clientAccount) === String(client._id)) return true;
  if (client.email && client.emailVerifiedAt &&
      String(booking.email || '').toLowerCase() === String(client.email).toLowerCase()) return true;
  if (client.phoneVerifiedAt) {
    const mine = String(client.phone || '').replace(/\D/g, '').slice(-10);
    const theirs = String(booking.phone || '').replace(/\D/g, '').slice(-10);
    if (mine.length === 10 && mine === theirs) return true;
  }
  return false;
}

module.exports = { bookingQuery, ownsBooking };
