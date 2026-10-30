/* public/place-state.js: which Nigerian state an address is in, read off its
 * words. The web's copy of the app's src/placeState.ts, the same table and the
 * same rule, so the app and the web read one address the same way.
 *
 * WHY. A new booking address is three things (a name, where it is, what kind
 * of building), as the owner asked: no State field, because "Chief Wapara
 * Street, Port Harcourt" already says Rivers. The server still needs a state
 * on every booking, so it is read from the words and shown as a tag the client
 * can correct. No match is null, and the page then asks. Change both copies
 * or neither: scripts/check-booking-web.js holds them to the same answers.
 */
(function (w) {
  'use strict';

  var STATES = [
  'Abia', 'Adamawa', 'Akwa Ibom', 'Anambra', 'Bauchi', 'Bayelsa', 'Benue', 'Borno',
  'Cross River', 'Delta', 'Ebonyi', 'Edo', 'Ekiti', 'Enugu', 'FCT - Abuja', 'Gombe',
  'Imo', 'Jigawa', 'Kaduna', 'Kano', 'Katsina', 'Kebbi', 'Kogi', 'Kwara', 'Lagos',
  'Nasarawa', 'Niger', 'Ogun', 'Ondo', 'Osun', 'Oyo', 'Plateau', 'Rivers', 'Sokoto',
  'Taraba', 'Yobe', 'Zamfara',
];

  /* Words that name a state without saying it: capitals, big towns, and the
     districts people write instead of the city. */
  var PLACES = {
  'port harcourt': 'Rivers', 'portharcourt': 'Rivers', 'ph city': 'Rivers', 'obio akpor': 'Rivers',
  'rumuokoro': 'Rivers', 'rumuola': 'Rivers', 'trans amadi': 'Rivers', 'eleme': 'Rivers', 'bonny': 'Rivers',
  'ikeja': 'Lagos', 'lekki': 'Lagos', 'victoria island': 'Lagos', 'yaba': 'Lagos', 'surulere': 'Lagos',
  'ajah': 'Lagos', 'ikorodu': 'Lagos', 'ikoyi': 'Lagos', 'festac': 'Lagos', 'maryland': 'Lagos',
  'gbagada': 'Lagos', 'ogba': 'Lagos', 'oshodi': 'Lagos', 'apapa': 'Lagos', 'magodo': 'Lagos', 'ojota': 'Lagos',
  'abuja': 'FCT - Abuja', 'fct': 'FCT - Abuja', 'garki': 'FCT - Abuja', 'wuse': 'FCT - Abuja',
  'maitama': 'FCT - Abuja', 'gwarinpa': 'FCT - Abuja', 'kubwa': 'FCT - Abuja', 'asokoro': 'FCT - Abuja',
  'owerri': 'Imo', 'orlu': 'Imo', 'okigwe': 'Imo',
  'aba': 'Abia', 'umuahia': 'Abia',
  'onitsha': 'Anambra', 'awka': 'Anambra', 'nnewi': 'Anambra',
  'nsukka': 'Enugu',
  'benin city': 'Edo', 'auchi': 'Edo',
  'warri': 'Delta', 'asaba': 'Delta', 'sapele': 'Delta', 'ughelli': 'Delta',
  'calabar': 'Cross River', 'uyo': 'Akwa Ibom', 'eket': 'Akwa Ibom', 'yenagoa': 'Bayelsa',
  'ibadan': 'Oyo', 'ogbomosho': 'Oyo', 'abeokuta': 'Ogun', 'ota': 'Ogun', 'sagamu': 'Ogun',
  'akure': 'Ondo', 'osogbo': 'Osun', 'ile ife': 'Osun', 'ilorin': 'Kwara',
  'zaria': 'Kaduna', 'jos': 'Plateau', 'makurdi': 'Benue', 'lokoja': 'Kogi',
  'abakaliki': 'Ebonyi', 'ado ekiti': 'Ekiti', 'minna': 'Niger', 'lafia': 'Nasarawa',
  'maiduguri': 'Borno', 'yola': 'Adamawa', 'gusau': 'Zamfara', 'birnin kebbi': 'Kebbi',
  'dutse': 'Jigawa', 'damaturu': 'Yobe', 'jalingo': 'Taraba',
};

  function norm(s) {
    return ' ' + String(s || '').toLowerCase().replace(/[^a-z]+/g, ' ').trim() + ' ';
  }

  /** The state an address names, or null. The LAST mention wins, because an
   *  address ends in its town: "Ondo Street, Port Harcourt" is in Rivers. */
  function fromText(text) {
    var hay = norm(text);
    if (hay.trim().length < 2) return null;
    var best = null;
    function consider(needle, st) {
      var at = hay.lastIndexOf(norm(needle));
      if (at !== -1 && (!best || at > best.at)) best = { at: at, state: st };
    }
    STATES.forEach(function (s) { consider(s === 'FCT - Abuja' ? 'abuja' : s, s); });
    Object.keys(PLACES).forEach(function (p) { consider(p, PLACES[p]); });
    return best ? best.state : null;
  }

  /** A state written loosely ("rivers state", "Abuja") as the list spells it. */
  function canonical(s) {
    if (!s) return null;
    var want = String(s).toLowerCase().replace(/\s*state\s*$/, '').trim();
    for (var i = 0; i < STATES.length; i++) {
      var x = STATES[i];
      if (x.toLowerCase() === want || (x === 'FCT - Abuja' && /abuja|fct/.test(want))) return x;
    }
    return fromText(s);
  }

  w.EBUPlaceState = Object.freeze({ STATES: STATES, fromText: fromText, canonical: canonical });
}(window));
