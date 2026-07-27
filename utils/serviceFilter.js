// utils/serviceFilter.js
// Decides whether an individual service belongs on a given audience form.
// The main / generic form (segment "general") shows everything.
//
// Many services carry their audience in the name (e.g. "Church CCTV",
// "Hotel cleaning", "Office wiring"). We tag each service from those keywords
// and only show it on the matching audience. Services with no audience keyword
// are generic and show everywhere. Heavy/industrial roles are hidden from homes
// and institutions.
//
// This logic is mirrored verbatim in public/script.js (the browser can't
// require this file); keep the two in sync.

const AUDIENCE_KEYWORDS = {
  residential: ['home', 'house', 'apartment', 'flat', 'duplex', 'bungalow', 'self', 'move'],
  commercial: ['office', 'shop', 'store', 'supermarket', 'restaurant', 'lounge', 'hotel', 'warehouse', 'bar'],
  institutions: ['church', 'mosque', 'school', 'hospital', 'clinic', 'estate', 'government', 'campus', 'hostel'],
};

const HEAVY_KEYWORDS = ['industrial', 'factory', 'refinery', 'marine', 'rig', 'vessel', 'bulldozer', 'excavator', 'forklift', 'caterpillar', 'crane', 'truck'];

function hasWord(text, word) {
  const escaped = word.replace(/[.*+?^${}()|[\]\\-]/g, '\\$&');
  return new RegExp('\\b' + escaped + '\\b', 'i').test(text);
}

// Which audiences a service name is specific to ([] === generic).
function serviceAudiences(name) {
  const n = String(name || '');
  const tags = [];
  for (const aud of Object.keys(AUDIENCE_KEYWORDS)) {
    if (AUDIENCE_KEYWORDS[aud].some((w) => hasWord(n, w))) tags.push(aud);
  }
  return tags;
}

function isHeavyIndustrial(name) {
  const n = String(name || '');
  return HEAVY_KEYWORDS.some((w) => hasWord(n, w));
}

// Should this service show on this audience form?
function serviceAllowed(name, segment) {
  if (segment === 'general' || !segment) return true;
  const tags = serviceAudiences(name);
  if (tags.length) return tags.indexOf(segment) !== -1;
  if (isHeavyIndustrial(name)) return segment === 'commercial';
  return true;
}

module.exports = { serviceAudiences, isHeavyIndustrial, serviceAllowed, AUDIENCE_KEYWORDS, HEAVY_KEYWORDS };
