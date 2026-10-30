// utils/banks.js — the banks the company account can be chosen from.
//
// PAYSTACK'S LIST WHEN IT CAN BE HAD (utils/paystack.listBanks, cached for an
// hour there): it is the list Paystack's own account-name check understands,
// so a bank picked from it can be verified. This fallback is for a server
// without a Paystack key, or with Paystack unreachable: the commercial banks
// and the large mobile-money banks, by the codes Paystack uses for them. A
// bank picked from the fallback is still checked by email; it just cannot be
// checked against the bank's record of the name.

'use strict';

const FALLBACK = [
  ['Access Bank', '044'], ['Citibank Nigeria', '023'], ['Ecobank Nigeria', '050'],
  ['Fidelity Bank', '070'], ['First Bank of Nigeria', '011'], ['First City Monument Bank', '214'],
  ['Globus Bank', '00103'], ['Guaranty Trust Bank', '058'], ['Heritage Bank', '030'],
  ['Jaiz Bank', '301'], ['Keystone Bank', '082'], ['Kuda Bank', '50211'], ['Lotus Bank', '303'],
  ['Moniepoint MFB', '50515'], ['OPay Digital Services (OPay)', '999992'], ['Optimus Bank', '107'],
  ['PalmPay', '999991'], ['Parallex Bank', '104'], ['Polaris Bank', '076'], ['PremiumTrust Bank', '105'],
  ['Providus Bank', '101'], ['Signature Bank', '106'], ['Stanbic IBTC Bank', '221'],
  ['Standard Chartered Bank', '068'], ['Sterling Bank', '232'], ['SunTrust Bank', '100'],
  ['TAJ Bank', '302'], ['Titan Trust Bank', '102'], ['Union Bank of Nigeria', '032'],
  ['United Bank For Africa', '033'], ['Unity Bank', '215'], ['VFD Microfinance Bank', '566'],
  ['Wema Bank', '035'], ['Zenith Bank', '057'],
].map(([name, code]) => ({ name, code }));

/**
 * The list, with where it came from: `{ banks: [{name, code}], source }`.
 * Never throws.
 */
async function bankList() {
  const paystack = require('./paystack');
  if (paystack.paystackEnabled()) {
    try {
      const list = await paystack.listBanks({ country: 'nigeria' });
      if (Array.isArray(list) && list.length) {
        return { banks: list.map((b) => ({ name: b.name, code: String(b.code) })), source: 'paystack' };
      }
    } catch (e) { /* fall through to the fixed list */ }
  }
  return { banks: FALLBACK.slice(), source: 'fallback' };
}

/** The bank with this code, from the current list, or null. */
async function findBank(code) {
  const { banks, source } = await bankList();
  const c = String(code || '').trim();
  const hit = banks.find((b) => b.code === c);
  return hit ? { ...hit, source } : null;
}

module.exports = { bankList, findBank, FALLBACK };
