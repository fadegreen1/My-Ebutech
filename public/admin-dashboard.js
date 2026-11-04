// admin-dashboard.js — Full EBUTECH Admin Dashboard

(function () {
'use strict';

// ═══════════════════════════════════════════════════════════════
// STATE
// ═══════════════════════════════════════════════════════════════
const state = {
  admin: null,
  activeTab: 'overview',
  requests: { page: 1, pages: 1, total: 0, data: [], filters: { status: '', category: '', search: '' } },
  testimonials: [],
  catalogue: [],          // full Service Catalogue tree (admin view — includes disabled items)
  workers: [],            // Worker roster (Worker Management / Assignment picker)
  expandedCats: new Set(),
  pendingDeleteFn: null,
};

// ═══════════════════════════════════════════════════════════════
// API HELPER
// ═══════════════════════════════════════════════════════════════
async function api(method, path, body) {
  const opts = { method, credentials: 'include', headers: {} };
  if (body) { opts.headers['Content-Type'] = 'application/json'; opts.body = JSON.stringify(body); }
  const token = sessionStorage.getItem('ebutech_admin_token');
  if (token) opts.headers['Authorization'] = 'Bearer ' + token;
  const res = await fetch('/api' + path, opts);
  // 204 No Content has no body — guard before parsing
  const text = await res.text();
  const data = text ? JSON.parse(text) : {};
  if (!res.ok) throw new Error(data.message || `HTTP ${res.status}`);
  return data;
}

// ═══════════════════════════════════════════════════════════════
// ROLE HELPERS  (two-tier access: 'admin' = full, 'subadmin' = restricted)
// ═══════════════════════════════════════════════════════════════
const ROLE_LABEL = { admin: 'Admin', subadmin: 'Sub-Admin', support: 'Support' };
function isMainAdmin() { return !!(state.admin && state.admin.role === 'admin'); }
window.isMainAdmin = isMainAdmin;

// Attributes/classes for a restricted (admin-only) control: sub-admins still SEE
// it, but it renders "switched off" (transparent) and is non-functional.
const offClass = () => (isMainAdmin() ? '' : ' feature-off');
const offAttr  = () => (isMainAdmin() ? '' : ' disabled aria-disabled="true" title="Only the main admin can do this"');
// Guard for window.* action handlers (defence in depth — backend also enforces).
function requireAdmin() {
  if (isMainAdmin()) return true;
  toast('This action is restricted to the main admin.', 'error');
  return false;
}

// Applies role restrictions to STATIC admin-only elements marked
// [data-admin-only] (dynamic content is gated at render time via offClass/offAttr).
function applyRoleRestrictions() {
  const restricted = !isMainAdmin();
  document.body.classList.toggle('role-subadmin', restricted);
  document.querySelectorAll('[data-admin-only]').forEach((el) => {
    el.classList.toggle('feature-off', restricted);
    if (el.matches('button, input, select, textarea')) el.disabled = restricted;
    el.querySelectorAll('button, input, select, textarea').forEach((c) => { c.disabled = restricted; });
  });
}

// ═══════════════════════════════════════════════════════════════
// UTILITY
// ═══════════════════════════════════════════════════════════════
const fmtDate = (d) => d ? new Date(d).toLocaleDateString('en-NG', { day:'numeric', month:'short', year:'numeric' }) : '-';
const fmtTime = (d) => d ? new Date(d).toLocaleString('en-NG', { day:'numeric', month:'short', year:'numeric', hour:'2-digit', minute:'2-digit' }) : '-';
// Escape for safe interpolation into HTML — including quotes, so values placed
// inside attributes (href, value, title) can't break out. For inline on* handlers
// pass user/admin data as esc(JSON.stringify(value)) (see copyText / delete calls).
const esc     = (s) => String(s || '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#39;');

// Copy helper used by the request-detail copy buttons. Called as
// copyText(esc(JSON.stringify(value))) so client-supplied data (e.g. a booking
// email) is never inlined into a JS string — closing an XSS vector.
window.copyText = (text, label) => {
  try { navigator.clipboard.writeText(String(text)); toast((label || 'Copied') + ' copied', 'info', 2000); }
  catch (_) { /* clipboard unavailable */ }
};

// ─── Icons ────────────────────────────────────────────────────────────────
// Inline, not fetched. These used to be <img src="https://unpkg.com/..."> —
// one request per icon, to a US CDN, on a panel used over Nigerian mobile data.
// When unpkg is slow the panel shows broken-image glyphs where its stat icons
// should be, and when it is unreachable it shows them permanently. There is no
// reason for a handful of 200-byte paths to be a third-party runtime
// dependency.
//
// Lucide geometry, drawn locally. `currentColor` means they inherit whatever
// colour their surroundings use, which the <img> version could never do.
const ICON_PATHS = {
  'shield-check': '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/><path d="m9 12 2 2 4-4"/>',
  'check': '<path d="M20 6 9 17l-5-5"/>',
  /* A NAIRA mark, not a dollar sign. This is a Nigerian product and every
     figure in it is in naira; a $ on a money heading is simply the wrong
     currency on the screen where currency matters most. */
  'naira': '<path d="M6 4v16M18 4v16M4 9h16M4 15h16M7 4l10 16"/>',
  'circle-check': '<circle cx="12" cy="12" r="10"/><path d="m9 12 2 2 4-4"/>',
  'clipboard-list': '<rect width="8" height="4" x="8" y="2" rx="1"/><path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"/><path d="M12 11h4M12 16h4M8 11h.01M8 16h.01"/>',
  'clock': '<circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/>',
  'folder-tree': '<path d="M20 10a1 1 0 0 0 1-1V6a1 1 0 0 0-1-1h-2.5a1 1 0 0 1-.8-.4l-.9-1.2A1 1 0 0 0 15 3h-2a1 1 0 0 0-1 1v5a1 1 0 0 0 1 1Z"/><path d="M20 21a1 1 0 0 0 1-1v-3a1 1 0 0 0-1-1h-2.9a1 1 0 0 1-.88-.55l-.42-.85a1 1 0 0 0-.92-.6H13a1 1 0 0 0-1 1v5a1 1 0 0 0 1 1Z"/><path d="M3 5a2 2 0 0 0 2 2h3"/><path d="M3 3v13a2 2 0 0 0 2 2h3"/>',
  'hard-hat': '<path d="M2 18a1 1 0 0 0 1 1h18a1 1 0 0 0 1-1v-2a1 1 0 0 0-1-1H3a1 1 0 0 0-1 1z"/><path d="M10 10V5a1 1 0 0 1 1-1h2a1 1 0 0 1 1 1v5"/><path d="M4 15v-3a6 6 0 0 1 6-6"/><path d="M14 6a6 6 0 0 1 6 6v3"/>',
  'inbox': '<polyline points="22 12 16 12 14 15 10 15 8 12 2 12"/><path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z"/>',
  'info': '<circle cx="12" cy="12" r="10"/><path d="M12 16v-4M12 8h.01"/>',
  'list-checks': '<path d="m3 17 2 2 4-4"/><path d="m3 7 2 2 4-4"/><path d="M13 6h8M13 12h8M13 18h8"/>',
  'message-square': '<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>',
  'paperclip': '<path d="m21.44 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l8.57-8.57A4 4 0 1 1 18 8.84l-8.59 8.57a2 2 0 0 1-2.83-2.83l8.49-8.48"/>',
  'pencil': '<path d="M17 3a2.85 2.85 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5z"/><path d="m15 5 4 4"/>',
  'power': '<path d="M12 2v10"/><path d="M18.4 6.6a9 9 0 1 1-12.77.04"/>',
  'search-x': '<path d="m13.5 8.5-5 5M8.5 8.5l5 5"/><circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>',
  'settings': '<path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z"/><circle cx="12" cy="12" r="3"/>',
  'star': '<polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26"/>',
  'trash-2': '<path d="M3 6h18"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/><path d="M10 11v6M14 11v6"/>',
  'triangle-alert': '<path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3"/><path d="M12 9v4M12 17h.01"/>',
  'user-check': '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><polyline points="16 11 18 13 22 9"/>',
  'users': '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/>',
  'wrench': '<path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94z"/>',
  'x': '<path d="M18 6 6 18M6 6l12 12"/>',
};

function icon(name, size = 18, extraStyle = '') {
  const body = ICON_PATHS[name];
  // An unknown name draws nothing rather than a broken image. Loud in dev
  // (the icon is simply missing) and harmless in front of an admin.
  if (!body) return '';
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" `
    + `stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" `
    + `aria-hidden="true" style="vertical-align:middle;${extraStyle}">${body}</svg>`;
}
const STAR_SVG = '<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" stroke="none" style="vertical-align:middle"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg>';
const stars   = (n) => STAR_SVG.repeat(Number(n) || 0);

// ─── Service Category icons (clean SVGs, mapped from the stored emoji code) ─
const CATEGORY_ICON_SVGS = {
  '⚡': '<path d="M13 2 3 14h9l-1 8 10-12h-9l1-8z"/>',
  '☀️': '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41"/>',
  '📷': '<path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2Z"/><circle cx="12" cy="13" r="4"/>',
  '❄️': '<line x1="12" y1="2" x2="12" y2="22"/><line x1="4.93" y1="4.93" x2="19.07" y2="19.07"/><line x1="2" y1="12" x2="22" y2="12"/><line x1="4.93" y1="19.07" x2="19.07" y2="4.93"/>',
  '🎨': '<path d="M12 22a9 9 0 1 1 9-10c0 1.5-1.2 2.5-2.5 2.5h-2.3c-1 0-1.7.9-1.4 1.8.4 1.3-.5 2.7-1.8 2.7Z"/><circle cx="7.5" cy="10.5" r="1"/><circle cx="12" cy="7.5" r="1"/><circle cx="16.5" cy="10.5" r="1"/>',
  '🪵': '<polygon points="12 2 2 7 12 12 22 7 12 2"/><polyline points="2 17 12 22 22 17"/><polyline points="2 12 12 17 22 12"/>',
  '🚰': '<path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z"/>',
  '🧰': '<rect x="3" y="7" width="18" height="13" rx="2"/><path d="M8 7V5a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/><line x1="3" y1="13" x2="21" y2="13"/>',
  '🔩': '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z"/>',
  '🏭': '<path d="M2 20a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V8.5a.5.5 0 0 0-.8-.4l-5.2 4V8.5a.5.5 0 0 0-.8-.4l-5.2 4V4a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2Z"/><path d="M17 18h1"/><path d="M12 18h1"/><path d="M7 18h1"/>',
  '🛢️': '<ellipse cx="12" cy="6" rx="7" ry="3"/><path d="M5 6v12a7 3 0 0 0 14 0V6"/><path d="M5 12a7 3 0 0 0 14 0"/>',
  '⚙️': '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z"/>',
  '🔌': '<path d="M12 22v-5"/><path d="M9 8V2"/><path d="M15 8V2"/><path d="M18 8v3a6 6 0 0 1-12 0V8Z"/>',
  '⚓': '<circle cx="12" cy="5" r="2"/><line x1="12" y1="7" x2="12" y2="21"/><path d="M5 12H2a10 10 0 0 0 10 10 10 10 0 0 0 10-10h-3"/><line x1="6" y1="12" x2="18" y2="12"/>',
  '🚜': '<circle cx="6" cy="17" r="3"/><circle cx="17" cy="17" r="2.2"/><path d="M3 17V8h6l4 4h4v5"/><path d="M9 8V4h3"/>',
  '🧹': '<path d="M12 3v4M3 12h4M12 17v4M17 12h4M5.6 5.6l2.8 2.8M15.6 15.6l2.8 2.8M5.6 18.4l2.8-2.8M15.6 8.4l2.8-2.8"/>',
  '🌳': '<path d="M12 22v-7"/><path d="M8 13a4 4 0 1 1 1.3-7.8A4.5 4.5 0 0 1 17.8 8 3.5 3.5 0 0 1 16 14.5H8.5A3.5 3.5 0 0 1 8 13Z"/>',
  '🛡️': '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10Z"/><path d="m9 12 2 2 4-4"/>',
  '👷': '<path d="M10 10V8a3 3 0 0 1 6 0v2"/><path d="M4 15v-3a6 6 0 0 1 6-6"/><path d="M14 6a6 6 0 0 1 6 6v3"/><path d="M2 18a1 1 0 0 0 1 1h18a1 1 0 0 0 1-1 7 7 0 0 0-7-7H9a7 7 0 0 0-7 7Z"/>',
  '🧩': '<path d="M19.439 7.85c-.049.322.059.648.289.878l1.568 1.568c.47.47.706 1.087.706 1.704s-.235 1.233-.706 1.704l-1.611 1.611a.98.98 0 0 1-1.479-.0633 5.5 5.5 0 0 0-9.014 0 .98.98 0 0 1-1.479.0633l-1.611-1.611A2.41 2.41 0 0 1 5.412 12c0-.617.235-1.234.706-1.704L7.687 8.728c.23-.23.338-.556.289-.878a5.5 5.5 0 0 1 9.014-3.07.98.98 0 0 1 .063 1.479A5.5 5.5 0 0 0 19.439 7.85Z"/>',
  '🏢': '<path d="M6 22V4a1 1 0 0 1 1-1h8a1 1 0 0 1 1 1v18"/><path d="M14 9h4a1 1 0 0 1 1 1v12"/><path d="M2 22h20"/><path d="M9 7h1"/><path d="M9 11h1"/><path d="M9 15h1"/><path d="M14 13h2"/><path d="M14 17h2"/>',
  '🎓': '<path d="M22 10 12 5 2 10l10 5 10-5Z"/><path d="M6 12v5c0 1.5 3 3 6 3s6-1.5 6-3v-5"/>',
};
const DEFAULT_CATEGORY_ICON_SVG = '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z"/>';
// Badges on the catalogue list, so the two settings that change how a job
// actually behaves are visible without opening anything. An admin should not
// have to click into three modals to find out which of their categories is
// remote.
function catBadges(cat) {
  let out = '';
  if (cat.deliveryMode === 'remote') out += '<span class="cat-tag cat-tag-remote">Remote</span>';
  const segs = Array.isArray(cat.segments) ? cat.segments : [];
  // [] means everywhere, which is the norm and not worth a badge.
  if (segs.length) {
    const label = segs.map(s => s.charAt(0).toUpperCase() + s.slice(1, 4)).join(' · ');
    out += `<span class="cat-tag cat-tag-scoped" title="Only on: ${esc(segs.join(', '))}">${esc(label)}</span>`;
  }
  return out;
}

// Only flagged when the service disagrees with its category — agreeing is the
// default and labelling it would just be noise on every row.
function svcOverrideBadge(cat, svc) {
  const mode = svc.deliveryMode;
  if (mode !== 'onsite' && mode !== 'remote') return '';
  const catMode = cat.deliveryMode === 'remote' ? 'remote' : 'onsite';
  if (mode === catMode) return '';
  return mode === 'remote'
    ? '<span class="cat-tag cat-tag-remote">Remote</span>'
    : '<span class="cat-tag cat-tag-scoped">On site</span>';
}

function categoryIconSvg(cat) {
  const inner = CATEGORY_ICON_SVGS[cat && cat.icon] || DEFAULT_CATEGORY_ICON_SVG;
  return `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${inner}</svg>`;
}

function badgeHtml(status) {
  const map = {
    pending:     ['badge-pending',  '● Pending'],
    'in-progress':['badge-progress','◆ In Progress'],
    completed:   ['badge-completed', `${icon('check', 12)} Completed`],
    cancelled:   ['badge-cancelled', `${icon('x', 12)} Cancelled`],
  };
  const [cls, label] = map[status] || ['badge-draft', status];
  return `<span class="badge ${cls}">${label}</span>`;
}

// Which part of the site the client booked from (Residential / Commercial /
// Institution / General). Colour-coded so it's scannable at a glance.
function segmentBadge(segment) {
  const map = {
    residential:  ['#0E7C66', 'Residential'],
    commercial:   ['#B8860B', 'Commercial'],
    institutions: ['#334E68', 'Institutions'],
    general:      ['#777777', 'General'],
  };
  const [color, label] = map[segment] || map.general;
  return `<span class="badge" style="background:${color}1a;color:${color};border:1px solid ${color}55;">${label}</span>`;
}

function showAlert(el, msg, type = 'error') {
  el.textContent = msg;
  el.className = `inline-alert ${type} show`;
}
function hideAlert(el) { el.classList.remove('show'); }

// ── Toast notifications ────────────────────────────────────────────────
function toast(msg, type = 'success', duration = 3500) {
  const icons = { success: icon('check', 18), error: icon('x', 18), info: icon('info', 18), warning: icon('triangle-alert', 18) };
  const t = document.createElement('div');
  t.className = `toast ${type}`;
  t.innerHTML = `<span class="toast-icon">${icons[type] || icon('info', 18)}</span><span class="toast-msg">${esc(msg)}</span>`;
  t.onclick = () => dismissToast(t);
  document.getElementById('toastContainer').appendChild(t);
  setTimeout(() => dismissToast(t), duration);
}
function dismissToast(t) {
  if (t._dismissed) return;
  t._dismissed = true;
  t.classList.add('hide');
  setTimeout(() => t.remove(), 300);
}

// ── Animated stat counter ──────────────────────────────────────────────
function animateCount(el, target) {
  const start = parseInt(el.textContent) || 0;
  if (start === target) return;
  const diff = target - start;
  const steps = 20;
  const step = diff / steps;
  let current = start;
  let count = 0;
  const timer = setInterval(() => {
    count++;
    current += step;
    el.textContent = Math.round(count < steps ? current : target);
    if (count >= steps) {
      clearInterval(timer);
      el.textContent = target;
    }
  }, 20);
}

function togglePasswordField(btn, input) {
  btn.addEventListener('click', () => {
    const show = input.type === 'password';
    input.type = show ? 'text' : 'password';
    btn.style.color = show ? 'var(--gold-dark)' : 'var(--gray-light)';
  });
}

// ═══════════════════════════════════════════════════════════════
// TAB NAVIGATION
// ═══════════════════════════════════════════════════════════════
const TAB_TITLES = {
  overview:     'Overview',
  support:      'EBUTECH Support',
  requests:     'Service Requests',
  workers:      'Worker Management',
  reports:      'Monthly Reports',
  applications: 'Professional Applications',
  ebupay:       'EBUPAY Wallets',
  payments:     'Payments review',
  'payment-settings': 'Payment settings',
  'manual-payments':  'Bank transfers',
  shop:         'Store',
  testimonials: 'Testimonials',
  services:     'Service Catalogue',
  prices:       'Price bands',
  settings:     'Settings',
};

function switchTab(tab) {
  state.activeTab = tab;
  document.querySelectorAll('.nav-item').forEach(b => b.classList.toggle('active', b.dataset.tab === tab));
  document.querySelectorAll('.tab-panel').forEach(p => p.classList.toggle('active', p.id === 'tab-' + tab));
  document.getElementById('pageTitle').textContent = TAB_TITLES[tab] || tab;
  // Support is a full page: the sidebar and the top bar step aside.
  document.getElementById('adminWrap').classList.toggle('sup-full', tab === 'support');
  document.body.classList.toggle('sup-full-page', tab === 'support');
  // Lazy load
  if (tab === 'support')      loadSupport(); else if (state.sup) supStopPolling();
  if (tab === 'requests')     loadRequests();
  if (tab === 'workers')      loadWorkers();
  if (tab === 'applications') loadApplications();
  if (tab === 'ebupay')       loadWallets();
  if (tab === 'payments')     loadPayments();
  if (tab === 'payment-settings') loadPaymentSettings();
  if (tab === 'manual-payments')  loadManualPayments();
  if (tab === 'shop')         loadShop();
  if (tab === 'testimonials') loadTestimonials();
  if (tab === 'services')     { loadCatalogue(); loadProfessions(); }
  if (tab === 'prices')       initPrices();
  if (tab === 'reports')      initReports();
  if (tab === 'settings')     populateSettings();
  // Close sidebar on mobile
  document.getElementById('sidebar').classList.remove('open');
  document.getElementById('sidebarOverlay').classList.remove('open');
  wrapTables();
}
window.switchTab = switchTab;

/**
 * Put every data table in its own horizontal scroller.
 *
 * A wide table used to push the whole PAGE sideways — the sidebar and the
 * header moved with it, so on a tablet the panel never sat still and the
 * "Add Worker" button was off the right edge. Now the table scrolls and
 * everything around it stays where it is.
 *
 * Done here rather than at each of the dozen render sites: the tables are
 * built as HTML strings all over this file, and one pass over the DOM cannot
 * be forgotten by the next person who adds a table.
 */
function wrapTables() {
  document.querySelectorAll('.data-table').forEach((t) => {
    if (t.parentElement && t.parentElement.classList.contains('table-scroll')) return;
    const box = document.createElement('div');
    box.className = 'table-scroll';
    t.parentNode.insertBefore(box, t);
    box.appendChild(t);
  });
}
window.wrapTables = wrapTables;

// Tables are re-rendered by loadWorkers(), loadRequests() and friends long
// after switchTab has finished, so watch for new ones rather than trying to
// call wrapTables at the end of every loader.
if (window.MutationObserver) {
  const mo = new MutationObserver((records) => {
    if (records.some((r) => [...r.addedNodes].some((n) =>
      n.nodeType === 1 && (n.matches?.('.data-table') || n.querySelector?.('.data-table'))))) {
      wrapTables();
    }
  });
  mo.observe(document.body, { childList: true, subtree: true });
}

document.querySelectorAll('.nav-item').forEach(btn => {
  btn.addEventListener('click', () => switchTab(btn.dataset.tab));
});
document.getElementById('viewAllBtn').addEventListener('click', () => switchTab('requests'));

// Mobile sidebar
document.getElementById('hamburgerBtn').addEventListener('click', () => {
  document.getElementById('sidebar').classList.add('open');
  document.getElementById('sidebarOverlay').classList.add('open');
});
document.getElementById('sidebarOverlay').addEventListener('click', () => {
  document.getElementById('sidebar').classList.remove('open');
  document.getElementById('sidebarOverlay').classList.remove('open');
});

// ═══════════════════════════════════════════════════════════════
// BOOT
// ═══════════════════════════════════════════════════════════════
async function boot() {
  try {
    const me = await api('GET', '/admin/auth/me');
    state.admin = me.data.admin;
    document.getElementById('sidebarAdminName').textContent = state.admin.name || 'Admin';
    document.getElementById('sidebarAdminRole').textContent = ROLE_LABEL[state.admin.role] || state.admin.role || 'admin';
    document.getElementById('headerDate').textContent = new Date().toLocaleDateString('en-NG', { weekday:'short', day:'numeric', month:'long', year:'numeric' });
    applyRoleRestrictions();
    document.getElementById('loadingScreen').style.display = 'none';
    document.getElementById('adminWrap').style.display = 'flex';
    /* A SUPPORT ACCOUNT sees Support and its own Settings, nothing else; the
       server refuses every other admin route for it (middleware/auth.js). */
    if (state.admin.role === 'support') {
      document.querySelectorAll('.nav-item').forEach((b) => { b.hidden = !['support', 'settings'].includes(b.dataset.tab); });
      document.querySelectorAll('.nav-divider').forEach((d) => { d.hidden = true; });
      switchTab('support');
      setInterval(loadSupportBadge, 60000);
      return;
    }
    loadSupportBadge();
    setInterval(loadSupportBadge, 60000);
    if (location.hash === '#support') switchTab('support');
    loadOverview();
    populateCategoryFilter();
    loadApplicationBadge();
    loadManualBadge();
    // A payments alert email links to /admin/dashboard#payments; the payment
    // settings notices to #payment-settings; "a client says they sent a bank
    // transfer" to #manual-payments (utils/siteConfig.js LINKS).
    if (location.hash === '#payments') switchTab('payments');
    if (location.hash === '#payment-settings') switchTab('payment-settings');
    if (location.hash === '#manual-payments') switchTab('manual-payments');
  } catch {
    window.location.href = '/admin';
  }
}

async function populateCategoryFilter() {
  try {
    const res = await api('GET', '/admin/services/tree');
    state.catalogue = res.data || [];
    const select = document.getElementById('serviceFilter');
    if (!select) return;
    select.innerHTML = '<option value="">All Categories</option>' +
      state.catalogue.map(c => `<option value="${c._id}">${esc(c.name)}</option>`).join('');
  } catch { /* non-critical — filter just won't populate */ }
}

// ═══════════════════════════════════════════════════════════════
// LOGOUT
// ═══════════════════════════════════════════════════════════════
document.getElementById('logoutBtn').addEventListener('click', async () => {
  try { await api('POST', '/admin/auth/logout'); } catch { /* ok */ }
  sessionStorage.removeItem('ebutech_admin_token');
  window.location.href = '/admin';
});

// ═══════════════════════════════════════════════════════════════
// OVERVIEW
// ═══════════════════════════════════════════════════════════════
async function loadOverview() {
  try {
    const [statsRes, recentRes] = await Promise.all([
      api('GET', '/admin/inquiries/stats'),
      api('GET', '/admin/inquiries?limit=5&sort=-createdAt'),
    ]);
    renderStats(statsRes.data);
    renderRecentRequests(recentRes.data || []);
    // Update nav badge with pending count
    const byStatus = statsRes.data.byStatus || [];
    const pendingEntry = byStatus.find(s => s._id === 'pending');
    const pendingCount = pendingEntry ? pendingEntry.count : 0;
    const badge = document.getElementById('navBadge');
    if (pendingCount > 0) {
      badge.textContent = pendingCount;
      badge.style.display = 'inline';
    } else {
      badge.style.display = 'none';
    }
  } catch (err) {
    document.getElementById('statsGrid').innerHTML = `<div class="state-msg"><span class="emoji">${icon('triangle-alert', 18)}</span>${esc(err.message)}</div>`;
  }
}

function renderStats(data) {
  const byStatus = data.byStatus || [];
  const getCount = (id) => (byStatus.find(s => s._id === id) || {}).count || 0;
  const total     = data.total || 0;
  const pending   = getCount('pending');
  const progress  = getCount('in-progress');
  const completed = getCount('completed');

 document.getElementById('statsGrid').innerHTML = `
    <div class="stat-card">
      <div class="stat-label">Total Requests</div>
      <div class="stat-value" id="sv-total">${total}</div>
      <div class="stat-icon">
        ${icon('clipboard-list', 24)}
      </div>
    </div>
    <div class="stat-card stat-pending">
      <div class="stat-label">Pending</div>
      <div class="stat-value" id="sv-pending">${pending}</div>
      <div class="stat-icon">
        ${icon('clock', 24)}
      </div>
    </div>
    <div class="stat-card stat-progress">
      <div class="stat-label">In Progress</div>
      <div class="stat-value" id="sv-progress">${progress}</div>
      <div class="stat-icon">
        ${icon('wrench', 24)}
      </div>
    </div>
    <div class="stat-card stat-completed">
      <div class="stat-label">Completed</div>
      <div class="stat-value" id="sv-completed">${completed}</div>
      <div class="stat-icon">
        ${icon('circle-check', 24)}
      </div>
    </div>`;

  // Animate all stat numbers
  [['sv-total', total], ['sv-pending', pending], ['sv-progress', progress], ['sv-completed', completed]]
    .forEach(([id, val]) => {
      const el = document.getElementById(id);
      if (el) animateCount(el, val);
    });
}

function renderRecentRequests(requests) {
  if (!requests.length) {
    document.getElementById('recentRequestsList').innerHTML = `<div class="state-msg"><span class="emoji">${icon('inbox', 18)}</span>No requests yet.</div>`;
    return;
  }
  const rows = requests.map(r => `
    <tr onclick="window.openRequestModal('${r._id}')">
      <td><div class="td-name">${esc(r.name)}</div><div class="td-sub">${esc(r.email)}</div></td>
      <td>${serviceCell(r)}</td>
      <td>${badgeHtml(r.status)}</td>
      <td>${fmtDate(r.createdAt)}</td>
    </tr>`).join('');
  document.getElementById('recentRequestsList').innerHTML = `
    <table class="data-table">
      <thead><tr><th>Customer</th><th>Service</th><th>Status</th><th>Date</th></tr></thead>
      <tbody>${rows}</tbody>
    </table>`;
}

// ═══════════════════════════════════════════════════════════════
// SERVICE REQUESTS
// ═══════════════════════════════════════════════════════════════
let searchTimer;
document.getElementById('searchInput').addEventListener('input', (e) => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => {
    state.requests.filters.search = e.target.value.trim();
    state.requests.page = 1;
    loadRequests();
  }, 350);
});
document.getElementById('statusFilter').addEventListener('change', (e) => {
  state.requests.filters.status = e.target.value;
  state.requests.page = 1;
  loadRequests();
});
document.getElementById('serviceFilter').addEventListener('change', (e) => {
  state.requests.filters.category = e.target.value;
  state.requests.page = 1;
  loadRequests();
});

async function loadRequests() {
  const wrap = document.getElementById('requestsTableWrap');
  wrap.innerHTML = '<div class="loading-overlay"><div class="big-spinner"></div><span>Loading…</span></div>';
  document.getElementById('requestsPagination').style.display = 'none';

  try {
    const { status, category, search } = state.requests.filters;
    let qs = `?page=${state.requests.page}&limit=15&sort=-createdAt`;
    if (status)   qs += `&status=${encodeURIComponent(status)}`;
    if (category) qs += `&category=${encodeURIComponent(category)}`;
    if (search)   qs += `&search=${encodeURIComponent(search)}`;

    const res = await api('GET', '/admin/inquiries' + qs);
    state.requests.data  = res.data || [];
    state.requests.pages = res.pagination?.pages || 1;
    state.requests.total = res.pagination?.total || 0;
    renderRequestsTable();
    renderPagination();
  } catch (err) {
    wrap.innerHTML = `<div class="state-msg"><span class="emoji">${icon('triangle-alert', 18)}</span>${esc(err.message)}</div>`;
  }
}

function renderRequestsTable() {
  const wrap = document.getElementById('requestsTableWrap');
  if (!state.requests.data.length) {
    wrap.innerHTML = `<div class="state-msg"><span class="emoji">${icon('search-x', 18)}</span>No requests match your filters.</div>`;
    return;
  }
  const rows = state.requests.data.map(r => `
    <tr onclick="window.openRequestModal('${r._id}')">
      <td><div class="td-name">${esc(r.name)}</div><div class="td-sub">${esc(r.email)}</div></td>
      <td>${esc(r.phone)}</td>
      <td><div class="td-name">${serviceCell(r)}</div><div class="td-sub">${esc(r.serviceCategory?.name || '')}</div></td>
      <td>${badgeHtml(r.status)}</td>
      <td>${fmtDate(r.createdAt)}</td>
    </tr>`).join('');
  wrap.innerHTML = `
    <table class="data-table">
      <thead><tr><th>Customer</th><th>Phone</th><th>Service</th><th>Status</th><th>Date</th></tr></thead>
      <tbody>${rows}</tbody>
    </table>`;
}

function renderPagination() {
  const pg = document.getElementById('requestsPagination');
  const { page, pages, total } = state.requests;
  if (pages <= 1) { pg.style.display = 'none'; return; }
  pg.style.display = 'flex';
  document.getElementById('paginationInfo').textContent = `${total} requests • Page ${page} of ${pages}`;
  const btns = document.getElementById('paginationBtns');
  let html = `<button class="page-btn" onclick="changePage(${page - 1})" ${page <= 1 ? 'disabled' : ''}>‹ Prev</button>`;
  for (let i = 1; i <= pages; i++) {
    if (pages > 7 && Math.abs(i - page) > 2 && i !== 1 && i !== pages) {
      if (i === page - 3 || i === page + 3) html += '<span style="padding:0 4px;color:var(--gray-light)">…</span>';
      continue;
    }
    html += `<button class="page-btn ${i === page ? 'active' : ''}" onclick="changePage(${i})">${i}</button>`;
  }
  html += `<button class="page-btn" onclick="changePage(${page + 1})" ${page >= pages ? 'disabled' : ''}>Next ›</button>`;
  btns.innerHTML = html;
}

window.changePage = (p) => {
  state.requests.page = p;
  loadRequests();
  document.getElementById('tab-requests').scrollIntoView({ behavior: 'smooth' });
};

// ─── Request detail modal ─────────────────────────────────────────────────
let currentRequestId = null;
let modalOriginalValues = {};

function trackUnsaved() {
  const dot = document.getElementById('unsavedDot');
  if (!dot) return;
  const fields = ['modalStatus','modalAppointment','modalJobPrice','modalNotes'];
  const changed = fields.some(id => {
    const el = document.getElementById(id);
    return el && el.value !== (modalOriginalValues[id] || '');
  });
  dot.classList.toggle('show', changed);
}

window.openRequestModal = async (id) => {
  currentRequestId = id;
  modalOriginalValues = {};
  const modal = document.getElementById('requestModal');
  const body  = document.getElementById('requestModalBody');
  const reqId = document.getElementById('modalReqId');
  const dot   = document.getElementById('unsavedDot');
  if (reqId) reqId.textContent = '#' + id.slice(-6).toUpperCase();
  if (dot)   dot.classList.remove('show');
  modal.classList.add('open');
  body.innerHTML = '<div class="loading-overlay"><div class="big-spinner"></div><span>Loading…</span></div>';

  try {
    const res = await api('GET', `/admin/inquiries/${id}`);
    const r = res.data;
    const attachmentsHtml = (r.attachments && r.attachments.length)
      ? `<div class="detail-item full">
           <div class="detail-label">Attachments</div>
           <div class="detail-value" style="display:flex;flex-wrap:wrap;gap:8px;">
             ${r.attachments.map(a => `<a href="${esc(a.url)}" target="_blank" rel="noopener" style="font-size:12.5px;color:var(--gold-dark);text-decoration:underline;">${icon('paperclip', 14)} ${esc(a.filename)}</a>`).join('')}
           </div>
         </div>`
      : '';
    body.innerHTML = `
      <div class="detail-grid">
        <div class="detail-item"><div class="detail-label">Customer Name</div><div class="detail-value">${esc(r.name)}</div></div>
        ${r.trackingCode ? `<div class="detail-item"><div class="detail-label">Booking Ref</div>
          <div class="detail-value" style="display:flex;align-items:center;gap:6px;">
            <strong>${esc(r.trackingCode)}</strong>
            <button onclick="copyText(${esc(JSON.stringify(r.trackingCode))}, 'Booking reference')" style="background:none;border:none;cursor:pointer;color:var(--gray-light);padding:2px;" title="Copy">
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 01-2-2V4a2 2 0 012-2h9a2 2 0 012 2v1"/></svg>
            </button>
          </div>
        </div>` : ''}
        <div class="detail-item full">
          <div class="detail-label">${bookedServices(r).length > 1
            ? 'Services Requested (' + bookedServices(r).length + ')'
            : 'Service Requested'}</div>
          ${bookedServices(r).length > 1 ? `
          <div class="detail-value" style="margin-bottom:6px;">${esc(r.serviceCategory?.name)}</div>
          <ol class="svc-scope">${bookedServices(r).map(n => `<li>${esc(n)}</li>`).join('')}</ol>
          <div class="svc-scope-note">All ${bookedServices(r).length} are one visit by one professional, quote for the whole job.</div>`
          : `<div class="detail-value">${esc(r.serviceCategory?.name)} › <strong>${esc(bookedServices(r)[0] || '-')}</strong></div>`}
        </div>
        <div class="detail-item"><div class="detail-label">Email</div>
          <div class="detail-value" style="display:flex;align-items:center;gap:6px;">
            <a href="mailto:${esc(r.email)}" style="color:var(--gold-dark)">${esc(r.email)}</a>
            <button onclick="copyText(${esc(JSON.stringify(r.email || ''))}, 'Email')" style="background:none;border:none;cursor:pointer;color:var(--gray-light);padding:2px;" title="Copy">
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 01-2-2V4a2 2 0 012-2h9a2 2 0 012 2v1"/></svg>
            </button>
          </div>
        </div>
        <div class="detail-item"><div class="detail-label">Phone</div>
          <div class="detail-value" style="display:flex;align-items:center;gap:6px;">
            <a href="tel:${esc(r.phone)}" style="color:var(--gold-dark)">${esc(r.phone)}</a>
            <button onclick="copyText(${esc(JSON.stringify(r.phone || ''))}, 'Phone')" style="background:none;border:none;cursor:pointer;color:var(--gray-light);padding:2px;" title="Copy">
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 01-2-2V4a2 2 0 012-2h9a2 2 0 012 2v1"/></svg>
            </button>
          </div>
        </div>
        <div class="detail-item"><div class="detail-label">State</div><div class="detail-value">${esc(r.state)}</div></div>
        <div class="detail-item"><div class="detail-label">Booked From</div><div class="detail-value">${segmentBadge(r.segment)}</div></div>
        <div class="detail-item"><div class="detail-label">Property Type</div><div class="detail-value">${esc(r.propertyType || '-')}</div></div>
        ${r.estimate && r.estimate.typical ? `
        <div class="detail-item"><div class="detail-label">EBUTECH estimate</div>
          <div class="detail-value" title="What the client was shown when they booked. Snapshotted. Not today's price grid.">
            <strong>${fmtNaira(r.estimate.typical)}</strong>
            <span style="color:var(--gray-light);font-size:12px;"> (${fmtNaira(r.estimate.min)}–${fmtNaira(r.estimate.max)})</span>
            ${r.estimate.basis === 'partial' ? '<span style="color:#92400e;font-size:12px;display:block;">part of this booking is priced on site</span>' : ''}
            ${r.estimate.excludesMaterials ? '<span style="color:#92400e;font-size:12px;display:block;">excludes materials</span>' : ''}
          </div>
        </div>` : ''}
        <div class="detail-item full"><div class="detail-label">Address</div><div class="detail-value">${esc(r.address || (r.isRemote ? 'Remote, delivered online' : '-'))}</div></div>
        <div class="detail-item"><div class="detail-label">Preferred Date</div><div class="detail-value">${r.preferredDate ? fmtDate(r.preferredDate) : '-'}</div></div>
        <div class="detail-item"><div class="detail-label">Submitted</div><div class="detail-value">${fmtTime(r.createdAt)}</div></div>
        <div class="detail-item"><div class="detail-label">Current Status</div><div class="detail-value">${badgeHtml(r.status)}</div></div>
        ${r.assignedWorker && r.assignedWorker.name
          ? `<div class="detail-item"><div class="detail-label">Assigned Worker</div><div class="detail-value">${icon('hard-hat', 16)} ${esc(r.assignedWorker.name)} <span class="worker-code-pill">${esc(r.assignedWorker.verificationCode)}</span></div></div>`
          : (r.technician ? `<div class="detail-item"><div class="detail-label">Assigned Technician (legacy)</div><div class="detail-value">${icon('hard-hat', 16)} ${esc(r.technician)}</div></div>` : '')}
        ${r.preferredWorker && r.preferredWorker.name
          ? `<div class="detail-item full"><div class="detail-label">Client requested</div><div class="detail-value" style="font-weight:700;color:#92400e;">${icon('star', 16)} ${esc(r.preferredWorker.name)}${r.preferredWorker.fromCode ? ` <span class="worker-code-pill">worked together on ${esc(r.preferredWorker.fromCode)}</span>` : ''}${
              r.preferredWorker.honoured === true ? ' <span style="color:#166534;font-weight:700;">assigned</span>'
              : r.preferredWorker.honoured === false ? ' <span style="color:#9a3412;font-weight:700;">someone else was assigned</span>'
              : ' <span style="color:#6b7280;">assign them if they are free</span>'
            }</div></div>`
          : ''}
        ${r.jobPrice != null ? `<div class="detail-item"><div class="detail-label">Job Price</div><div class="detail-value" style="font-weight:700;color:#166534;">${fmtNaira(r.jobPrice)}</div></div>` : ''}
        <div class="detail-item full">
          <div class="detail-label">Customer Description</div>
          <div class="detail-message">${esc(r.message)}</div>
        </div>
        ${attachmentsHtml}
      </div>

      ${moneyOnJobHtml(r)}
      ${clientReportsHtml(r)}

      <div class="modal-divider"></div>
      <h4 style="font-size:14px;font-weight:700;margin-bottom:14px;display:flex;align-items:center;gap:8px;">
        ${icon('settings', 18)}
        Update Request
      </h4>

      <div class="inline-alert" id="requestSaveAlert"></div>

      <div class="form-row">
        <div class="form-group">
            <label>Status *</label>
            <select id="modalStatus">
              <option value="pending" ${r.status === 'pending' ? 'selected' : ''}>
                Pending
              </option>
              <option value="in-progress" ${r.status === 'in-progress' ? 'selected' : ''}>
                In Progress
              </option>
              <option value="completed" ${r.status === 'completed' ? 'selected' : ''}>
                 Completed
              </option>
              <option value="cancelled" ${r.status === 'cancelled' ? 'selected' : ''}>
                Cancelled
              </option>
           </select>
        </div>
        <div class="form-group">
          <label>Appointment Date (optional)</label>
          <input type="date" id="modalAppointment" value="${r.appointmentDate ? new Date(r.appointmentDate).toISOString().split('T')[0] : ''}" />
        </div>
      </div>

      <div class="modal-divider"></div>
      <h4 style="font-size:14px;font-weight:700;margin-bottom:14px;display:flex;align-items:center;gap:8px;">
        ${icon('hard-hat', 18)} Assign Worker
      </h4>
      <div id="assignWorkerSection">${renderAssignWorkerSection(r)}</div>

      <div class="form-row" style="margin-top:18px;">
        <div class="form-group">
          <label>Job Price in ₦ (optional)</label>
          <input type="number" id="modalJobPrice" min="0" step="100"
            value="${r.jobPrice != null ? r.jobPrice : ''}"
            placeholder="e.g. 45000" />
        </div>
      </div>
      <div class="form-group">
        <label>Internal Notes (optional)</label>
        <textarea id="modalNotes" rows="3" placeholder="Notes visible only to admins…" maxlength="1000">${esc(r.adminNotes||'')}</textarea>
        <div class="char-count" id="notesCharCount">${(r.adminNotes||'').length}/1000</div>
      </div>
      <div class="modal-divider"></div>
      <button class="btn btn-danger btn-sm${offClass()}"${offAttr()} onclick="deleteRequest('${r._id}')">${icon('trash-2', 16)} Delete this request</button>
    `;

    // Store original values for unsaved-changes detection
    modalOriginalValues = {
      modalStatus:      r.status,
      modalAppointment: r.appointmentDate ? new Date(r.appointmentDate).toISOString().split('T')[0] : '',
      modalJobPrice:    r.jobPrice != null ? String(r.jobPrice) : '',
      modalNotes:       r.adminNotes || '',
    };

    // Wire unsaved dot
    ['modalStatus','modalAppointment','modalJobPrice','modalNotes']
      .forEach(fid => {
        const el = document.getElementById(fid);
        if (el) el.addEventListener('input', trackUnsaved);
        if (el && el.tagName === 'SELECT') el.addEventListener('change', trackUnsaved);
      });

    // Character counter for notes
    const notesEl = document.getElementById('modalNotes');
    const counterEl = document.getElementById('notesCharCount');
    if (notesEl && counterEl) {
      notesEl.addEventListener('input', () => {
        const len = notesEl.value.length;
        counterEl.textContent = `${len}/1000`;
        counterEl.className = 'char-count' + (len > 950 ? ' over' : len > 800 ? ' warn' : '');
      });
    }

    // Assign Worker picker (no-op if a worker is already assigned — that
    // branch of renderAssignWorkerSection has no picker to wire up)
    initAssignWorkerPicker(r);
  } catch (err) {
    body.innerHTML = `<div class="state-msg"><span class="emoji">${icon('triangle-alert', 18)}</span>${esc(err.message)}</div>`;
  }
};

document.getElementById('saveRequestBtn').addEventListener('click', async () => {
  if (!currentRequestId) return;
  const btn   = document.getElementById('saveRequestBtn');
  const alertEl = document.getElementById('requestSaveAlert');
  if (!alertEl) return;
  hideAlert(alertEl);
  btn.classList.add('loading'); btn.disabled = true;

  try {
    const body = {
      status:          document.getElementById('modalStatus').value,
      adminNotes:      document.getElementById('modalNotes').value.trim(),
      appointmentDate: document.getElementById('modalAppointment').value || undefined,
      jobPrice:        document.getElementById('modalJobPrice').value,
    };
    await api('PATCH', `/admin/inquiries/${currentRequestId}`, body);
    showAlert(alertEl, '✓ Changes saved successfully!', 'success');
    // Clear unsaved dot + update original values
    const dot = document.getElementById('unsavedDot');
    if (dot) dot.classList.remove('show');
    modalOriginalValues.modalStatus      = body.status;
    modalOriginalValues.modalNotes       = body.adminNotes;
    modalOriginalValues.modalAppointment = body.appointmentDate || '';
    modalOriginalValues.modalJobPrice    = body.jobPrice || '';
    // Toast + refresh
    toast(`Request updated → ${body.status.replace('-',' ')}`, 'success');
    loadOverview();
    if (state.activeTab === 'requests') loadRequests();
  } catch (err) {
    showAlert(alertEl, err.message, 'error');
    toast(err.message, 'error');
  } finally {
    btn.classList.remove('loading'); btn.disabled = false;
  }
});

window.deleteRequest = (id) => {
  if (!requireAdmin()) return;
  openConfirm('Delete Service Request', 'This will permanently remove the request. This action cannot be undone.', async () => {
    await api('DELETE', `/admin/inquiries/${id}`);
    closeModal('requestModal');
    toast('Service request deleted', 'info');
    loadOverview();
    if (state.activeTab === 'requests') loadRequests();
  });
};

// Refresh stats & badge whenever the request modal closes (via button, backdrop, or Escape)
(function () {
  const origClose = closeModal;
  const patchedCloseModal = function (id) {
    origClose(id);
    if (id === 'requestModal') loadOverview();
  };
  // Patch closeModalOn wiring for requestModal
  ['closeRequestModal', 'closeRequestModalFooter'].forEach(btnId => {
    const el = document.getElementById(btnId);
    if (el) el.addEventListener('click', () => patchedCloseModal('requestModal'));
  });
  document.getElementById('requestModal').addEventListener('click', (e) => {
    if (e.target === document.getElementById('requestModal')) patchedCloseModal('requestModal');
  });
})();

// ═══════════════════════════════════════════════════════════════
// WORKERS (Worker Management System + Assignment Workflow)
// ═══════════════════════════════════════════════════════════════

// Professions used to live here as TWO hardcoded arrays plus a category→
// profession map — a third vocabulary on top of the two in the models, none of
// which agreed. They are gone. state.professions is loaded from
// GET /api/admin/professions, and each profession carries the categories it
// covers, which is what both the assign picker and the client-facing label now
// read. Adding a role is an admin action, not a deploy.

// ─── Professions ─────────────────────────────────────────────────────────────
// One list, loaded from the server, replacing the three hardcoded arrays that
// used to disagree with each other. Everything that offers a profession — this
// panel, the public application form, the app — now reads the same rows.
state.professions = [];

async function loadProfessions() {
  try {
    const res = await api('GET', '/admin/professions');
    state.professions = (res && res.data) || [];
  } catch (err) {
    // Not fatal: the selects fall back to whatever they already hold, and the
    // tag inputs still accept free text, which is how a new profession gets
    // created anyway.
    state.professions = state.professions || [];
  }
  refreshProfessionSelects();
  // The Professions panel, if it is the one on screen. Guarded rather than
  // called unconditionally because every other caller of this only wants the
  // selects refilled.
  if (typeof renderProfessions === 'function' && document.getElementById('professionsWrap')) {
    renderProfessions();
  }
}

function refreshProfessionSelects() {
  const names = state.professions.filter(p => p.isActive !== false).map(p => p.name);
  const opts = names.map(n => `<option value="${esc(n)}">${esc(n)}</option>`).join('');

  const filter = document.getElementById('workerProfessionFilter');
  if (filter) {
    const keep = filter.value;
    filter.innerHTML = '<option value="">All Professions</option>' + opts;
    filter.value = keep;
  }
  const main = document.getElementById('wProfession');
  if (main) {
    const keep = main.value;
    main.innerHTML = '<option value="">Select profession…</option>' + opts;
    // A worker created before this profession list existed may hold a label
    // that is no longer offered. Keep it selectable rather than silently
    // blanking their record the next time someone opens the modal.
    if (keep && names.indexOf(keep) === -1) {
      main.innerHTML += `<option value="${esc(keep)}" selected>${esc(keep)}</option>`;
    }
    main.value = keep;
  }
  const dl = document.getElementById('professionDatalist');
  if (dl) dl.innerHTML = opts;

  const appFilter = document.getElementById('appProfessionFilter');
  if (appFilter) {
    const keep = appFilter.value;
    appFilter.innerHTML = '<option value="">All Professions</option>' + opts;
    appFilter.value = keep;
  }
}

/**
 * A free-typing tag list. Deliberately not a fixed multi-select: the point of
 * moving professions into the database is that an admin can add one that did
 * not exist a moment ago, and a picker of existing values cannot express that.
 */
function tagInput(wrapId, listId, inputId) {
  const wrap = document.getElementById(wrapId);
  const list = document.getElementById(listId);
  const input = document.getElementById(inputId);
  if (!wrap || !list || !input) return null;

  let values = [];
  const norm = (v) => String(v || '').trim().toLowerCase();

  function paint() {
    list.innerHTML = values.map((v, i) =>
      `<span class="tag">${esc(v)}<button type="button" data-tag-rm="${i}" aria-label="Remove ${esc(v)}">×</button></span>`
    ).join('');
  }
  function add(raw) {
    const v = String(raw || '').trim().slice(0, 80);
    if (!v || values.some(x => norm(x) === norm(v))) { input.value = ''; return; }
    values.push(v);
    input.value = '';
    paint();
  }

  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ',') { e.preventDefault(); add(input.value); return; }
    // Backspace on an empty box removes the last tag — the behaviour every
    // tag input has, and its absence is immediately annoying.
    if (e.key === 'Backspace' && !input.value && values.length) { values.pop(); paint(); }
  });
  // Typed but never confirmed: committing on blur stops a value being silently
  // dropped because someone tabbed to Save instead of pressing Enter.
  input.addEventListener('blur', () => add(input.value));
  wrap.addEventListener('click', (e) => {
    const rm = e.target.closest('[data-tag-rm]');
    if (rm) { values.splice(Number(rm.dataset.tagRm), 1); paint(); return; }
    input.focus();
  });

  return {
    get: () => values.slice(),
    set: (next) => { values = (next || []).map(String).filter(Boolean); paint(); },
    clear: () => { values = []; input.value = ''; paint(); },
    flush: () => add(input.value),
  };
}

const catProfTags = tagInput('catProfWrap', 'catProfList', 'catProfInput');
const workerProfTags = tagInput('wProfWrap', 'wProfList', 'wProfInput');

// The 36 states plus the FCT. Genuinely static — unlike the professions above,
// this list does not change because an admin adds something.
const NIGERIA_STATES = [
  'Abia', 'Adamawa', 'Akwa Ibom', 'Anambra', 'Bauchi', 'Bayelsa', 'Benue', 'Borno',
  'Cross River', 'Delta', 'Ebonyi', 'Edo', 'Ekiti', 'Enugu', 'FCT - Abuja', 'Gombe',
  'Imo', 'Jigawa', 'Kaduna', 'Kano', 'Katsina', 'Kebbi', 'Kogi', 'Kwara', 'Lagos',
  'Nasarawa', 'Niger', 'Ogun', 'Ondo', 'Osun', 'Oyo', 'Plateau', 'Rivers', 'Sokoto',
  'Taraba', 'Yobe', 'Zamfara',
];

function populateWorkerStaticSelects() {
  // Professions are no longer static — they come from the database via
  // loadProfessions(), so a role added this morning is selectable this
  // morning. Only the states are genuinely fixed.
  const stateOptions = NIGERIA_STATES.map(s => `<option value="${esc(s)}">${esc(s)}</option>`).join('');
  const wState = document.getElementById('wState');
  if (wState) wState.innerHTML = '<option value="">Select state…</option>' + stateOptions;
}
populateWorkerStaticSelects();
loadProfessions();

async function loadWorkers() {
  const wrap = document.getElementById('workersTableWrap');
  wrap.innerHTML = '<div class="loading-overlay"><div class="big-spinner"></div><span>Loading workers…</span></div>';
  try {
    const search = document.getElementById('workerSearchInput').value.trim();
    const profession = document.getElementById('workerProfessionFilter').value;
    const isActive = document.getElementById('workerStatusFilter').value;

    const params = new URLSearchParams();
    if (search) params.set('search', search);
    if (profession) params.set('profession', profession);
    if (isActive) params.set('isActive', isActive);

    const res = await api('GET', `/admin/workers?${params.toString()}`);
    state.workers = res.data || [];
    renderWorkersTable();
  } catch (err) {
    wrap.innerHTML = `<div class="state-msg"><span class="emoji">${icon('triangle-alert', 18)}</span>${esc(err.message)}</div>`;
  }
}

/* Can this worker actually be paid? The payout run silently skips anyone who
   cannot be, so without this column the first anyone hears of it is the
   worker asking where their money is. "Review" and "Held" both need somebody
   to act, so they read as gold rather than grey. */
function payoutPill(w) {
  const p = (w && w.payout) || {};
  const held = p.holdUntil && new Date(p.holdUntil) > new Date();
  if (!p.accountLast4) return '<span class="badge badge-draft">Not set up</span>';
  if (p.status === 'rejected') return '<span class="badge badge-cancelled">Rejected</span>';
  if (p.status === 'pending_review') return '<span class="badge badge-pending">Review</span>';
  if (held) return '<span class="badge badge-progress">Held 48h</span>';
  if (p.status === 'verified') {
    return `<span class="badge badge-published">Ready</span>`
      + `<div class="td-sub">${esc(p.bankName || '')} ••${esc(p.accountLast4)}</div>`;
  }
  return '<span class="badge badge-draft">-</span>';
}

function renderWorkersTable() {
  const wrap = document.getElementById('workersTableWrap');
  if (!state.workers.length) {
    wrap.innerHTML = `<div class="state-msg"><span class="emoji">${icon('users', 18)}</span>No workers match your filters.</div>`;
    return;
  }
  const rows = state.workers.map(w => `
    <tr>
      <td><div class="td-name">${esc(w.fullName)}</div><div class="td-sub">${esc(w.email)}</div></td>
      <td><span class="worker-loc-pill">${esc(w.state) || '-'}</span></td>
      <td>${esc(w.phone)}</td>
      <td>${esc(w.profession)}${(w.professions || []).length
        ? `<span class="prof-extra" title="Also: ${esc((w.professions || []).join(', '))}">+${(w.professions || []).length}</span>`
        + `<div class="prof-also">${esc((w.professions || []).join(' · '))}</div>`
        : ''}</td>
      <td><span class="worker-code-pill">${esc(w.verificationCode)}</span>
        ${w.workerNumber ? `<div class="app-ref" style="margin-top:4px">${esc(w.workerNumber)}</div>` : ''}</td>
      <td>${payoutPill(w)}</td>
      <td><span class="badge ${w.isActive ? 'badge-published' : 'badge-draft'}">${w.isActive ? 'Active' : 'Inactive'}</span>
        ${w.isActive ? `<div style="margin-top:4px">${dutyBadge(w)}</div>` : ''}</td>
      <td style="white-space:nowrap;">
        <button class="btn btn-outline btn-sm" onclick="openWorkerModal('${w._id}')">Edit</button>
        <a class="btn btn-outline btn-sm" href="/api/admin/workers/${w._id}/record" target="_blank" rel="noopener">Record</a>
        <button class="btn btn-outline btn-sm${offClass()}"${offAttr()} onclick="sendWorkerLogin('${w._id}', ${esc(JSON.stringify(w.fullName))})" title="Send this worker their portal login / set-PIN link">Login</button>
        <button class="btn btn-danger btn-sm${offClass()}"${offAttr()} onclick="deleteWorker('${w._id}')">Del</button>
      </td>
    </tr>`).join('');
  wrap.innerHTML = `
    <table class="data-table">
      <thead><tr><th>Name</th><th>Location</th><th>Phone</th><th>Profession</th><th>Codes</th><th>Payout</th><th>Status</th><th></th></tr></thead>
      <tbody>${rows}</tbody>
    </table>`;
}

let workerFilterTimer;
document.getElementById('workerSearchInput').addEventListener('input', () => {
  clearTimeout(workerFilterTimer);
  workerFilterTimer = setTimeout(loadWorkers, 300);
});
document.getElementById('workerProfessionFilter').addEventListener('change', loadWorkers);
document.getElementById('workerStatusFilter').addEventListener('change', loadWorkers);

let editingWorkerId = null;

document.getElementById('addWorkerBtn').addEventListener('click', () => {
  editingWorkerId = null;
  document.getElementById('workerModalTitle').textContent = 'Add Worker';
  document.getElementById('workerBtnText').textContent = 'Add Worker';
  document.getElementById('workerCodeBox').style.display = 'none';
  document.getElementById('wActiveRow').style.display = 'none';
  ['wFullName', 'wPhone', 'wEmail', 'wNotes'].forEach(id => document.getElementById(id).value = '');
  document.getElementById('wState').value = '';
  document.getElementById('wProfession').value = '';
  if (workerProfTags) workerProfTags.clear();
  document.getElementById('wActive').checked = true;
  hideAlert(document.getElementById('workerAlert'));
  document.getElementById('workerModal').classList.add('open');
});

// (Re)send a worker their portal login. If email is configured the link is
// emailed to the worker; otherwise the server returns the link + Worker Number
// so the admin can pass them on manually. Use for workers who never set a PIN.
window.sendWorkerLogin = (id, name) => {
  if (!requireAdmin()) return;
  openConfirm(
    'Send login link',
    `Send ${name || 'this worker'} their worker-portal login / set-PIN link?`,
    async () => {
      try {
        const res = await api('POST', `/admin/workers/${id}/send-login`);
        const d = res.data || {};
        if (d.emailed) {
          toast(res.message || `Login link emailed. Worker Number: ${d.workerNumber}`, 'success', 6000);
        } else if (d.setupUrl) {
          // Email not configured — show the link for the admin to hand over.
          openConfirm(
            `Worker Number: ${d.workerNumber}`,
            `Email isn't configured, so share this one-time set-PIN link with the worker directly: ${d.setupUrl}`,
            () => { copyText(d.setupUrl, 'Setup link'); },
            { confirmText: 'Copy link', danger: false }
          );
        } else {
          toast(res.message || 'Login provisioned.', 'success', 5000);
        }
      } catch (e) {
        toast(e.message || 'Could not send the login link.', 'error');
      }
    },
    { confirmText: 'Send link', danger: false }
  );
};

window.openWorkerModal = (id) => {
  const w = state.workers.find(x => x._id === id);
  if (!w) return;
  editingWorkerId = id;
  document.getElementById('workerModalTitle').textContent = 'Edit Worker';
  document.getElementById('workerBtnText').textContent = 'Save Changes';
  document.getElementById('workerCodeBox').style.display = 'flex';
  document.getElementById('workerCodeDisplay').textContent = w.verificationCode;
  document.getElementById('wActiveRow').style.display = 'flex';
  document.getElementById('wFullName').value = w.fullName || '';
  document.getElementById('wPhone').value = w.phone || '';
  document.getElementById('wEmail').value = w.email || '';
  document.getElementById('wState').value = w.state || '';
  document.getElementById('wProfession').value = w.profession || '';
  if (workerProfTags) workerProfTags.set(w.professions || []);
  document.getElementById('wNotes').value = w.notes || '';
  document.getElementById('wActive').checked = w.isActive !== false;
  hideAlert(document.getElementById('workerAlert'));
  document.getElementById('workerModal').classList.add('open');
};

document.getElementById('saveWorkerBtn').addEventListener('click', async () => {
  const alertEl = document.getElementById('workerAlert');
  const btn = document.getElementById('saveWorkerBtn');
  hideAlert(alertEl);

  const payload = {
    fullName: document.getElementById('wFullName').value.trim(),
    phone: document.getElementById('wPhone').value.trim(),
    email: document.getElementById('wEmail').value.trim(),
    state: document.getElementById('wState').value,
    profession: document.getElementById('wProfession').value,
    // Every other trade this worker covers. Sent on create and on edit, so a
    // secondary qualification can be added or removed like any other field.
    professions: workerProfTags ? (workerProfTags.flush(), workerProfTags.get()) : [],
    notes: document.getElementById('wNotes').value.trim(),
  };
  if (editingWorkerId) payload.isActive = document.getElementById('wActive').checked;

  if (!payload.fullName)   { showAlert(alertEl, 'Full name is required.'); return; }
  if (!payload.phone)      { showAlert(alertEl, 'Phone number is required.'); return; }
  if (!payload.email)      { showAlert(alertEl, 'Email address is required.'); return; }
  if (!payload.state)      { showAlert(alertEl, 'State is required.'); return; }
  if (!payload.profession) { showAlert(alertEl, 'Profession/sector is required.'); return; }

  btn.classList.add('loading'); btn.disabled = true;
  try {
    if (editingWorkerId) {
      await api('PATCH', `/admin/workers/${editingWorkerId}`, payload);
      toast('Worker updated', 'success');
    } else {
      const res = await api('POST', '/admin/workers', payload);
      toast(`Worker added, code ${res.data.verificationCode}`, 'success', 5000);
    }
    closeModal('workerModal');
    loadWorkers();
  } catch (err) {
    showAlert(alertEl, err.message);
    toast(err.message, 'error');
  } finally {
    btn.classList.remove('loading'); btn.disabled = false;
  }
});

window.deleteWorker = (id) => {
  if (!requireAdmin()) return;
  openConfirm('Delete Worker', 'This permanently removes the worker from your roster. Past job assignments already on file are unaffected. This action cannot be undone.', async () => {
    await api('DELETE', `/admin/workers/${id}`);
    toast('Worker deleted', 'info');
    loadWorkers();
  });
};

closeModalOn('workerModal', ['closeWorkerModal', 'closeWorkerModalFooter']);

// ── Printable Worker Records ─────────────────────────────────────────────────
document.getElementById('printWorkersBtn').addEventListener('click', () => {
  const list = state.workers;
  const printArea = document.getElementById('workerPrintArea');
  if (!list.length) { toast('No workers to print, adjust your filters.', 'error'); return; }

  const rows = list.map(w => `
    <tr>
      <td>${esc(w.fullName)}</td>
      <td>${esc(w.email)}</td>
      <td>${esc(w.phone)}</td>
      <td>${esc(w.profession)}${(w.professions || []).length
        ? `<span class="prof-extra" title="Also: ${esc((w.professions || []).join(', '))}">+${(w.professions || []).length}</span>`
        + `<div class="prof-also">${esc((w.professions || []).join(' · '))}</div>`
        : ''}</td>
      <td>${esc(w.state)}</td>
      <td>${esc(w.verificationCode)}</td>
    </tr>`).join('');

  printArea.innerHTML = `
    <div style="padding:32px;font-family:Inter,Arial,sans-serif;">
      <h1 style="font-size:20px;margin-bottom:4px;">EBUTECH: Worker Records</h1>
      <p style="font-size:12px;color:#666;margin-bottom:20px;">Printed ${new Date().toLocaleString('en-NG', { dateStyle: 'medium', timeStyle: 'short' })} · ${list.length} worker(s)</p>
      <table style="width:100%;border-collapse:collapse;font-size:12px;">
        <thead>
          <tr style="background:#f4f5f7;text-align:left;">
            <th style="padding:8px;border:1px solid #ddd;">Name</th>
            <th style="padding:8px;border:1px solid #ddd;">Email</th>
            <th style="padding:8px;border:1px solid #ddd;">Phone</th>
            <th style="padding:8px;border:1px solid #ddd;">Profession</th>
            <th style="padding:8px;border:1px solid #ddd;">State</th>
            <th style="padding:8px;border:1px solid #ddd;">Verification Code</th>
          </tr>
        </thead>
        <tbody style="color:#111;">${rows.replace(/<td>/g, '<td style="padding:8px;border:1px solid #ddd;">')}</tbody>
      </table>
    </div>`;

  document.body.classList.add('printing-workers');
  window.print();
  setTimeout(() => document.body.classList.remove('printing-workers'), 500);
});

// ── Assign Worker (rendered inside the Service Request detail modal) ────────
function renderAssignWorkerSection(r) {
  if (r.assignedWorker && r.assignedWorker.name) {
    return `
      <div class="assigned-worker-card">
        <div class="detail-item"><div class="detail-label">Name</div><div class="detail-value">${esc(r.assignedWorker.name)}</div></div>
        <div class="detail-item"><div class="detail-label">Phone</div><div class="detail-value">${esc(r.assignedWorker.phone)}</div></div>
        <div class="detail-item"><div class="detail-label">Profession</div><div class="detail-value">${esc(r.assignedWorker.profession)}</div></div>
        <div class="detail-item"><div class="detail-label">Verification Code</div><div class="detail-value"><span class="worker-code-pill">${esc(r.assignedWorker.verificationCode)}</span></div></div>
      </div>
      <p style="font-size:12.5px;color:var(--gray-light);margin-top:8px;">
        Assigned ${fmtTime(r.assignedAt)}. Client and worker were both emailed automatically. To assign someone else, select a new worker below.
      </p>
      <div class="form-row" style="margin-top:10px;">
        <div class="form-group">
          <label>Reassign to a different worker</label>
          <select id="assignProfessionSelect"><option value="">All professions</option></select>
        </div>
        <div class="form-group">
          <label>&nbsp;</label>
          <select id="assignWorkerSelect"><option value="">Loading workers…</option></select>
        </div>
      </div>
      <button class="btn btn-outline btn-sm" id="assignWorkerBtn" type="button">Reassign Worker</button>`;
  }

  return `
    <div class="form-row">
      <div class="form-group">
        <label>Filter by profession</label>
        <select id="assignProfessionSelect"><option value="">All professions</option></select>
      </div>
      <div class="form-group">
        <label>Select worker *</label>
        <select id="assignWorkerSelect"><option value="">Loading workers…</option></select>
      </div>
    </div>
    <button class="btn btn-primary btn-sm" id="assignWorkerBtn" type="button">
      ${icon('user-check', 14)} Assign Worker
    </button>
    <span class="spinner" id="assignWorkerSpinner" style="display:none;margin-left:8px;"></span>`;
}

async function initAssignWorkerPicker(r) {
  const profSelect = document.getElementById('assignProfessionSelect');
  const workerSelect = document.getElementById('assignWorkerSelect');
  const assignBtn = document.getElementById('assignWorkerBtn');
  if (!profSelect || !workerSelect || !assignBtn) return; // nothing to wire

  // Professions that cover the booked category. This is the answer to "who can
  // actually do this job", and it comes from the same links that decide which
  // profession the client is shown.
  const categoryId = String((r.serviceCategory && (r.serviceCategory.id || r.serviceCategory._id)) || '');
  const covering = (state.professions || [])
    .filter(p => p.isActive !== false && (p.categories || []).indexOf(categoryId) !== -1)
    .map(p => p.name);
  const coveringSet = new Set(covering.map(n => String(n).toLowerCase()));

  profSelect.innerHTML = '<option value="">All professions</option>'
    + (state.professions || []).filter(p => p.isActive !== false)
        .map(p => `<option value="${esc(p.name)}">${esc(p.name)}</option>`).join('');

  // Left on "All professions" on purpose. Pre-filtering to one hides everyone
  // else, and EBUTECH is short-staffed — the person who can take the job is
  // often not the one whose MAIN profession matches. So show everybody, and
  // mark who covers it.
  async function refreshWorkerOptions() {
    workerSelect.innerHTML = '<option value="">Loading workers…</option>';
    try {
      // withDuty: who is already on the way to somebody's house. The assign
      // endpoint refuses those, so the picker has to say so before the click —
      // a refusal a dispatcher only meets after choosing reads as a bug.
      const params = new URLSearchParams({ isActive: 'true', withDuty: '1' });
      if (profSelect.value) params.set('profession', profSelect.value);
      const res = await api('GET', `/admin/workers?${params.toString()}`);
      const workers = res.data || [];
      if (!workers.length) {
        workerSelect.innerHTML = '<option value="">No active workers for this profession</option>';
        return;
      }

      // Does this worker hold ANY profession covering the booked category —
      // main or secondary? That is the whole point of recording more than one.
      const holds = (w) => [w.profession].concat(w.professions || [])
        .filter(Boolean).map(x => String(x).toLowerCase());
      const canDoIt = (w) => holds(w).some(x => coveringSet.has(x));

      // Qualified first, then whoever is actually free. An admin scanning a
      // long list should not have to read all of it to find the two people who
      // can take the job today.
      //
      // Off-duty workers are sorted DOWN, never removed: EBUTECH assigns by
      // hand and sometimes needs to ring someone who is off and ask. A picker
      // that hid them would send the admin to WhatsApp.
      // Somebody mid-journey to another client goes to the BOTTOM and is
      // disabled: the endpoint will refuse them, so offering them as a choice
      // is offering a click that cannot work. Unlike off-duty, this is not a
      // "ring them and ask" — a second address means the first client is
      // waiting for a professional who is not coming.
      // Not fully provisioned — no worker number, no PIN, no badge code, or off
      // the roster. The assign endpoint refuses these outright and takes no
      // override, so they go below even the busy ones: there is nothing a
      // dispatcher can do here except finish setting the worker up.
      const unverified = (w) => (w.verificationGaps || []).length > 0;
      const free = (w) => w.isAvailable !== false;
      const onAJob = (w) => w.onAJob === true;
      const ranked = workers.slice().sort((a, b) =>
        (unverified(a) ? 1 : 0) - (unverified(b) ? 1 : 0)
        || (onAJob(a) ? 1 : 0) - (onAJob(b) ? 1 : 0)
        || (canDoIt(b) ? 1 : 0) - (canDoIt(a) ? 1 : 0)
        || (free(b) ? 1 : 0) - (free(a) ? 1 : 0));

      workerSelect.innerHTML = '<option value="">Select a worker…</option>' +
        ranked.map(w => {
          // The profession this worker would be presented to the CLIENT as, so
          // the admin can see it before assigning rather than after.
          const shown = holds(w).findIndex(x => coveringSet.has(x));
          const label = shown >= 0
            ? [w.profession].concat(w.professions || []).filter(Boolean)[shown]
            : w.profession;
          const mark = canDoIt(w) ? '✓ ' : '';
          const extra = shown > 0 ? `, client sees "${label}"` : '';
          // Said in the option itself, because a <select> shows one line and an
          // admin picking from it cannot see a badge in a table behind it.
          const duty = w.isAvailable === false
            ? ` · OFF DUTY${w.availabilityChangedAt ? ' ' + sinceLabel(w.availabilityChangedAt) : ''}`
            : '';
          const busy = onAJob(w) ? ' · ON A JOB. Not yet arrived' : '';
          // Says WHICH of the four is missing. "Not verified" on its own sends
          // an admin hunting through a record for the field, and they guess.
          const gaps = unverified(w) ? ` · NOT SET UP, ${(w.verificationGaps || []).join('; ')}` : '';
          const blocked = onAJob(w) || unverified(w);
          return `<option value="${w._id}"${blocked ? ' disabled' : ''}>${mark}${esc(w.fullName)}, ${esc(w.profession)} (${esc(w.state)})${esc(extra)}${esc(duty)}${esc(busy)}${esc(gaps)}</option>`;
        }).join('');
    } catch (err) {
      workerSelect.innerHTML = '<option value="">Failed to load workers</option>';
    }
  }
  profSelect.addEventListener('change', refreshWorkerOptions);
  await refreshWorkerOptions();

  assignBtn.addEventListener('click', async () => {
    const workerId = workerSelect.value;
    const alertEl = document.getElementById('requestSaveAlert');
    if (!workerId) { showAlert(alertEl, 'Please select a worker to assign.'); return; }

    assignBtn.disabled = true;
    const spinner = document.getElementById('assignWorkerSpinner');
    if (spinner) spinner.style.display = 'inline-block';
    try {
      await api('POST', `/admin/inquiries/${r._id}/assign`, { workerId });
      toast('Worker assigned, client and worker notified by email', 'success', 5000);
      openRequestModal(r._id); // re-render modal with the new assignment
      loadOverview();
      if (state.activeTab === 'requests') loadRequests();
    } catch (err) {
      showAlert(alertEl, err.message);
      toast(err.message, 'error');
      assignBtn.disabled = false;
      if (spinner) spinner.style.display = 'none';
    }
  });
}



/* ── WHAT WAS BOOKED, for the three places the admin sees it ────────────────
   A booking can hold up to five services under one category (one for Web
   Development). `specificService` is still the FIRST of them, so everything
   written before this keeps rendering — but a row that says "Changing
   switches" on a job that is really three jobs is a row an admin quotes
   wrongly. Mirrors utils/serviceScope.js on the server. */
function bookedServices(r) {
  const list = Array.isArray(r && r.services) ? r.services : [];
  const names = list.map(x => (x && x.name ? String(x.name).trim() : '')).filter(Boolean);
  if (names.length) return names;
  const one = r && r.specificService && r.specificService.name;
  return one ? [String(one).trim()] : [];
}

/* One line for a table cell: the first service, plus a count badge when there
   are more. A dispatcher scanning twenty rows needs the SIZE of each job at a
   glance; the full list is one click away in the modal. */
function serviceCell(r) {
  const names = bookedServices(r);
  if (!names.length) return '-';
  const first = esc(names[0]);
  if (names.length === 1) return first;
  return first + ' <span class="svc-more" title="' + esc(names.join(' · ')) + '">+'
    + (names.length - 1) + '</span>';
}

// ═══════════════════════════════════════════════════════════════
// TESTIMONIALS
// ═══════════════════════════════════════════════════════════════
async function loadTestimonials() {
  document.getElementById('testimonialsListWrap').innerHTML =
    '<div class="loading-overlay"><div class="big-spinner"></div><span>Loading…</span></div>';
  try {
    const res = await api('GET', '/admin/testimonials');
    state.testimonials = res.data || [];
    renderTestimonials();
  } catch (err) {
    document.getElementById('testimonialsListWrap').innerHTML =
      `<div class="state-msg"><span class="emoji">${icon('triangle-alert', 18)}</span>${esc(err.message)}</div>`;
  }
}

function renderTestimonials() {
  const wrap = document.getElementById('testimonialsListWrap');
  if (!state.testimonials.length) {
    wrap.innerHTML = `<div class="state-msg"><span class="emoji">${icon('message-square', 18)}</span>No testimonials yet. Add your first one!</div>`;
    return;
  }
  wrap.innerHTML = state.testimonials.map(t => `
    <div class="testimonial-card">
      <div class="testimonial-meta">
        <div class="testimonial-stars">${stars(t.rating)}</div>
        <div class="testimonial-name">${esc(t.clientName)}</div>
        <div class="testimonial-title">${esc(t.clientTitle)}${t.company ? ' · ' + esc(t.company) : ''} · ${esc(t.industry || '')}</div>
        <div class="testimonial-text">${esc(t.testimonial)}</div>
      </div>
      <div class="testimonial-actions">
        <span class="badge ${t.isPublished ? 'badge-published' : 'badge-draft'}">${t.isPublished ? 'Published' : 'Draft'}</span>
        <button class="btn btn-outline btn-sm" onclick="openTestimonialModal('${t._id}')">Edit</button>
        <button class="btn btn-danger btn-sm${offClass()}"${offAttr()} onclick="deleteTestimonial('${t._id}')">Del</button>
      </div>
    </div>`).join('');
}

let editingTestimonialId = null;

document.getElementById('addTestimonialBtn').addEventListener('click', () => {
  editingTestimonialId = null;
  document.getElementById('testimonialModalTitle').textContent = 'Add Testimonial';
  document.getElementById('testimonialBtnText').textContent = 'Add Testimonial';
  ['tClientName','tClientTitle','tCompany','tText'].forEach(id => document.getElementById(id).value = '');
  document.getElementById('tRating').value = '5';
  document.getElementById('tIndustry').value = 'Commercial';
  document.getElementById('tPublished').checked = true;
  hideAlert(document.getElementById('testimonialAlert'));
  document.getElementById('testimonialModal').classList.add('open');
});

window.openTestimonialModal = (id) => {
  const t = state.testimonials.find(x => x._id === id);
  if (!t) return;
  editingTestimonialId = id;
  document.getElementById('testimonialModalTitle').textContent = 'Edit Testimonial';
  document.getElementById('testimonialBtnText').textContent = 'Save Changes';
  document.getElementById('tClientName').value  = t.clientName  || '';
  document.getElementById('tClientTitle').value = t.clientTitle || '';
  document.getElementById('tCompany').value     = t.company     || '';
  document.getElementById('tText').value        = t.testimonial || '';
  document.getElementById('tRating').value      = t.rating      || 5;
  document.getElementById('tIndustry').value    = t.industry    || 'Commercial';
  document.getElementById('tPublished').checked = !!t.isPublished;
  hideAlert(document.getElementById('testimonialAlert'));
  document.getElementById('testimonialModal').classList.add('open');
};

document.getElementById('saveTestimonialBtn').addEventListener('click', async () => {
  const alert = document.getElementById('testimonialAlert');
  const btn   = document.getElementById('saveTestimonialBtn');
  hideAlert(alert);

  const payload = {
    clientName:  document.getElementById('tClientName').value.trim(),
    clientTitle: document.getElementById('tClientTitle').value.trim(),
    company:     document.getElementById('tCompany').value.trim(),
    rating:      parseInt(document.getElementById('tRating').value),
    testimonial: document.getElementById('tText').value.trim(),
    industry:    document.getElementById('tIndustry').value,
    isPublished: document.getElementById('tPublished').checked,
  };

  if (!payload.clientName)  { showAlert(alert, 'Client name is required.'); return; }
  if (!payload.clientTitle) { showAlert(alert, 'Client title is required.'); return; }
  if (payload.testimonial.length < 20) { showAlert(alert, 'Testimonial must be at least 20 characters.'); return; }

  btn.classList.add('loading'); btn.disabled = true;
  try {
    if (editingTestimonialId) {
      await api('PATCH', `/admin/testimonials/${editingTestimonialId}`, payload);
      toast('Testimonial updated', 'success');
    } else {
      await api('POST', '/admin/testimonials', payload);
      toast('Testimonial added', 'success');
    }
    closeModal('testimonialModal');
    loadTestimonials();
  } catch (err) {
    showAlert(alert, err.message);
    toast(err.message, 'error');
  } finally {
    btn.classList.remove('loading'); btn.disabled = false;
  }
});

window.deleteTestimonial = (id) => {
  if (!requireAdmin()) return;
  openConfirm('Delete Testimonial', 'This will permanently remove the testimonial from your website.', async () => {
    await api('DELETE', `/admin/testimonials/${id}`);
    toast('Testimonial deleted', 'info');
    loadTestimonials();
  });
};

closeModalOn('testimonialModal', ['closeTestimonialModal', 'closeTestimonialModalFooter']);

// ═══════════════════════════════════════════════════════════════
// SERVICE CATALOGUE (Service Category → Service Group → Specific Service)
// ═══════════════════════════════════════════════════════════════
let catalogueSearchTimer;
document.getElementById('catalogueSearch').addEventListener('input', (e) => {
  clearTimeout(catalogueSearchTimer);
  catalogueSearchTimer = setTimeout(() => renderCatalogue(e.target.value.trim().toLowerCase()), 200);
});

async function loadCatalogue() {
  const wrap = document.getElementById('catalogueTreeWrap');
  wrap.innerHTML = '<div class="loading-overlay"><div class="big-spinner"></div><span>Loading catalogue…</span></div>';
  try {
    const res = await api('GET', '/admin/services/tree');
    state.catalogue = res.data || [];
    renderCatalogue();
    // Keep the requests-tab category filter in sync with any changes made here
    const select = document.getElementById('serviceFilter');
    if (select) {
      select.innerHTML = '<option value="">All Categories</option>' +
        state.catalogue.map(c => `<option value="${c._id}">${esc(c.name)}</option>`).join('');
    }
  } catch (err) {
    wrap.innerHTML = `<div class="state-msg"><span class="emoji">${icon('triangle-alert', 18)}</span>${esc(err.message)}</div>`;
  }
}

function matchesSearch(text, query) {
  return !query || text.toLowerCase().includes(query);
}

function renderCatalogue(query = '') {
  const wrap = document.getElementById('catalogueTreeWrap');
  if (!state.catalogue.length) {
    wrap.innerHTML = `<div class="state-msg"><span class="emoji">${icon('folder-tree', 18)}</span>No service categories yet. Click "Add Category" to get started.</div>`;
    return;
  }

  const html = state.catalogue.map(cat => {
    // Services list straight off the category now (Category → Service).
    const allServices = Array.isArray(cat.services) ? cat.services : [];
    const catMatches = matchesSearch(cat.name, query);
    const visibleServices = query
      ? allServices.filter(s => catMatches || matchesSearch(s.name, query))
      : allServices;
    if (query && !catMatches && !visibleServices.length) return '';

    const isExpanded = query ? true : state.expandedCats.has(cat._id);
    const totalServices = allServices.length;

    const servicesHtml = visibleServices.length
      ? visibleServices.map(svc => `
          <div class="svc-row ${svc.isActive ? '' : 'is-disabled'}">
            <span class="svc-name">${esc(svc.name)}</span>
            ${svcOverrideBadge(cat, svc)}
            ${!svc.isActive ? '<span class="svc-disabled-tag">Disabled</span>' : ''}
            <div class="svc-actions">
              <button class="icon-btn${offClass()}"${offAttr()} title="${svc.isActive ? 'Disable' : 'Enable'}" onclick="event.stopPropagation(); toggleServiceActive('${svc._id}', ${!svc.isActive})">${svc.isActive ? icon('power', 14) : icon('check', 14)}</button>
              <button class="icon-btn${offClass()}"${offAttr()} title="Edit" onclick="event.stopPropagation(); openServiceModal('${svc._id}')">${icon('pencil', 14)}</button>
              <button class="icon-btn danger${offClass()}"${offAttr()} title="Delete" onclick="event.stopPropagation(); deleteService('${svc._id}', ${esc(JSON.stringify(svc.name || ''))})">${icon('trash-2', 14)}</button>
            </div>
          </div>`).join('')
      : '<div class="empty-hint">No services in this category yet.</div>';

    return `
      <div class="cat-block ${isExpanded ? 'expanded' : ''} ${cat.isActive ? '' : 'is-disabled'}" data-cat-id="${cat._id}">
        <div class="cat-header" onclick="toggleCatExpand('${cat._id}')">
          <svg class="chevron" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><polyline points="9 18 15 12 9 6"/></svg>
          <span class="cat-icon">${categoryIconSvg(cat)}</span>
          <span class="cat-title">${esc(cat.name)}</span>
          <span class="cat-count">${totalServices} service${totalServices === 1 ? '' : 's'}</span>
          ${catBadges(cat)}
          ${!cat.isActive ? '<span class="svc-disabled-tag">Disabled</span>' : ''}
          <div class="cat-actions">
            <button class="icon-btn${offClass()}"${offAttr()} title="${cat.isActive ? 'Disable' : 'Enable'}" onclick="event.stopPropagation(); toggleCategoryActive('${cat._id}', ${!cat.isActive})">${cat.isActive ? icon('power', 14) : icon('check', 14)}</button>
            <button class="icon-btn${offClass()}"${offAttr()} title="Edit" onclick="event.stopPropagation(); openCategoryModal('${cat._id}')">${icon('pencil', 14)}</button>
            <button class="icon-btn danger${offClass()}"${offAttr()} title="Delete" onclick="event.stopPropagation(); deleteCategory('${cat._id}', ${esc(JSON.stringify(cat.name || ''))})">${icon('trash-2', 14)}</button>
          </div>
        </div>
        <div class="cat-body">
          <div class="svc-list">${servicesHtml}</div>
          <button class="add-inline-btn${offClass()}"${offAttr()} onclick="openServiceModal(null, '${cat._id}')">＋ Add Service</button>
        </div>
      </div>`;
  }).join('');

  wrap.innerHTML = `<div class="catalogue-tree">${html || `<div class="state-msg"><span class="emoji">${icon('search-x', 18)}</span>No matches found.</div>`}</div>`;
}

window.toggleCatExpand = (id) => {
  state.expandedCats.has(id) ? state.expandedCats.delete(id) : state.expandedCats.add(id);
  renderCatalogue(document.getElementById('catalogueSearch').value.trim().toLowerCase());
};

// ─── Toggle enable/disable shortcuts (no modal needed) ─────────────────────
window.toggleCategoryActive = async (id, nextActive) => {
  if (!requireAdmin()) return;
  try { await api('PATCH', `/admin/services/categories/${id}`, { isActive: nextActive }); toast(nextActive ? 'Category enabled' : 'Category disabled', 'info'); loadCatalogue(); }
  catch (err) { toast(err.message, 'error'); }
};
window.toggleServiceActive = async (id, nextActive) => {
  if (!requireAdmin()) return;
  try { await api('PATCH', `/admin/services/${id}`, { isActive: nextActive }); toast(nextActive ? 'Service enabled' : 'Service disabled', 'info'); loadCatalogue(); }
  catch (err) { toast(err.message, 'error'); }
};

// ─── Delete shortcuts (confirm first — cascades to children) ───────────────
window.deleteCategory = (id, name) => {
  if (!requireAdmin()) return;
  openConfirm('Delete Service Category', `This will permanently delete "${name}" and every service under it. This cannot be undone.`, async () => {
    await api('DELETE', `/admin/services/categories/${id}`);
    toast('Category deleted', 'info');
    loadCatalogue();
  });
};
window.deleteService = (id, name) => {
  if (!requireAdmin()) return;
  openConfirm('Delete Service', `This will permanently delete "${name}". This cannot be undone.`, async () => {
    await api('DELETE', `/admin/services/${id}`);
    toast('Service deleted', 'info');
    loadCatalogue();
  });
};

// ─── CATEGORY modal ──────────────────────────────────────────────────────
let editingCategoryId = null;

document.getElementById('addCategoryBtn').addEventListener('click', () => openCategoryModal(null));

// Sync the live catalogue to the built-in master list.
document.getElementById('syncCatalogueBtn').addEventListener('click', () => {
  if (!requireAdmin()) return;
  openConfirm(
    'Update Catalogue',
    'This updates the live Book a Service form to match the built-in master list: it adds new services, refreshes their order, and removes any that are no longer in the list. Existing service requests keep their own details. Continue?',
    async () => {
      const btn = document.getElementById('syncCatalogueBtn');
      if (btn) btn.disabled = true;
      try {
        const res = await api('POST', '/admin/services/sync');
        const c = (res.data && res.data.created) || {};
        toast(`Catalogue updated · ${c.categories || 0} categories, ${c.services || 0} services`, 'success', 5000);
        loadCatalogue();
      } catch (err) {
        toast(err.message || 'Could not update the catalogue.', 'error');
      } finally {
        if (btn) btn.disabled = false;
      }
    },
    { confirmText: 'Update Catalogue', danger: false }
  );
});

window.openCategoryModal = (id) => {
  if (!requireAdmin()) return;
  editingCategoryId = id;
  const titleEl = document.getElementById('categoryModalTitle');
  const btnText = document.getElementById('categoryBtnText');
  hideAlert(document.getElementById('categoryAlert'));
  if (id) {
    const cat = state.catalogue.find(c => c._id === id);
    if (!cat) return;
    titleEl.textContent = 'Edit Service Category';
    btnText.textContent = 'Save Changes';
    document.getElementById('catName').value = cat.name || '';
    document.getElementById('catDescription').value = cat.description || '';
    document.getElementById('catActive').checked = cat.isActive !== false;
    setCatSegments(cat.segments);
    document.getElementById('catDelivery').value = cat.deliveryMode === 'remote' ? 'remote' : 'onsite';
    // Professions already covering this category, so an admin can see what is
    // there before adding to it.
    if (catProfTags) {
      catProfTags.set((state.professions || [])
        .filter(p => (p.categories || []).indexOf(String(cat._id)) !== -1)
        .map(p => p.name));
    }
  } else {
    titleEl.textContent = 'Add Service Category';
    btnText.textContent = 'Add Category';
    document.getElementById('catName').value = '';
    document.getElementById('catDescription').value = '';
    document.getElementById('catActive').checked = true;
    // A new category shows everywhere by default. Anything else and an admin
    // adds a category, cannot find it on any form, and concludes it is broken.
    setCatSegments([]);
    document.getElementById('catDelivery').value = 'onsite';
    if (catProfTags) catProfTags.clear();
  }
  updateCatSegmentHint();
  document.getElementById('categoryModal').classList.add('open');
};

// ─── Audience scoping helpers ────────────────────────────────────────────
// An empty `segments` array on the server means "every audience", which is
// also what all three boxes ticked means here. Keeping those two the same
// thing matters: it is what makes a category added tomorrow visible on a
// booking form added next year, instead of quietly missing from it.
function catSegmentBoxes() {
  return Array.prototype.slice.call(document.querySelectorAll('.catSegment'));
}
function allCatSegmentsTicked() {
  return catSegmentBoxes().every(b => b.checked);
}
function readCatSegments() {
  return allCatSegmentsTicked() ? [] : catSegmentBoxes().filter(b => b.checked).map(b => b.value);
}
function setCatSegments(segments) {
  const list = Array.isArray(segments) ? segments : [];
  // [] from the server = everywhere = every box ticked.
  catSegmentBoxes().forEach(b => { b.checked = !list.length || list.indexOf(b.value) !== -1; });
}
function updateCatSegmentHint() {
  const hint = document.getElementById('catSegmentHint');
  if (!hint) return;
  const on = catSegmentBoxes().filter(b => b.checked);
  if (!on.length) hint.textContent = 'Pick at least one, or tick all three to show it everywhere.';
  else if (on.length === catSegmentBoxes().length) hint.textContent = 'Shown on every booking form, including any added later.';
  else hint.textContent = 'Shown only on: ' + on.map(b => b.parentNode.textContent.trim()).join(', ') + '.';
}
catSegmentBoxes().forEach(b => b.addEventListener('change', updateCatSegmentHint));

document.getElementById('saveCategoryBtn').addEventListener('click', async () => {
  const alertEl = document.getElementById('categoryAlert');
  const btn = document.getElementById('saveCategoryBtn');
  hideAlert(alertEl);

  const payload = {
    name: document.getElementById('catName').value.trim(),
    description: document.getElementById('catDescription').value.trim(),
    isActive: document.getElementById('catActive').checked,
    segments: readCatSegments(),
    deliveryMode: document.getElementById('catDelivery').value,
    // Created and linked server-side if they do not exist yet, so adding a
    // category and giving people something to apply as is one step.
    professions: catProfTags ? (catProfTags.flush(), catProfTags.get()) : [],
  };
  if (!payload.name) { showAlert(alertEl, 'Category name is required.'); return; }
  if (!payload.segments.length && !allCatSegmentsTicked()) {
    showAlert(alertEl, 'Pick at least one booking form, or tick all three to show it everywhere.');
    return;
  }

  btn.classList.add('loading'); btn.disabled = true;
  try {
    if (editingCategoryId) {
      await api('PATCH', `/admin/services/categories/${editingCategoryId}`, payload);
      toast('Category updated', 'success');
    } else {
      await api('POST', '/admin/services/categories', payload);
      toast('Category added', 'success');
    }
    closeModal('categoryModal');
    loadCatalogue();
    // New professions may have just been created — refresh so they appear in
    // the worker selects and the datalist without a page reload.
    loadProfessions();
  } catch (err) {
    showAlert(alertEl, err.message);
    toast(err.message, 'error');
  } finally {
    btn.classList.remove('loading'); btn.disabled = false;
  }
});

closeModalOn('categoryModal', ['closeCategoryModal', 'closeCategoryModalFooter']);

// ─── SERVICE modal (attaches directly to a category) ─────────────────────
let editingServiceId = null;

function populateCategorySelect(selectEl, selectedId) {
  selectEl.innerHTML = state.catalogue.map(c =>
    `<option value="${c._id}" ${c._id === selectedId ? 'selected' : ''}>${esc(c.name)}</option>`
  ).join('');
}

window.openServiceModal = (id, presetCategoryId) => {
  if (!requireAdmin()) return;
  editingServiceId = id;
  const titleEl = document.getElementById('serviceModalTitle');
  const btnText = document.getElementById('serviceBtnText');
  hideAlert(document.getElementById('serviceAlert'));
  const catSelect = document.getElementById('svcCategory');

  if (id) {
    let svc = null, parentCatId = null;
    for (const cat of state.catalogue) {
      const found = (cat.services || []).find(s => s._id === id);
      if (found) { svc = found; parentCatId = cat._id; break; }
    }
    if (!svc) return;
    populateCategorySelect(catSelect, parentCatId);
    titleEl.textContent = 'Edit Service';
    btnText.textContent = 'Save Changes';
    document.getElementById('svcName').value = svc.name || '';
    document.getElementById('svcDescription').value = svc.description || '';
    document.getElementById('svcActive').checked = svc.isActive !== false;
    document.getElementById('svcDelivery').value = svc.deliveryMode || 'inherit';
  } else {
    const defaultCatId = presetCategoryId || (state.catalogue[0] && state.catalogue[0]._id);
    populateCategorySelect(catSelect, defaultCatId);
    titleEl.textContent = 'Add Service';
    btnText.textContent = 'Add Service';
    document.getElementById('svcName').value = '';
    document.getElementById('svcDescription').value = '';
    document.getElementById('svcActive').checked = true;
    document.getElementById('svcDelivery').value = 'inherit';
  }
  updateSvcDeliveryHint();
  document.getElementById('serviceModal').classList.add('open');
};

// Spell out what "Same as category" actually resolves to right now, so an
// admin marking one service remote can see whether they needed to at all.
function updateSvcDeliveryHint() {
  const hint = document.getElementById('svcDeliveryHint');
  const sel = document.getElementById('svcDelivery');
  if (!hint || !sel) return;
  if (sel.value === 'remote') {
    hint.textContent = 'Remote: no travel steps. The worker accepts, the client gets a start code, work begins when it is entered.';
    return;
  }
  if (sel.value === 'onsite') {
    hint.textContent = 'On site: the full journey, On my way, I have arrived, then the arrival code.';
    return;
  }
  const cat = state.catalogue.find(c => c._id === document.getElementById('svcCategory').value);
  const mode = cat && cat.deliveryMode === 'remote' ? 'remote' : 'on site';
  hint.textContent = cat
    ? `Follows ${cat.name}, which is currently ${mode}.`
    : 'Follows the parent category.';
}
['svcDelivery', 'svcCategory'].forEach((id) => {
  const el = document.getElementById(id);
  if (el) el.addEventListener('change', updateSvcDeliveryHint);
});

document.getElementById('saveServiceBtn').addEventListener('click', async () => {
  const alertEl = document.getElementById('serviceAlert');
  const btn = document.getElementById('saveServiceBtn');
  hideAlert(alertEl);

  const payload = {
    category: document.getElementById('svcCategory').value,
    name: document.getElementById('svcName').value.trim(),
    description: document.getElementById('svcDescription').value.trim(),
    isActive: document.getElementById('svcActive').checked,
    deliveryMode: document.getElementById('svcDelivery').value,
  };
  if (!payload.category) { showAlert(alertEl, 'Please choose a parent category.'); return; }
  if (!payload.name) { showAlert(alertEl, 'Service name is required.'); return; }

  btn.classList.add('loading'); btn.disabled = true;
  try {
    if (editingServiceId) {
      await api('PATCH', `/admin/services/${editingServiceId}`, payload);
      toast('Service updated', 'success');
    } else {
      await api('POST', '/admin/services', payload);
      toast('Service added', 'success');
    }
    closeModal('serviceModal');
    loadCatalogue();
  } catch (err) {
    showAlert(alertEl, err.message);
    toast(err.message, 'error');
  } finally {
    btn.classList.remove('loading'); btn.disabled = false;
  }
});

closeModalOn('serviceModal', ['closeServiceModal', 'closeServiceModalFooter']);


// ═══════════════════════════════════════════════════════════════
// SETTINGS — CHANGE PASSWORD
// ═══════════════════════════════════════════════════════════════
togglePasswordField(document.getElementById('toggleCurrent'), document.getElementById('currentPw'));
togglePasswordField(document.getElementById('toggleNew'),     document.getElementById('newPw'));

document.getElementById('changePwForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const alert = document.getElementById('pwAlert');
  const btn   = document.getElementById('changePwBtn');
  hideAlert(alert);

  const currentPassword = document.getElementById('currentPw').value;
  const newPassword     = document.getElementById('newPw').value;
  const confirmPassword = document.getElementById('confirmPw').value;

  if (!currentPassword || !newPassword || !confirmPassword) {
    showAlert(alert, 'All fields are required.'); return;
  }
  if (newPassword.length < 8) {
    showAlert(alert, 'New password must be at least 8 characters.'); return;
  }
  if (newPassword !== confirmPassword) {
    showAlert(alert, 'New passwords do not match.'); return;
  }

  btn.classList.add('loading'); btn.disabled = true;
  try {
    const res = await api('PATCH', '/admin/auth/change-password', { currentPassword, newPassword, confirmPassword });
    if (res.token) sessionStorage.setItem('ebutech_admin_token', res.token);
    showAlert(alert, '✓ Password changed successfully! You are still logged in.', 'success');
    document.getElementById('changePwForm').reset();
  } catch (err) {
    showAlert(alert, err.message);
  } finally {
    btn.classList.remove('loading'); btn.disabled = false;
  }
});

// ═══════════════════════════════════════════════════════════════
// CONFIRM MODAL
// ═══════════════════════════════════════════════════════════════
function openConfirm(title, message, onConfirm, options = {}) {
  document.getElementById('confirmTitle').textContent   = title;
  document.getElementById('confirmMessage').textContent = message;
  // Confirm button label + style. Defaults to a red "Delete" (used by the many
  // delete confirmations); pass { confirmText, danger:false } for non-destructive
  // actions like syncing the catalogue.
  const btn = document.getElementById('okConfirmBtn');
  const txt = document.getElementById('confirmBtnText');
  if (txt) txt.textContent = options.confirmText || 'Delete';
  if (btn) {
    const danger = options.danger !== false;
    btn.classList.toggle('btn-danger', danger);
    btn.classList.toggle('btn-primary', !danger);
  }
  state.pendingDeleteFn = onConfirm;
  document.getElementById('confirmModal').classList.add('open');
}

document.getElementById('okConfirmBtn').addEventListener('click', async () => {
  if (!state.pendingDeleteFn) return;
  const btn = document.getElementById('okConfirmBtn');
  btn.classList.add('loading'); btn.disabled = true;
  try {
    await state.pendingDeleteFn();
    closeModal('confirmModal');
  } catch (err) {
    toast(err.message || 'Something went wrong', 'error');
  } finally {
    btn.classList.remove('loading'); btn.disabled = false;
    state.pendingDeleteFn = null;
  }
});
closeModalOn('confirmModal', ['closeConfirmModal', 'cancelConfirmBtn']);


// ═══════════════════════════════════════════════════════════════
// MONTHLY REPORTS
// ═══════════════════════════════════════════════════════════════
const fmtNaira = (n) => '₦' + Number(n || 0).toLocaleString('en-NG', { minimumFractionDigits: 0 });

function initReports() {
  const now = new Date();
  // Populate year dropdown (last 5 years)
  const yearSel = document.getElementById('reportYear');
  if (yearSel && !yearSel.children.length) {
    for (let y = now.getFullYear(); y >= now.getFullYear() - 4; y--) {
      const o = document.createElement('option');
      o.value = y; o.textContent = y;
      yearSel.appendChild(o);
    }
  }
  // Default to current month/year
  if (document.getElementById('reportMonth')) {
    document.getElementById('reportMonth').value = now.getMonth() + 1;
  }

  // Wire button only once
  const btn = document.getElementById('loadReportBtn');
  if (btn && !btn._wired) {
    btn._wired = true;
    btn.addEventListener('click', generateReport);
  }
  const printBtn = document.getElementById('printReportBtn');
  if (printBtn && !printBtn._wired) {
    printBtn._wired = true;
    printBtn.addEventListener('click', () => window.print());
  }
}

async function generateReport() {
  const month = document.getElementById('reportMonth').value;
  const year  = document.getElementById('reportYear').value;
  const out   = document.getElementById('reportOutput');
  const printBtn = document.getElementById('printReportBtn');

  out.innerHTML = '<div class="loading-overlay" style="position:relative;height:120px;"><div class="big-spinner"></div><span>Generating report…</span></div>';
  printBtn.disabled = true;

  try {
    const res = await api('GET', `/admin/inquiries/report?month=${month}&year=${year}`);
    const { period, summary, jobs } = res.data;

    const completedRows = jobs
      .filter(j => j.status === 'completed')
      .map((j, i) => `
        <tr>
          <td>${i + 1}</td>
          <td>${esc(j.name)}</td>
          <td>${esc(j.phone)}</td>
          <td>${serviceCell(j)}</td>
          <td>${esc(j.assignedWorker?.name || j.technician || '-')}</td>
          <td>${j.appointmentDate ? fmtDate(j.appointmentDate) : fmtDate(j.updatedAt)}</td>
          <td style="font-weight:700;color:#16a34a;">${j.jobPrice != null ? fmtNaira(j.jobPrice) : '-'}</td>
        </tr>`).join('');

    const allRows = jobs.map((j, i) => `
      <tr>
        <td>${i + 1}</td>
        <td>${esc(j.name)}</td>
        <td>${esc(j.phone)}</td>
        <td>${serviceCell(j)}</td>
        <td>${esc(j.assignedWorker?.name || j.technician || '-')}</td>
        <td>${badgeHtml(j.status)}</td>
        <td>${j.appointmentDate ? fmtDate(j.appointmentDate) : '-'}</td>
        <td style="font-weight:600;">${j.jobPrice != null ? fmtNaira(j.jobPrice) : '-'}</td>
      </tr>`).join('');

    out.innerHTML = `
      <div id="printableReport">
        <!-- Report Header -->
        <div style="display:flex;align-items:flex-start;justify-content:space-between;flex-wrap:wrap;gap:16px;margin-bottom:24px;">
          <div>
            <h2 style="font-size:22px;font-weight:800;margin:0 0 4px;">EBUTECH Global Hub Innovation</h2>
            <p style="color:var(--gray);font-size:13px;margin:0;">Monthly Service Report: <strong>${esc(period.label)}</strong></p>
            <p style="color:var(--gray);font-size:12px;margin:4px 0 0;">Generated: ${fmtTime(new Date())}</p>
          </div>
          <div style="text-align:right;">
            <div style="font-size:12px;color:var(--gray);margin-bottom:4px;">TOTAL REVENUE EARNED</div>
            <div style="font-size:32px;font-weight:800;color:var(--gold-dark);">${fmtNaira(summary.revenueEarned)}</div>
            <div style="font-size:11px;color:var(--gray);">from ${summary.completed} completed job${summary.completed !== 1 ? 's' : ''}</div>
          </div>
        </div>

        <!-- Summary Cards -->
        <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(120px,1fr));gap:12px;margin-bottom:28px;">
          <div style="background:var(--dark-lighter);border-radius:10px;padding:14px;text-align:center;border:1px solid var(--border);">
            <div style="font-size:22px;font-weight:800;">${summary.total}</div>
            <div style="font-size:11px;color:var(--gray);text-transform:uppercase;letter-spacing:.5px;margin-top:4px;">Total Jobs</div>
          </div>
          <div style="background:#fef3c7;border-radius:10px;padding:14px;text-align:center;border:1px solid #fcd34d;">
            <div style="font-size:22px;font-weight:800;color:#92400e;">${summary.pending}</div>
            <div style="font-size:11px;color:#92400e;text-transform:uppercase;letter-spacing:.5px;margin-top:4px;">Pending</div>
          </div>
          <div style="background:#dbeafe;border-radius:10px;padding:14px;text-align:center;border:1px solid #93c5fd;">
            <div style="font-size:22px;font-weight:800;color:#1e40af;">${summary.inProgress}</div>
            <div style="font-size:11px;color:#1e40af;text-transform:uppercase;letter-spacing:.5px;margin-top:4px;">In Progress</div>
          </div>
          <div style="background:#dcfce7;border-radius:10px;padding:14px;text-align:center;border:1px solid #86efac;">
            <div style="font-size:22px;font-weight:800;color:#166534;">${summary.completed}</div>
            <div style="font-size:11px;color:#166534;text-transform:uppercase;letter-spacing:.5px;margin-top:4px;">Completed</div>
          </div>
          <div style="background:var(--dark-lighter);border-radius:10px;padding:14px;text-align:center;border:1px solid var(--border);">
            <div style="font-size:22px;font-weight:800;color:var(--gray);">${summary.cancelled}</div>
            <div style="font-size:11px;color:var(--gray);text-transform:uppercase;letter-spacing:.5px;margin-top:4px;">Cancelled</div>
          </div>
          <div style="background:#f0fdf4;border-radius:10px;padding:14px;text-align:center;border:1px solid #86efac;">
            <div style="font-size:18px;font-weight:800;color:#166534;">${fmtNaira(summary.revenueEarned)}</div>
            <div style="font-size:11px;color:#166534;text-transform:uppercase;letter-spacing:.5px;margin-top:4px;">Revenue Earned</div>
          </div>
        </div>

        ${completedRows ? `
        <!-- Completed Jobs (Revenue Table) -->
        <h3 style="font-size:15px;font-weight:700;margin:0 0 12px;padding-bottom:8px;border-bottom:2px solid var(--gold);display:flex;align-items:center;gap:8px;">
          ${icon('circle-check', 18)} Completed Jobs: Proof of Work
        </h3>
        <div style="overflow-x:auto;margin-bottom:28px;">
          <table class="data-table" style="min-width:640px;">
            <thead>
              <tr>
                <th>#</th><th>Customer</th><th>Phone</th><th>Service</th>
                <th>Assigned Worker</th><th>Date</th><th>Price (₦)</th>
              </tr>
            </thead>
            <tbody>${completedRows}</tbody>
            <tfoot>
              <tr style="background:var(--dark-lighter);font-weight:700;">
                <td colspan="6" style="text-align:right;padding:10px 14px;">Total Revenue:</td>
                <td style="color:#16a34a;padding:10px 14px;">${fmtNaira(summary.revenueEarned)}</td>
              </tr>
            </tfoot>
          </table>
        </div>` : `<div class="state-msg" style="margin-bottom:24px;"><span class="emoji">${icon('inbox', 18)}</span>No completed jobs this month.</div>`}

        <!-- All Jobs Log -->
        <h3 style="font-size:15px;font-weight:700;margin:0 0 12px;padding-bottom:8px;border-bottom:1px solid var(--border);display:flex;align-items:center;gap:8px;">
          ${icon('list-checks', 18)} Full Activity Log
        </h3>
        ${allRows ? `
        <div style="overflow-x:auto;">
          <table class="data-table" style="min-width:720px;">
            <thead>
              <tr>
                <th>#</th><th>Customer</th><th>Phone</th><th>Service</th>
                <th>Assigned Worker</th><th>Status</th><th>Date</th><th>Price (₦)</th>
              </tr>
            </thead>
            <tbody>${allRows}</tbody>
          </table>
        </div>` : `<div class="state-msg"><span class="emoji">${icon('inbox', 18)}</span>No activity this month.</div>`}
      </div>`;

    printBtn.disabled = false;
  } catch (err) {
    out.innerHTML = `<div class="state-msg"><span class="emoji">${icon('triangle-alert', 18)}</span>${esc(err.message)}</div>`;
  }
}

// ═══════════════════════════════════════════════════════════════
// KEYBOARD SHORTCUTS
// ═══════════════════════════════════════════════════════════════
let gPressed = false;
document.addEventListener('keydown', (e) => {
  const tag = document.activeElement.tagName;
  const inInput = ['INPUT','TEXTAREA','SELECT'].includes(tag);

  // / to focus search (only on requests tab)
  if (e.key === '/' && !inInput) {
    e.preventDefault();
    const s = document.getElementById('searchInput');
    if (s) { switchTab('requests'); setTimeout(() => s.focus(), 100); }
    return;
  }

  // G + key navigation
  if (e.key === 'g' && !inInput) { gPressed = true; setTimeout(() => gPressed = false, 1000); return; }
  if (gPressed && !inInput) {
    const map = { o: 'overview', r: 'requests', t: 'testimonials', c: 'services', m: 'reports', s: 'settings' };
    if (map[e.key]) { switchTab(map[e.key]); gPressed = false; }
  }
});

// ═══════════════════════════════════════════════════════════════
// SETTINGS — populate session info & clear all
// ═══════════════════════════════════════════════════════════════
function populateSettings() {
  if (!state.admin) return;
  const set = (id, val) => { const el = document.getElementById(id); if (el) el.textContent = val || '-'; };
  set('settingsName',  state.admin.name);
  set('settingsRole',  ROLE_LABEL[state.admin.role] || state.admin.role);
  set('settingsEmail', state.admin.email);
  set('settingsLoginTime', new Date().toLocaleString('en-NG', { day:'numeric', month:'short', year:'numeric', hour:'2-digit', minute:'2-digit' }));
  loadTwoFactor();
}

/* ── TWO-STEP VERIFICATION (controllers/authController.js) ─────────────────
   Off: Set up -> password -> scan the QR (or type the key) -> the first code
   -> ten backup codes, shown once. On: when it was turned on, how many backup
   codes are left, new codes (needs a code) and Turn off (password and code). */
function tfaAlert(msg, ok) {
  const el = document.getElementById('tfaAlertBox');
  if (!el) return;
  el.textContent = msg || '';
  el.className = 'inline-alert' + (msg ? ' show ' + (ok ? 'success' : 'error') : '');
}
async function loadTwoFactor() {
  const body = document.getElementById('tfaBody');
  if (!body) return;
  try {
    const res = await api('GET', '/admin/auth/2fa');
    renderTwoFactor(res.data || {});
  } catch (err) {
    body.innerHTML = `<p class="tfa-muted">${esc(err.message || 'Could not load this setting.')}</p>`;
  }
}
function renderTwoFactor(st) {
  const body = document.getElementById('tfaBody');
  tfaAlert('');
  if (st.enabled) {
    const since = st.enabledAt ? new Date(st.enabledAt).toLocaleDateString('en-NG', { day: 'numeric', month: 'short', year: 'numeric' }) : '';
    body.innerHTML = `
      <div class="tfa-state is-on">${icon('shield-check', 18)} <strong>On</strong>${since ? ` <span class="tfa-muted">since ${esc(since)}</span>` : ''}</div>
      <p class="tfa-muted">${st.backupCodesLeft} backup code${st.backupCodesLeft === 1 ? '' : 's'} left.${st.backupCodesLeft <= 3 ? ' Make new ones before you run out.' : ''}</p>
      <div class="tfa-actions">
        <button type="button" class="btn btn-secondary btn-sm" id="tfaNewCodesBtn">New backup codes</button>
        <button type="button" class="btn btn-danger btn-sm" id="tfaOffBtn">Turn off</button>
      </div>
      <div id="tfaStep"></div>`;
    document.getElementById('tfaNewCodesBtn').onclick = () => tfaAsk({ code: true }, 'Make new codes', async (v) => {
      const r = await api('POST', '/admin/auth/2fa/backup-codes', { code: v.code });
      showBackupCodes(r.data.backupCodes, 'Your old backup codes no longer work. Save these new ones.');
    });
    document.getElementById('tfaOffBtn').onclick = () => tfaAsk({ password: true, code: true }, 'Turn off two-step verification', async (v) => {
      await api('POST', '/admin/auth/2fa/disable', { password: v.password, code: v.code });
      toast('Two-step verification is off.', 'warning');
      loadTwoFactor();
    });
    return;
  }
  body.innerHTML = `
    <div class="tfa-state">${icon('triangle-alert', 18)} <strong>Off</strong></div>
    <div class="tfa-actions"><button type="button" class="btn btn-primary btn-sm" id="tfaSetupBtn">Set up</button></div>
    <div id="tfaStep"></div>`;
  document.getElementById('tfaSetupBtn').onclick = () => tfaAsk({ password: true }, 'Continue', async (v) => {
    const r = await api('POST', '/admin/auth/2fa/setup', { password: v.password });
    showSetup(r.data);
  });
}
/* A small inline form asking for the password, a code, or both. */
/* While a step is open, the card's own buttons step aside (Set up above a
   QR code it already opened reads as a second, different action). */
function tfaButtons(show) {
  document.querySelectorAll('#tfaBody > .tfa-actions').forEach((el) => { el.hidden = !show; });
}
function tfaAsk(need, label, onSubmit) {
  const step = document.getElementById('tfaStep');
  tfaButtons(false);
  step.innerHTML = `
    <form class="tfa-form" novalidate>
      ${need.password ? `<div class="form-group"><label>Your password</label><input type="password" name="password" autocomplete="current-password" required /></div>` : ''}
      ${need.code ? `<div class="form-group"><label>Code from your app (or a backup code)</label><input type="text" name="code" inputmode="numeric" autocomplete="one-time-code" maxlength="12" required /></div>` : ''}
      <div class="tfa-actions">
        <button type="submit" class="btn btn-primary btn-sm">${esc(label)}</button>
        <button type="button" class="btn btn-secondary btn-sm" data-tfa-cancel>Cancel</button>
      </div>
    </form>`;
  const form = step.querySelector('form');
  form.querySelector('input').focus();
  step.querySelector('[data-tfa-cancel]').onclick = () => { step.innerHTML = ''; tfaAlert(''); tfaButtons(true); };
  form.onsubmit = async (e) => {
    e.preventDefault();
    const v = { password: form.password ? form.password.value : '', code: form.code ? form.code.value.trim() : '' };
    const btn = form.querySelector('button[type=submit]');
    btn.disabled = true;
    tfaAlert('');
    try { await onSubmit(v); } catch (err) { tfaAlert(err.message || 'That did not work.'); btn.disabled = false; }
  };
}
function showSetup(d) {
  const step = document.getElementById('tfaStep');
  const qrOk = typeof d.qr === 'string' && /^data:image\/png;base64,/.test(d.qr);
  step.innerHTML = `
    <ol class="tfa-steps">
      <li>Open Google Authenticator (or Microsoft Authenticator, Authy) and add an account.</li>
      <li>Scan this code${qrOk ? '' : ' (not available, use the key below)'}:</li>
    </ol>
    ${qrOk ? `<img class="tfa-qr" alt="QR code for your authenticator app" width="200" height="200" />` : ''}
    <p class="tfa-muted">Can't scan? Choose "Enter a setup key" and type:</p>
    <div class="tfa-key"><code>${esc(String(d.secret || '').replace(/(.{4})/g, '$1 ').trim())}</code>
      <button type="button" class="btn btn-secondary btn-sm" id="tfaCopyKey">Copy</button></div>
    <form class="tfa-form" novalidate>
      <div class="form-group"><label>Then enter the 6-digit code it shows</label>
        <input type="text" name="code" inputmode="numeric" autocomplete="one-time-code" maxlength="7" placeholder="123 456" required /></div>
      <div class="tfa-actions">
        <button type="submit" class="btn btn-primary btn-sm">Turn on</button>
        <button type="button" class="btn btn-secondary btn-sm" data-tfa-cancel>Cancel</button>
      </div>
    </form>`;
  if (qrOk) step.querySelector('.tfa-qr').src = d.qr;
  document.getElementById('tfaCopyKey').onclick = () => copyText(String(d.secret || ''), 'Setup key');
  step.querySelector('[data-tfa-cancel]').onclick = () => { step.innerHTML = ''; tfaAlert(''); tfaButtons(true); };
  const form = step.querySelector('form');
  form.code.focus();
  form.onsubmit = async (e) => {
    e.preventDefault();
    const btn = form.querySelector('button[type=submit]');
    btn.disabled = true;
    tfaAlert('');
    try {
      const r = await api('POST', '/admin/auth/2fa/enable', { code: form.code.value.trim() });
      showBackupCodes(r.data.backupCodes, 'Two-step verification is on. Your other devices have been signed out.');
    } catch (err) { tfaAlert(err.message || 'That code did not work.'); btn.disabled = false; }
  };
}
/* Shown once: the server keeps only their hashes. */
function showBackupCodes(codes, lead) {
  const body = document.getElementById('tfaBody');
  const list = (codes || []).map((c) => `<li><code>${esc(c)}</code></li>`).join('');
  body.innerHTML = `
    <div class="tfa-state is-on">${icon('shield-check', 18)} <strong>${esc(lead)}</strong></div>
    <p>Save these backup codes somewhere safe (a password manager, or printed). Each signs you in once if you lose your phone. <strong>They will not be shown again.</strong></p>
    <ol class="tfa-codes">${list}</ol>
    <div class="tfa-actions">
      <button type="button" class="btn btn-secondary btn-sm" id="tfaCopyCodes">Copy all</button>
      <button type="button" class="btn btn-primary btn-sm" id="tfaSavedCodes">I have saved them</button>
    </div>`;
  document.getElementById('tfaCopyCodes').onclick = () => copyText((codes || []).join('\n'), 'Backup codes');
  document.getElementById('tfaSavedCodes').onclick = () => loadTwoFactor();
}

// Session info is populated by switchTab('settings') — see switchTab() — so it
// fills in no matter how Settings is reached (nav click, keyboard shortcut, or
// a programmatic switch). It used to be wired only to the nav button's click,
// which left the panel blank when Settings was opened via the g→s shortcut.

// Clear all requests (danger zone)
const clearBtn = document.getElementById('clearAllRequestsBtn');
if (clearBtn) {
  clearBtn.addEventListener('click', () => {
    if (!requireAdmin()) return;
    openConfirm(
      '⚠️ Clear All Service Requests',
      'This will permanently delete every service request from the database. This cannot be undone. Only do this before going live.',
      async () => {
        // Hit delete on all requests by fetching all IDs and deleting
        const res = await api('GET', '/admin/inquiries?limit=500');
        const ids = (res.data || []).map(r => r._id);
        await Promise.all(ids.map(id => api('DELETE', `/admin/inquiries/${id}`)));
        toast(`Cleared ${ids.length} request${ids.length !== 1 ? 's' : ''}`, 'warning');
        loadOverview();
      }
    );
  });
}


// ═══════════════════════════════════════════════════════════════
// PROFESSIONS
// ═══════════════════════════════════════════════════════════════
// The endpoints existed with no screen behind them: a profession could only be
// created as a SIDE EFFECT of typing a new name into a worker's or a category's
// tag box. That works, but nothing could be renamed, retired or re-pointed at a
// different set of categories, and there was nowhere to see the list at all.
//
// The categories a profession covers are the interesting field. They are what
// let a client see the profession that matches the job they booked — a worker
// who holds Electrician and Solar Engineer is shown as a Solar Engineer on a
// solar job. See utils/professionForJob.js, and note the deliberate limit
// there: a worker is never presented under a profession they do not hold.

/**
 * Whether a worker says they can take work right now.
 *
 * Distinct from isActive, which is EBUTECH's roster flag. This one is the
 * worker's own answer, and it INFORMS assignment rather than blocking it —
 * an off-duty worker is still in the picker, just sorted down and marked, so an
 * admin who needs to ring them and ask still can.
 *
 * `!== false` on purpose: a worker created before the field existed has no
 * value, and undefined must not read as "off duty".
 */
function dutyBadge(w) {
  if (w.isAvailable !== false) return '<span class="badge badge-success">Available</span>';
  const since = w.availabilityChangedAt ? sinceLabel(w.availabilityChangedAt) : '';
  // How long, because a worker who forgot to come back on is otherwise
  // silently unassignable and nobody can tell the difference.
  return `<span class="badge badge-off">Off duty${since ? ' · ' + esc(since) : ''}</span>`;
}

function sinceLabel(iso) {
  try {
    const mins = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60000));
    if (mins < 1) return '';             // just now: no duration worth showing
    if (mins < 60) return mins + 'm';
    if (mins < 60 * 24) return Math.round(mins / 60) + 'h';
    return Math.round(mins / (60 * 24)) + 'd';
  } catch (e) { return ''; }
}

function renderProfessions() {
  const wrap = document.getElementById('professionsWrap');
  if (!wrap) return;

  const q = (document.getElementById('professionSearch')?.value || '').trim().toLowerCase();
  const catName = {};
  (state.catalogue || []).forEach(c => { catName[String(c._id)] = c.name; });

  const rows = (state.professions || []).filter(p =>
    !q || String(p.name || '').toLowerCase().includes(q)
    || (p.categories || []).some(id => String(catName[String(id)] || '').toLowerCase().includes(q))
  );

  if (!rows.length) {
    wrap.innerHTML = `<div class="empty-state" style="padding:36px 20px;text-align:center;">
      ${icon(q ? 'search-x' : 'hard-hat', 30)}
      <p style="margin-top:10px;color:var(--gray-light);font-size:14px;">
        ${q ? 'No profession matches that.' : 'No professions yet. Add the first one.'}
      </p></div>`;
    return;
  }

  wrap.innerHTML = `<table class="data-table">
    <thead><tr>
      <th>Profession</th><th>Covers</th><th>Application form</th><th>Status</th><th></th>
    </tr></thead>
    <tbody>${rows.map(p => {
      const covers = (p.categories || []).map(id => catName[String(id)]).filter(Boolean);
      return `<tr>
        <td><strong>${esc(p.name)}</strong></td>
        <td>${covers.length
          ? covers.map(n => `<span class="pf-chip">${esc(n)}</span>`).join(' ')
          : '<span style="color:var(--gray-light);font-size:12.5px;">No category. Never matched to a job</span>'}</td>
        <td>${p.showOnApplication !== false
          ? '<span class="badge badge-success">Offered</span>'
          : '<span class="badge badge-muted">Hidden</span>'}</td>
        <td>${p.isActive !== false
          ? '<span class="badge badge-success">Active</span>'
          : '<span class="badge badge-muted">Off</span>'}</td>
        <td style="text-align:right;white-space:nowrap;">
          <button class="btn btn-secondary btn-sm" data-prof-edit="${esc(p._id)}" data-admin-only>Edit</button>
          <button class="btn btn-secondary btn-sm" data-prof-del="${esc(p._id)}" data-admin-only>Delete</button>
        </td>
      </tr>`;
    }).join('')}</tbody></table>`;

  wrapTables();
  applyRoleRestrictions();
}

function openProfessionModal(id) {
  const p = (state.professions || []).find(x => String(x._id) === String(id)) || null;
  document.getElementById('professionModalTitle').textContent = p ? 'Edit Profession' : 'Add Profession';
  document.getElementById('pfId').value = p ? p._id : '';
  document.getElementById('pfName').value = p ? p.name : '';
  document.getElementById('pfShowOnApplication').checked = p ? p.showOnApplication !== false : true;
  document.getElementById('pfIsActive').checked = p ? p.isActive !== false : true;
  hideAlert(document.getElementById('professionAlert'));

  // The categories come from the catalogue, so a category added a moment ago is
  // already here — that is the whole point of both living on one screen.
  const picked = new Set((p && p.categories || []).map(String));
  const box = document.getElementById('pfCategories');
  const cats = state.catalogue || [];
  box.innerHTML = cats.length
    ? cats.map(c => `<label class="check-row">
        <input type="checkbox" value="${esc(c._id)}" ${picked.has(String(c._id)) ? 'checked' : ''} />
        <span>${esc(c.name)}</span>
      </label>`).join('')
    : '<p style="color:var(--gray-light);font-size:13px;">Add a service category first.</p>';

  document.getElementById('professionModal').classList.add('open');
  setTimeout(() => document.getElementById('pfName').focus(), 60);
}

async function saveProfession() {
  const alertEl = document.getElementById('professionAlert');
  const id = document.getElementById('pfId').value;
  const name = document.getElementById('pfName').value.trim();
  if (!name) { showAlert(alertEl, 'Give the profession a name.'); return; }

  const payload = {
    name,
    categories: [...document.querySelectorAll('#pfCategories input:checked')].map(i => i.value),
    showOnApplication: document.getElementById('pfShowOnApplication').checked,
    isActive: document.getElementById('pfIsActive').checked,
  };

  const btn = document.getElementById('saveProfessionBtn');
  btn.disabled = true;
  try {
    if (id) await api('PATCH', '/admin/professions/' + id, payload);
    else await api('POST', '/admin/professions', payload);
    closeModal('professionModal');
    toast(id ? 'Profession updated.' : `“${name}” added. It is on the application form now.`, 'success');
    await loadProfessions();
  } catch (e) {
    showAlert(alertEl, e.message);
  } finally {
    btn.disabled = false;
  }
}

async function deleteProfession(id) {
  const p = (state.professions || []).find(x => String(x._id) === String(id));
  if (!p) return;
  openConfirm(
    'Delete this profession?',
    `“${p.name}” will stop being offered on the application form and in the pickers. `
    + 'Workers who already hold it keep it. This does not change anyone\'s record. '
    + 'If you only want to stop offering it, Edit and turn it off instead.',
    async () => {
      try {
        await api('DELETE', '/admin/professions/' + id);
        toast('Profession deleted.', 'success');
        await loadProfessions();
      } catch (e) { toast(e.message, 'error'); }
    }
  );
}

document.getElementById('addProfessionBtn')?.addEventListener('click', () => openProfessionModal(null));
document.getElementById('saveProfessionBtn')?.addEventListener('click', saveProfession);
document.getElementById('professionSearch')?.addEventListener('input', renderProfessions);
document.getElementById('professionsWrap')?.addEventListener('click', (e) => {
  const ed = e.target.closest('[data-prof-edit]');
  if (ed) { openProfessionModal(ed.dataset.profEdit); return; }
  const del = e.target.closest('[data-prof-del]');
  if (del) { deleteProfession(del.dataset.profDel); }
});
closeModalOn('professionModal', []);
document.querySelectorAll('[data-close="professionModal"]').forEach(b =>
  b.addEventListener('click', () => closeModal('professionModal')));

// ═══════════════════════════════════════════════════════════════
// MODAL UTILS
// ═══════════════════════════════════════════════════════════════
// Tolerates an id with no modal on the page (groupModal has none), which made
// every Escape press throw before it reached the modals listed after it.
function closeModal(id) { document.getElementById(id)?.classList.remove('open'); }

function closeModalOn(modalId, btnIds) {
  btnIds.forEach(id => {
    const el = document.getElementById(id);
    if (el) el.addEventListener('click', () => closeModal(modalId));
  });
  document.getElementById(modalId).addEventListener('click', (e) => {
    if (e.target === document.getElementById(modalId)) closeModal(modalId);
  });
}

// Close modals on Escape
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    const wasOpen = document.getElementById('requestModal').classList.contains('open');
    ['requestModal','workerModal','testimonialModal','categoryModal','groupModal','serviceModal','confirmModal','applicationModal','professionModal'].forEach(id => closeModal(id));
    if (wasOpen) loadOverview();
  }
});

// ═══════════════════════════════════════════════════════════════
// PROFESSIONAL APPLICATIONS
// ═══════════════════════════════════════════════════════════════
state.applications = { page: 1, pages: 1, total: 0, data: [], filters: { status: '', profession: '', search: '' } };

// The applications filter reads the same profession list as everything else —
// it used to carry its own copy, in the singular vocabulary, while the workers
// filter three hundred lines up carried a different one in the plural.

function appBadge(status) {
  const map = {
    pending:   ['badge-pending',  'Pending'],
    screening: ['badge-progress', 'Screening'],
    interview: ['badge-progress', 'Interview'],
    approved:  ['badge-completed','Approved'],
    rejected:  ['badge-cancelled','Rejected'],
    hired:     ['badge-published','Hired'],
  };
  const [cls, label] = map[status] || ['badge-draft', status];
  return `<span class="badge ${cls}">${label}</span>`;
}

(function initApplicationFilters() {
  const profSel = document.getElementById('appProfessionFilter');
  if (profSel) profSel.innerHTML = '<option value="">All Professions</option>';

  let t;
  const search = document.getElementById('appSearchInput');
  if (search) search.addEventListener('input', (e) => {
    clearTimeout(t);
    t = setTimeout(() => { state.applications.filters.search = e.target.value.trim(); state.applications.page = 1; loadApplications(); }, 350);
  });
  if (profSel) profSel.addEventListener('change', (e) => { state.applications.filters.profession = e.target.value; state.applications.page = 1; loadApplications(); });
  const statusSel = document.getElementById('appStatusFilter');
  if (statusSel) statusSel.addEventListener('change', (e) => { state.applications.filters.status = e.target.value; state.applications.page = 1; loadApplications(); });

  const close = document.getElementById('closeApplicationModal');
  if (close) close.addEventListener('click', () => document.getElementById('applicationModal').classList.remove('open'));
})();

async function loadApplicationBadge() {
  try {
    const res = await api('GET', '/admin/applications/stats');
    const pending = (res.data.byStatus || []).find(s => s._id === 'pending');
    const badge = document.getElementById('appNavBadge');
    if (badge) {
      if (pending && pending.count > 0) { badge.textContent = pending.count; badge.style.display = 'inline'; }
      else badge.style.display = 'none';
    }
  } catch { /* non-critical */ }
}

async function loadApplications() {
  const wrap = document.getElementById('applicationsTableWrap');
  wrap.innerHTML = '<div class="loading-overlay"><div class="big-spinner"></div><span>Loading applications…</span></div>';
  document.getElementById('applicationsPagination').style.display = 'none';
  try {
    const { status, profession, search } = state.applications.filters;
    let qs = `?page=${state.applications.page}&limit=15&sort=-createdAt`;
    if (status)     qs += `&status=${encodeURIComponent(status)}`;
    if (profession) qs += `&profession=${encodeURIComponent(profession)}`;
    if (search)     qs += `&search=${encodeURIComponent(search)}`;
    const res = await api('GET', '/admin/applications' + qs);
    state.applications.data  = res.data || [];
    state.applications.pages = res.pagination?.pages || 1;
    state.applications.total = res.pagination?.total || 0;
    renderApplicationsTable();
    renderAppPagination();
  } catch (err) {
    wrap.innerHTML = `<div class="state-msg"><span class="emoji">${icon('triangle-alert', 18)}</span>${esc(err.message)}</div>`;
  }
}

function renderApplicationsTable() {
  const wrap = document.getElementById('applicationsTableWrap');
  if (!state.applications.data.length) {
    wrap.innerHTML = `<div class="state-msg"><span class="emoji">${icon('inbox', 18)}</span>No applications match your filters.</div>`;
    return;
  }
  const rows = state.applications.data.map(a => {
    const prof = a.profession === 'Other' && a.otherProfession ? a.otherProfession : a.profession;
    const name = [a.firstName, a.lastName].filter(Boolean).join(' ');
    // A repeat submission from the same email is one person following up, not
    // a second candidate — say so, or the list reads as more applicants than
    // there are.
    const repeat = a.priorApplications
      ? `<span class="app-repeat" title="Applied ${a.priorApplications} time(s) before">+${a.priorApplications}</span>` : '';
    return `
    <tr onclick="window.openApplicationModal('${a._id}')">
      <td><div class="td-name">${esc(name)}${repeat}</div><div class="td-sub">${esc(a.email)}</div></td>
      <td><span class="app-ref">${esc(a.applicationRef || '-')}</span></td>
      <td>${esc(prof || '-')}</td>
      <td>${a.yearsOfExperience != null ? esc(a.yearsOfExperience) + ' yr' : '-'}</td>
      <td>${appBadge(a.status)}</td>
      <td>${fmtDate(a.createdAt)}</td>
    </tr>`;
  }).join('');
  wrap.innerHTML = `
    <table class="data-table">
      <thead><tr><th>Applicant</th><th>Reference</th><th>Profession</th><th>Exp.</th><th>Status</th><th>Applied</th></tr></thead>
      <tbody>${rows}</tbody>
    </table>`;
}

function renderAppPagination() {
  const pg = document.getElementById('applicationsPagination');
  const { page, pages, total } = state.applications;
  if (pages <= 1) { pg.style.display = 'none'; return; }
  pg.style.display = 'flex';
  document.getElementById('appPaginationInfo').textContent = `${total} applications • Page ${page} of ${pages}`;
  let html = `<button class="page-btn" onclick="appChangePage(${page - 1})" ${page <= 1 ? 'disabled' : ''}>‹ Prev</button>`;
  for (let i = 1; i <= pages; i++) html += `<button class="page-btn ${i === page ? 'active' : ''}" onclick="appChangePage(${i})">${i}</button>`;
  html += `<button class="page-btn" onclick="appChangePage(${page + 1})" ${page >= pages ? 'disabled' : ''}>Next ›</button>`;
  document.getElementById('appPaginationBtns').innerHTML = html;
}
window.appChangePage = (p) => { state.applications.page = p; loadApplications(); };

const APP_STATUSES = ['pending', 'screening', 'interview', 'approved', 'rejected', 'hired'];
let currentAppId = null;

window.openApplicationModal = async (id) => {
  currentAppId = id;
  const modal = document.getElementById('applicationModal');
  const body  = document.getElementById('applicationModalBody');
  document.getElementById('appModalId').textContent = '#' + id.slice(-6).toUpperCase();
  body.innerHTML = '<div class="loading-overlay"><div class="big-spinner"></div><span>Loading…</span></div>';
  modal.classList.add('open');
  try {
    const res = await api('GET', '/admin/applications/' + id);
    renderApplicationDetail(res.data);
  } catch (err) {
    body.innerHTML = `<div class="state-msg"><span class="emoji">${icon('triangle-alert', 18)}</span>${esc(err.message)}</div>`;
  }
};

function di(label, value) {
  return `<div class="detail-item"><div class="detail-label">${esc(label)}</div><div class="detail-value">${value == null || value === '' ? '-' : esc(String(value))}</div></div>`;
}
function appDocLink(id, doc) {
  const base = `/api/admin/applications/${id}/documents/${doc._id}`;
  return `<div class="app-doc-row">
    <span class="app-doc-name">${esc(doc.originalName || doc.category)}</span>
    <span class="app-doc-actions">
      <a class="btn btn-outline btn-sm" href="${base}" target="_blank" rel="noopener">View</a>
      <a class="btn btn-outline btn-sm" href="${base}?download=1">Download</a>
    </span>
  </div>`;
}

function renderApplicationDetail(a) {
  const body = document.getElementById('applicationModalBody');
  const name = [a.firstName, a.middleName, a.lastName].filter(Boolean).join(' ');
  const prof = a.profession === 'Other' && a.otherProfession ? a.otherProfession : a.profession;
  document.getElementById('appModalTitle').textContent = name || 'Application';
  const docs = a.documents || [];
  const byCat = (c) => docs.filter(d => d.category === c);
  const selfie = byCat('selfie')[0];
  const otherDocs = docs.filter(d => d.category !== 'selfie');
  const sv = a.selfieVerification || {};

  const sect = (title, inner) => `<div class="app-sect"><div class="app-sect-title">${title}</div>${inner}</div>`;
  const grid = (items) => `<div class="detail-grid">${items.join('')}</div>`;

  const screening = [
    ['Why EBUTECH', a.whyJoin], ['Previous experience', a.previousExperience],
    ['Difficult project', a.difficultProject], ['What makes them different', a.whatMakesDifferent],
  ].filter(x => x[1]).map(x => `<div class="detail-item full"><div class="detail-label">${x[0]}</div><div class="detail-message">${esc(x[1])}</div></div>`).join('');

  body.innerHTML = `
    <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:16px;">
      ${appBadge(a.status)}
      ${a.applicationRef ? `<span class="app-ref">${esc(a.applicationRef)}</span>` : ''}
      <span class="detail-value" style="font-weight:600;">${esc(prof || '')}</span>
      <span class="detail-label" style="margin-left:auto;">Applied ${fmtTime(a.createdAt)}</span>
    </div>

    ${a.priorApplications ? `<p class="app-flag">This email has ${a.priorApplications} earlier application${a.priorApplications === 1 ? '' : 's'} on file, likely the same person following up.</p>` : ''}

    ${sect('Personal', grid([
      di('Full name', name), di('Date of birth', a.dateOfBirth ? fmtDate(a.dateOfBirth) : '-'),
      di('Gender', a.gender), di('Nationality', a.nationality),
      di('State of origin', a.stateOfOrigin), di('State of residence', a.stateOfResidence), di('LGA', a.lga),
      di('Phone', a.phone), di('Alt. phone', a.altPhone),
      di('Email', a.email), di('Expected income', a.expectedMonthlyIncome),
      `<div class="detail-item full">${'' }<div class="detail-label">Residential address</div><div class="detail-value">${esc(a.residentialAddress || '-')}</div></div>`,
    ]))}

    ${sect('Professional', grid([
      di('Major profession', prof),
      di('Also does', (a.subProfessions || []).join(', ')),
      di('Experience', a.yearsOfExperience != null ? a.yearsOfExperience + ' years' : '-'),
      di('Employment status', a.employmentStatus), di('Availability', a.availability),
      di('Works weekends', a.canWorkWeekends), di('Owns tools', a.ownsTools),
      di('Worked with customers', a.workedWithCustomers), di('Willing to travel', a.willingToTravel),
      di('Travels by', a.transport), di('Has a smartphone', a.hasSmartphone),
      a.serviceAreas ? `<div class="detail-item full"><div class="detail-label">Areas they can work</div><div class="detail-value">${esc(a.serviceAreas)}</div></div>` : '',
      /* THE LINK IS THE APPLICATION, for a developer or a designer, so it goes
         on the record rather than being kept in the database unread. TEXT, not
         an anchor: this string came off a public form, and a reviewer clicking
         an applicant-supplied link out of an authenticated admin session is a
         way to be walked somewhere. Selecting and pasting it is the deliberate
         act that should be required. */
      a.portfolioUrl ? `<div class="detail-item full"><div class="detail-label">Portfolio</div><div class="detail-value">${esc(a.portfolioUrl)}</div></div>` : '',
    ]) + (a.toolsDescription ? `<div class="detail-item full"><div class="detail-label">Tools</div><div class="detail-value">${esc(a.toolsDescription)}</div></div>` : ''))}

    ${screening ? sect('Screening', grid([screening])) : ''}

    ${sect('Identity verification', grid([
      di('ID type', a.identity && a.identity.idType),
      di('ID number', a.identity && a.identity.idNumber),
      di('Photo check', (sv.status || 'not_started').replace(/_/g, ' ')), di('Provider', sv.provider),
    ])
      + ((a.identity && a.identity.idNumberMasked)
        ? `<p class="app-note">The ID number is stored encrypted and is masked here by design.${
            a.identity.canReveal
              ? ` <a href="/api/admin/applications/${a._id}/record?reveal=1" target="_blank" rel="noopener">Reveal it on the record</a>, every reveal is logged against this application.`
              : ' A main administrator can reveal it on the record.'}</p>`
        : '')
      + (selfie ? `<div style="margin-top:12px;"><div class="detail-label" style="margin-bottom:6px;">Photograph</div><img class="app-selfie" src="/api/admin/applications/${a._id}/documents/${selfie._id}" alt="Photograph of the applicant"/></div>` : ''))}

    ${sect('Background', grid([
      di('Convicted (fraud/theft)', a.background && a.background.convictedFraudTheft),
      di('Worked for eng. company', a.background && a.background.workedForEngineeringCompany),
      di('Can contact prev. employer', a.background && a.background.canContactPreviousEmployer),
    ]))}

    ${(a.references && a.references.length) ? sect('References', grid(a.references.flatMap((r, i) => [
      di(`Ref ${i + 1} name`, r.name), di(`Ref ${i + 1} phone`, r.phone),
      di(`Ref ${i + 1} relationship`, r.relationship), di(`Ref ${i + 1} occupation`, r.occupation),
    ]))) : ''}

    ${(a.guarantor && (a.guarantor.fullName || a.guarantor.phone)) ? sect('Guarantor', grid([
      di('Name', a.guarantor.fullName), di('Relationship', a.guarantor.relationship),
      di('Phone', a.guarantor.phone), di('Occupation', a.guarantor.occupation),
      `<div class="detail-item full"><div class="detail-label">Address</div><div class="detail-value">${esc(a.guarantor.residentialAddress || '-')}</div></div>`,
    ])) : ''}

    ${(a.emergencyContact && a.emergencyContact.name) ? sect('Emergency contact', grid([
      di('Name', a.emergencyContact.name), di('Relationship', a.emergencyContact.relationship),
      di('Phone', a.emergencyContact.phone), di('Address', a.emergencyContact.address),
    ])) : ''}

    ${sect('Documents', otherDocs.length ? otherDocs.map(d => appDocLink(a._id, d)).join('') : '<p class="detail-label">No documents uploaded.</p>')}

    ${(a.adminNotes && a.adminNotes.length) ? sect('Internal notes', a.adminNotes.map(n =>
      `<div class="app-note"><div>${esc(n.note)}</div><div class="detail-label">${esc(n.by || '')} · ${fmtTime(n.at)}</div></div>`).join('')) : ''}

    <div class="modal-divider"></div>

    <div class="app-actions">
      <div class="form-group" style="min-width:200px;">
        <label>Update status</label>
        <select id="appStatusSelect">${APP_STATUSES.map(s => `<option value="${s}" ${s === a.status ? 'selected' : ''}>${s.charAt(0).toUpperCase() + s.slice(1)}</option>`).join('')}</select>
      </div>
      <button class="btn btn-primary" onclick="appSaveStatus()">Update &amp; Notify</button>
      <!-- Print and Download both open the RECORD, not this panel.
           window.print() here printed the dashboard: sidebar, nav, every other
           tab and this modal's own buttons. The record is a proper A4 document
           with the applicant's photo, the reference, and the identity number
           masked. -->
      <a class="btn btn-outline" href="/api/admin/applications/${a._id}/record" target="_blank" rel="noopener">Open record</a>
      <a class="btn btn-outline" href="/api/admin/applications/${a._id}/record?download=1">Download</a>
      <button class="btn btn-danger${offClass()}"${offAttr()} onclick="appDelete('${a._id}')">Delete</button>
    </div>

    <div class="form-group"><label>Add internal note</label><textarea id="appNoteInput" rows="2" placeholder="Visible to admins only"></textarea></div>
    <button class="btn btn-outline btn-sm" onclick="appAddNote()">Add Note</button>

    <div class="form-group" style="margin-top:16px;"><label>Request more documents / info (emails the applicant)</label><textarea id="appInfoInput" rows="2" placeholder="Describe what the applicant should provide"></textarea></div>
    <button class="btn btn-outline btn-sm" onclick="appRequestInfo()">Send Request</button>
  `;
}

window.appSaveStatus = async () => {
  const status = document.getElementById('appStatusSelect').value;
  try {
    await api('PATCH', `/admin/applications/${currentAppId}/status`, { status });
    toast('Status updated, applicant notified by email.', 'success');
    document.getElementById('applicationModal').classList.remove('open');
    loadApplications(); loadApplicationBadge();
  } catch (err) { toast(err.message, 'error'); }
};
window.appAddNote = async () => {
  const note = document.getElementById('appNoteInput').value.trim();
  if (!note) return;
  try {
    await api('POST', `/admin/applications/${currentAppId}/notes`, { note });
    toast('Note added.', 'success');
    window.openApplicationModal(currentAppId);
  } catch (err) { toast(err.message, 'error'); }
};
window.appRequestInfo = async () => {
  const message = document.getElementById('appInfoInput').value.trim();
  if (!message) return;
  try {
    await api('POST', `/admin/applications/${currentAppId}/request-info`, { message });
    toast('Request sent to applicant.', 'success');
    document.getElementById('appInfoInput').value = '';
  } catch (err) { toast(err.message, 'error'); }
};
window.appDelete = (id) => {
  if (!requireAdmin()) return;
  openConfirm('Delete application', 'Delete this application permanently? This cannot be undone.', async () => {
    try {
      await api('DELETE', `/admin/applications/${id}`);
      toast('Application deleted.', 'success');
      document.getElementById('applicationModal').classList.remove('open');
      loadApplications(); loadApplicationBadge();
    } catch (err) { toast(err.message, 'error'); }
  });
};

// ═══════════════════════════════════════════════════════════════
// SETTINGS — send test email
// ═══════════════════════════════════════════════════════════════
(function () {
  const btn = document.getElementById('sendTestEmailBtn');
  if (!btn) return;
  const alertEl = document.getElementById('testEmailAlert');
  const txt = document.getElementById('sendTestEmailText');
  btn.addEventListener('click', async () => {
    if (!requireAdmin()) return;
    const to = document.getElementById('testEmailTo').value.trim();
    hideAlert(alertEl);
    btn.disabled = true;
    const orig = txt.textContent;
    txt.textContent = 'Sending…';
    try {
      const res = await api('POST', '/admin/test-email', to ? { to } : {});
      showAlert(alertEl, res.message || 'Test email sent.', 'success');
      toast('Test email sent.', 'success');
    } catch (err) {
      showAlert(alertEl, err.message, 'error');
      toast('Test email failed. See details.', 'error');
    } finally {
      btn.disabled = false;
      txt.textContent = orig;
    }
  });
})();


// ═══════════════════════════════════════════════════════════════
// EBUPAY — THE WALLET DESK
// ═══════════════════════════════════════════════════════════════
//
// WHY THIS SCREEN EXISTS. EBUPAY held real client money and had no admin
// surface at all: "I paid ₦40,000 and it never arrived" could not be looked
// into, a failed top-up could not be traced to its Paystack reference, and a
// refund could not be issued by any means short of a database shell.
//
// TWO THINGS ARE DELIBERATE HERE.
//
// 1. A REFUND IS ISSUED FROM THE LEDGER ROW IT IS AGAINST, never from a
//    free-text reference box. A reference is globally unique, so a pasted one
//    belonging to a different client would land the credit on whichever wallet
//    the person happened to have open. Pressing Refund on the row removes that
//    possibility entirely.
//
// 2. THE CACHE IS SHOWN AGAINST THE LEDGER, on the screen. `balanceKobo` is a
//    cache of the append-only ledger and check-wallet.js fails on any drift —
//    but a nightly script is not where somebody handling a live complaint
//    finds out that the two disagree.
// ───────────────────────────────────────────────────────────────
const KIND_LABEL_ADMIN = {
  topup: 'Top-up', payment: 'Job payment', refund: 'Refund',
  reversal: 'Returned', adjustment: 'Adjustment',
};

const money = (n) => '₦' + Number(n || 0).toLocaleString('en-NG', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
/* fmtTime, not a second copy of it. A date formatter that exists twice is two
   places for the panel to disagree with itself about what a timestamp says. */
const when = (iso) => fmtTime(iso);

async function loadWallets() {
  const wrap = document.getElementById('walletsTableWrap');
  if (!wrap) return;
  wrap.innerHTML = '<div class="loading-overlay"><div class="big-spinner"></div><span>Loading wallets…</span></div>';
  try {
    const term = (document.getElementById('walletSearchInput') || {}).value || '';
    const res = await api('GET', '/admin/wallets?q=' + encodeURIComponent(term.trim()));
    const rows = res.data || [];
    if (!rows.length) {
      wrap.innerHTML = '<p class="empty-state">' + (term.trim()
        ? 'Nobody matches that.'
        : 'No wallet is holding money at the moment.') + '</p>';
      return;
    }
    wrap.innerHTML = `
    <table class="data-table">
      <thead><tr><th>Client</th><th>Email</th><th>Balance</th><th>Funded</th><th>Spent</th><th></th></tr></thead>
      <tbody>${rows.map((r) => `
        <tr>
          <td><strong>${esc(r.name)}</strong></td>
          <td>${esc(r.email || '-')}</td>
          <td><strong>${esc(money(r.balance))}</strong></td>
          <td>${esc(money(r.lifetimeFunded))}</td>
          <td>${esc(money(r.lifetimeSpent))}</td>
          <td><button class="btn-ghost" onclick="openWallet('${esc(r.clientId)}')">Open</button></td>
        </tr>`).join('')}
      </tbody>
    </table>`;
    wrapTables();
  } catch (err) {
    wrap.innerHTML = `<p class="empty-state">${esc(err.message)}</p>`;
  }
}

// ═══════════════════════════════════════════════════════════════
// PAYMENTS REVIEW  (controllers/adminPaymentsController.js)
// ═══════════════════════════════════════════════════════════════
/* Money that could not be applied automatically is HELD, never guessed:
   a different amount, a second payment for a paid bill, a cancelled booking,
   another currency, nothing to match. This is where a person decides.
   Reading is for every admin; deciding (credit EBUPAY, refund) is the main
   admin's, and the server enforces it too. Every decision needs a reason,
   is recorded with who made it, and can only be made once.
   The full manual is docs/PAYMENTS-RUNBOOK.md, section 6. */
const PAY_CODES = {
  OVERPAID: 'Paid more than the bill',
  UNDERPAID: 'Paid less than the bill (not applied)',
  PAID_ELSEWHERE: 'The bill was already paid another way',
  TARGET_NOT_PAYABLE: 'The booking or order could not take payment',
  TARGET_GONE: 'The bill no longer exists',
  UNMATCHED: 'Nothing to match it to',
  WRONG_CURRENCY: 'Not in naira',
  SUCCESS_AFTER_REJECTED: 'Success reported after a failure: check with Paystack first',
  NAME_MISMATCH: 'Bank transfer from a different name than the payer',
  AMOUNT_MISMATCH: 'Bank transfer of a different amount than the bill',
  OTHER: 'Bank transfer held by staff',
};

async function loadPayments() {
  const health = document.getElementById('paymentsHealth');
  const wrap = document.getElementById('paymentsTableWrap');
  if (!wrap) return;
  wrap.innerHTML = '<div class="loading-overlay"><div class="big-spinner"></div><span>Loading payments…</span></div>';
  const which = (document.getElementById('paymentsFilter') || {}).value || 'attention';
  try {
    const [h, list] = await Promise.all([
      api('GET', '/admin/payments/health'),
      api('GET', '/admin/payments/attempts?status=' + encodeURIComponent(which)),
    ]);
    const d = h.data || {};
    if (health) {
      const bad = d.transactions === 'unavailable' || d.webhookEventsDead > 0;
      health.innerHTML = `
        <p style="font-size:13px;line-height:1.7;color:var(--gray);margin:0;">
          Held for review: <strong>${esc(String(d.needsReview || 0))}</strong> ·
          Refunds pending: <strong>${esc(String(d.refundsPending || 0))}</strong> ·
          Pay with Transfer: <strong>${esc(d.transferChannel || 'off')}</strong> ·
          EBUPAY open to: <strong>${esc(d.ebupayAccess || 'nobody')}</strong> ·
          Surplus policy: <strong>${esc(d.surplusPolicy || 'review')}</strong>
        </p>
        <p style="font-size:12.5px;line-height:1.7;margin:4px 0 0;color:${bad ? '#EF4444' : 'var(--gray-light)'};">
          Transactions: ${esc(d.transactions || 'unknown')} ·
          Webhook events failing: ${esc(String(d.webhookEventsFailed || 0))} ·
          given up: ${esc(String(d.webhookEventsDead || 0))} ·
          Stuck starting: ${esc(String(d.stuckStarting || 0))}
          ${d.lastSweep ? ' · Last check ' + esc(fmtTime(d.lastSweep.at)) : ''}
        </p>`;
    }
    const rows = list.data && list.data.attempts ? list.data.attempts : [];
    if (!rows.length) {
      wrap.innerHTML = '<p class="empty-state">' + (which === 'attention'
        ? 'Nothing is waiting on a person.' : 'No payments in this state.') + '</p>';
      return;
    }
    wrap.innerHTML = `
    <table class="data-table">
      <thead><tr><th>Reference</th><th>For</th><th>State</th><th>Asked</th><th>Received</th><th>Held</th><th>Why</th><th></th></tr></thead>
      <tbody>${rows.map((a) => `
        <tr>
          <td><strong>${esc(a.reference)}</strong><br><span style="font-size:11.5px;color:var(--gray-light);">${esc(fmtTime(a.createdAt))}</span></td>
          <td>${esc(a.purpose === 'wallet' ? 'EBUPAY top-up' : a.purpose === 'order' ? 'Order ' + a.target : a.purpose === 'job' ? 'Booking ' + a.target
    : a.purpose === 'request' ? 'Payment request ' + a.target : a.purpose === 'charge' ? 'Extra charge ' + a.target : 'Unknown')}${a.source === 'manual' ? ' (bank transfer)' : ''}</td>
          <td>${esc(a.status.replace(/_/g, ' '))}</td>
          <td>${esc(naira0(a.expectedNaira))}</td>
          <td>${esc(naira0(a.receivedNaira))}${a.receivedCurrency && a.receivedCurrency !== 'NGN' ? ' ' + esc(a.receivedCurrency) : ''}</td>
          <td><strong>${esc(naira0(a.heldNaira))}</strong></td>
          <td style="max-width:240px;">${esc((a.review && PAY_CODES[a.review.code]) || (a.review && a.review.code) || '')}</td>
          <td><button class="btn-ghost" onclick="openPayment('${esc(a.reference)}')">Open</button></td>
        </tr>`).join('')}
      </tbody>
    </table>`;
    wrapTables();
  } catch (err) {
    wrap.innerHTML = `<p class="empty-state">${esc(err.message)}</p>`;
  }
}

window.loadPayments = loadPayments;

window.openPayment = async (ref) => {
  const card = document.getElementById('paymentDetailCard');
  const body = document.getElementById('paymentDetailBody');
  const name = document.getElementById('paymentDetailName');
  if (!card || !body) return;
  card.style.display = '';
  body.innerHTML = '<div class="loading-overlay"><div class="big-spinner"></div><span>Loading…</span></div>';
  card.scrollIntoView({ behavior: 'smooth', block: 'start' });
  try {
    const res = await api('GET', '/admin/payments/attempts/' + encodeURIComponent(ref));
    const a = res.data.attempt;
    name.textContent = a.reference;
    const row = (k, v) => `<tr><td style="color:var(--gray-light);width:180px;">${esc(k)}</td><td>${v}</td></tr>`;
    const canDecide = a.status === 'review_required' && a.heldNaira > 0;
    const m = a.manual;
    body.innerHTML = `
      <p style="font-size:12.5px;color:var(--gray-light);margin:0;padding:14px 16px 12px;">
        ${m ? 'A bank transfer straight to the company account. Find it on the bank statement by its bank reference before deciding; it is returned from the bank, not through Paystack.'
    : 'Check this payment in the Paystack dashboard by its Paystack reference before deciding.'}
      </p>
      <table class="data-table"><tbody>
        ${row('State', esc(a.status.replace(/_/g, ' ')))}
        ${row('For', esc(a.purpose === 'wallet' ? 'EBUPAY top-up' : (a.purpose + ' ' + (a.target || ''))))}
        ${row('Why', esc((a.review && (PAY_CODES[a.review.code] || a.review.code)) || ''))}
        ${row('Detail', esc((a.review && a.review.reason) || ''))}
        ${row('Asked', esc(naira0(a.expectedNaira)))}
        ${row('Received', esc(naira0(a.receivedNaira)) + (a.receivedCurrency ? ' ' + esc(a.receivedCurrency) : ''))}
        ${row('Applied to the bill', esc(naira0(a.appliedNaira)))}
        ${row('Put in EBUPAY', esc(naira0(a.walletNaira)))}
        ${row('Held', '<strong>' + esc(naira0(a.heldNaira)) + '</strong>')}
        ${row('Refunded', esc(naira0(a.refundedNaira)))}
        ${m ? `
        ${row('Had to come from', esc(m.payerName || 'no name on record'))}
        ${row('Came from', esc(m.senderName || ''))}
        ${row('Bank reference', esc(m.bankReference || ''))}
        ${row('Description', esc(m.narration || ''))}
        ${row('Recorded by', esc((m.confirmedBy || '') + (m.confirmedAt ? ', ' + fmtTime(m.confirmedAt) : '')))}` : `
        ${row('Paystack reference', esc(a.providerReference || a.reference))}
        ${row('Paystack transaction', esc(a.providerTransactionId || 'none'))}`}
        ${a.refund && a.refund.status ? row('Refund', esc(a.refund.status + (a.refund.requestedBy ? ', asked by ' + a.refund.requestedBy : '') + (a.refund.externalReference ? ', ref ' + a.refund.externalReference : ''))) : ''}
        ${a.review && a.review.resolvedBy ? row('Decided by', esc(a.review.resolvedBy + ' (' + (a.review.resolution || '') + ')')) : ''}
      </tbody></table>
      ${canDecide ? `
      <div style="display:flex;flex-wrap:wrap;gap:8px;padding:16px 16px 0;">
        <button class="btn btn-sm btn-primary${offClass()}"${offAttr()} onclick="payDecide('${esc(a.reference)}','credit-wallet')">Credit to EBUPAY</button>
        ${m ? '' : `<button class="btn btn-sm btn-secondary${offClass()}"${offAttr()} onclick="payDecide('${esc(a.reference)}','refund')">Refund through Paystack</button>`}
        <button class="btn btn-sm btn-secondary${offClass()}"${offAttr()} onclick="payDecide('${esc(a.reference)}','manual-refund')">${m ? 'Record the refund from the bank' : 'Record a refund made elsewhere'}</button>
      </div>` : ''}
      <h3 style="font-size:13px;margin:0;padding:20px 16px 8px;">History</h3>
      <table class="data-table"><tbody>
        ${(a.history || []).slice().reverse().map((h) => `<tr><td style="width:160px;">${esc(fmtTime(h.at))}</td><td>${esc((h.from ? h.from + ' to ' : '') + (h.to || ''))}</td><td>${esc(h.by || '')}</td><td>${esc(h.note || '')}</td></tr>`).join('')}
      </tbody></table>`;
    wrapTables();
  } catch (err) {
    body.innerHTML = `<p class="empty-state">${esc(err.message)}</p>`;
  }
};

window.payDecide = async (ref, action) => {
  if (!requireAdmin()) return;
  const what = action === 'credit-wallet' ? 'credit the held money to the client\'s EBUPAY'
    : action === 'refund' ? 'ask Paystack to refund it' : 'record a refund you made outside Paystack';
  const note = window.prompt(`Why? (kept with the decision, at least 4 characters)\n\nYou are about to ${what}.`);
  if (note === null) return;
  const body = { note: note.trim() };
  if (action === 'refund') {
    const amt = window.prompt('Amount to refund in naira. Leave empty for everything held.');
    if (amt === null) return;
    if (amt.trim()) body.amount = Number(amt.replace(/[^0-9.]/g, ''));
  }
  if (action === 'manual-refund') {
    const ext = window.prompt('The reference of the refund you made (from your bank or Paystack).');
    if (ext === null) return;
    body.externalReference = ext.trim();
    const amt = window.prompt('Amount refunded in naira. Leave empty for everything held.');
    if (amt === null) return;
    if (amt.trim()) body.amount = Number(amt.replace(/[^0-9.]/g, ''));
  }
  try {
    const res = await api('POST', '/admin/payments/attempts/' + encodeURIComponent(ref) + '/' + action, body);
    toast(res.data && res.data.warning ? res.data.warning : 'Recorded.', res.data && res.data.warning ? 'error' : 'success', 6000);
    await loadPayments();
    await window.openPayment(ref);
  } catch (err) {
    toast(err.message, 'error', 6000);
  }
};

// ═══════════════════════════════════════════════════════════════
// PAYMENT SETTINGS  (controllers/adminPaymentSettingsController.js)
// ═══════════════════════════════════════════════════════════════
/* The main admin's switch for Paystack, and the company bank account clients
   pay while it is off. A new account is entered here and confirmed on its own
   page (/admin/payment-account/verify) with the code emailed to the company
   mailbox: nothing is saved before that. */
const PSET_ACTIONS = {
  paystack_on: 'Paystack switched on',
  paystack_off: 'Paystack switched off',
  account_requested: 'Company account entered, waiting for the emailed code',
  account_confirmed: 'Company account confirmed and saved',
  account_cancelled: 'Company account change cancelled',
};
let psetState = null;
let psetBanks = null;

const groupedNumber = (n) => {
  const d = String(n || '').replace(/\D/g, '');
  return d.length === 10 ? `${d.slice(0, 3)} ${d.slice(3, 6)} ${d.slice(6)}` : d;
};

async function loadPaymentSettings() {
  const text = document.getElementById('paystackText');
  if (!text) return;
  try {
    const res = await api('GET', '/admin/payment-settings');
    psetState = res.data || {};
    renderPaymentSettings();
  } catch (err) {
    text.textContent = err.message;
  }
}
window.loadPaymentSettings = loadPaymentSettings;

function renderPaymentSettings() {
  const s = psetState || {};
  const on = !!s.paystackOn;
  const badge = document.getElementById('paystackBadge');
  badge.textContent = on ? 'On' : 'Off';
  badge.className = 'badge ' + (on ? 'badge-success' : 'badge-pending');

  const keys = { live: 'live keys', test: 'TEST keys', none: 'no keys', set: 'keys of an unknown kind' }[s.paystackKeys] || 'no keys';
  const acct = s.account;
  document.getElementById('paystackText').textContent = on
    ? (s.mode === 'paystack'
      ? 'Clients pay through Paystack: card, transfer and EBUPAY top-ups, confirmed automatically.'
      : 'Paystack is on, but the server has no Paystack keys, so no payment is collected online.')
    : 'Paystack is off. Clients pay by bank transfer to the company account below, and you confirm each transfer by hand in Bank transfers.';
  let sub = `The server has ${keys}.`;
  if (s.switchedAt) sub += ` Last switched ${on ? 'on' : 'off'} by ${s.switchedBy || 'an admin'}, ${fmtTime(s.switchedAt)}.`;
  document.getElementById('paystackKeys').textContent = sub;
  const card = document.getElementById('paystackKeys').parentElement;
  card.querySelectorAll('.pset-warn').forEach((el) => el.remove());
  if (on && s.paystackKeys === 'test') {
    const w = document.createElement('p');
    w.className = 'pset-warn';
    w.textContent = acct
      ? 'These are TEST keys: real clients cannot pay with them. Until the live keys are in Render, switch Paystack off so clients pay the company account instead.'
      : 'These are TEST keys: real clients cannot pay with them. Add and confirm the company account below, then switch Paystack off until the live keys are in Render.';
    card.insertBefore(w, document.getElementById('paystackBtn'));
  }
  if (!on && !acct) {
    const w = document.createElement('p');
    w.className = 'pset-warn';
    w.textContent = 'There is no company account, so clients have nowhere to pay. Add and confirm one below.';
    card.insertBefore(w, document.getElementById('paystackBtn'));
  }
  const btn = document.getElementById('paystackBtn');
  btn.textContent = on ? 'Switch Paystack off' : 'Switch Paystack on';
  btn.className = 'btn ' + (on ? 'btn-outline' : 'btn-primary') + offClass();
  if (!isMainAdmin()) btn.setAttribute('disabled', ''); else btn.removeAttribute('disabled');

  const body = document.getElementById('companyAccountBody');
  const dl = (rows) => `<dl class="pset-account">${rows.map(([k, v, cls]) => `<div><dt>${esc(k)}</dt><dd${cls ? ` class="${cls}"` : ''}>${esc(v)}</dd></div>`).join('')}</dl>`;
  let html = '';
  if (acct) {
    html += dl([
      ['Bank', acct.bankName],
      ['Account number', groupedNumber(acct.accountNumber), 'num'],
      ['Account name', acct.accountName],
      ['Checked with the bank', acct.bankVerified ? `Yes (${acct.resolvedName || acct.accountName})` : 'No, Paystack could not ask'],
      ['Confirmed', `${fmtTime(acct.verifiedAt)} by ${acct.verifiedBy || 'an admin'}`],
    ]);
    html += `<p class="pset-sub" style="margin-top:12px;">${on
      ? 'Clients do not see this account while Paystack is on.'
      : 'Clients see this account now, with the exact amount, the code to write as the description, and the rule that the transfer must come from an account in their own name.'}</p>`;
  } else {
    html += '<p class="pset-lead">No company account yet. Add EBUTECH\'s account so Paystack can be switched off while it is being verified.</p>';
  }
  if (s.pending) {
    const p = s.pending;
    html += `<div class="pset-pending">
      <p><strong>Waiting for the emailed code:</strong> ${esc(p.bankName)}, account ending ${esc(String(p.accountNumber).slice(-4))}, ${esc(p.accountName)}. Entered by ${esc(p.requestedBy || 'an admin')}. Expires ${esc(fmtTime(p.expiresAt))}.</p>
      <div class="acts">
        <a class="btn btn-sm btn-primary${offClass()}" href="/admin/payment-account/verify">Enter the code</a>
        <button class="btn btn-sm btn-outline${offClass()}"${offAttr()} type="button" onclick="cancelCompanyAccount()">Cancel the change</button>
      </div>
    </div>`;
  }
  if (!s.emailReady) {
    html += '<p class="pset-warn">Email is not set up on the server (EMAIL settings and ADMIN_EMAIL), so a company account cannot be confirmed yet.</p>';
  }
  body.innerHTML = html;
  const addBtn = document.getElementById('companyAccountBtn');
  addBtn.textContent = acct ? 'Change the account' : 'Add the account';

  const hist = s.history || [];
  document.getElementById('paymentSettingsHistory').innerHTML = hist.length ? `
    <table class="data-table"><tbody>${hist.map((h) => `
      <tr><td style="width:170px;">${esc(fmtTime(h.at))}</td><td>${esc(PSET_ACTIONS[h.action] || h.action)}</td><td>${esc(h.detail || '')}</td><td>${esc(h.by || '')}</td></tr>`).join('')}
    </tbody></table>` : '<p class="empty-state">Nothing has been changed yet.</p>';
  wrapTables();
}

document.getElementById('paystackBtn')?.addEventListener('click', async () => {
  if (!requireAdmin() || !psetState) return;
  const on = !psetState.paystackOn;
  const acct = psetState.account;
  const sure = on
    ? window.confirm(`Switch Paystack ON?\n\nClients will pay through Paystack again (the server has ${psetState.paystackKeys === 'live' ? 'live' : psetState.paystackKeys === 'test' ? 'TEST' : 'no'} keys). The company account stops being shown. Transfers clients already sent to it still appear in Bank transfers for you to confirm.`)
    : window.confirm(`Switch Paystack OFF?\n\nClients will pay by bank transfer to ${acct ? `${acct.bankName}, ${acct.accountNumber}, ${acct.accountName}` : 'the company account'}, and you confirm each transfer by hand. Card payments, Pay with Transfer and EBUPAY top-ups pause.`);
  if (!sure) return;
  try {
    const res = await api('PATCH', '/admin/payment-settings/paystack', { on });
    psetState = res.data;
    renderPaymentSettings();
    toast(on ? 'Paystack is on.' : 'Paystack is off. Clients now pay the company account.', 'success', 6000);
  } catch (err) {
    toast(err.message, 'error', 7000);
  }
});

window.cancelCompanyAccount = async () => {
  if (!requireAdmin()) return;
  if (!window.confirm('Cancel the account change waiting for its code? The current account stays as it is.')) return;
  try {
    const res = await api('DELETE', '/admin/payment-settings/account/pending');
    psetState = res.data;
    renderPaymentSettings();
  } catch (err) { toast(err.message, 'error'); }
};

function fillBankSelect(filter) {
  const sel = document.getElementById('caBank');
  const keep = sel.value;
  const f = String(filter || '').trim().toLowerCase();
  const list = (psetBanks || []).filter((b) => !f || b.name.toLowerCase().includes(f));
  sel.innerHTML = `<option value="">${list.length ? 'Choose the bank' : 'No bank matches'}</option>`
    + list.map((b) => `<option value="${esc(b.code)}">${esc(b.name)}</option>`).join('');
  if (keep && list.some((b) => b.code === keep)) sel.value = keep;
  else if (list.length === 1) sel.value = list[0].code;
}

const looksEbutech = (n) => /(^|\s)EBUTECH(\s|$)/.test(String(n || '').toUpperCase().replace(/[^A-Z0-9 ]+/g, ' ')) || /^EBUTECH/.test(String(n || '').toUpperCase().replace(/[^A-Z0-9]/g, ''));

document.getElementById('companyAccountBtn')?.addEventListener('click', async () => {
  if (!requireAdmin()) return;
  const alertEl = document.getElementById('companyAccountAlert');
  alertEl.className = 'inline-alert'; alertEl.textContent = '';
  ['caBankFilter', 'caNumber', 'caName'].forEach((id) => { document.getElementById(id).value = ''; });
  document.getElementById('companyAccountModal').classList.add('open');
  if (!psetBanks) {
    try {
      const res = await api('GET', '/admin/payment-settings/banks');
      psetBanks = (res.data && res.data.banks) || [];
      document.getElementById('caBankSource').textContent = res.data && res.data.source === 'paystack'
        ? 'The list comes from Paystack.' : 'Paystack is not reachable, so this is EBUTECH\'s own list of the main banks.';
    } catch (err) {
      psetBanks = [];
      alertEl.className = 'inline-alert show error'; alertEl.textContent = err.message;
    }
  }
  fillBankSelect('');
});
document.getElementById('caBankFilter')?.addEventListener('input', (e) => fillBankSelect(e.target.value));
document.getElementById('caNumber')?.addEventListener('input', (e) => { e.target.value = e.target.value.replace(/\D/g, '').slice(0, 10); });
document.getElementById('caName')?.addEventListener('input', (e) => {
  const hint = document.getElementById('caNameHint');
  const v = e.target.value.trim();
  hint.style.color = v && !looksEbutech(v) ? 'var(--error)' : '';
  hint.textContent = v && !looksEbutech(v)
    ? 'This does not look like EBUTECH\'s account. It will be refused.'
    : 'Must be EBUTECH\'s. A personal or other business account is refused.';
});
document.querySelectorAll('[data-close="companyAccountModal"]').forEach((b) =>
  b.addEventListener('click', () => closeModal('companyAccountModal')));

document.getElementById('caSubmit')?.addEventListener('click', async () => {
  if (!requireAdmin()) return;
  const btn = document.getElementById('caSubmit');
  const alertEl = document.getElementById('companyAccountAlert');
  const body = {
    bankCode: document.getElementById('caBank').value,
    accountNumber: document.getElementById('caNumber').value.replace(/\D/g, ''),
    accountName: document.getElementById('caName').value.trim(),
  };
  const fail = (m) => { alertEl.className = 'inline-alert show error'; alertEl.textContent = m; };
  if (!body.bankCode) return fail('Choose the bank.');
  if (body.accountNumber.length !== 10) return fail('Enter the 10-digit account number.');
  if (!looksEbutech(body.accountName)) return fail('The account name must be EBUTECH\'s.');
  btn.disabled = true; btn.classList.add('loading');
  try {
    await api('POST', '/admin/payment-settings/account', body);
    /* Nothing is saved yet: the code from the company email is entered on
       its own page. */
    window.location.href = '/admin/payment-account/verify';
  } catch (err) {
    fail(err.message);
    btn.disabled = false; btn.classList.remove('loading');
  }
});

// ═══════════════════════════════════════════════════════════════
// BANK TRANSFERS  (utils/payments/manual.js)
// ═══════════════════════════════════════════════════════════════
/* While Paystack is off, clients pay the company account. A transfer is
   CONFIRMED only when the exact amount is in the account from the client's
   own name, under a bank reference never used before; the server refuses
   anything else. What does not match is HELD (recorded, paying nothing) and
   returned from the bank. The checks drawn in the form below mirror the
   server's, so the admin sees a mismatch before pressing anything; the
   server still decides. */
const MANUAL_KIND = { booking: 'Booking', order: 'Order', request: 'Payment request', charge: 'Extra charge' };
const MANUAL_STATE = {
  pending: 'Started, not sent', processing: 'Client says sent', expired: 'Not found yet',
  paid: 'Paid', review_required: 'Held for review', refund_pending: 'Refund on its way', refunded: 'Returned',
};
let manualCurrent = null;
let manualRows = { sent: [], waiting: [] };
window.openManualAt = (list, i) => {
  const m = (manualRows[list] || [])[Number(i)];
  if (m) window.openManual(m);
};

function nameWordsOf(n) {
  return String(n || '').normalize('NFKD').replace(/[̀-ͯ]/g, '').toUpperCase()
    .replace(/[^A-Z ]+/g, ' ').split(/\s+/).filter(Boolean);
}
/* The same rule as utils/payments/manual.nameCheck: at least two of the
   payer's words (all, if fewer), one in full, an initial standing for one. */
function nameMatches(expected, sender) {
  const want = [...new Set(nameWordsOf(expected).filter((w) => w.length >= 2))];
  const words = nameWordsOf(sender);
  if (!want.length || !words.length) return false;
  const full = new Set(words.filter((w) => w.length >= 2));
  const pool = words.filter((w) => w.length === 1);
  const hits = want.filter((w) => full.has(w));
  let initials = 0;
  want.filter((w) => !full.has(w)).forEach((w) => {
    const i = pool.indexOf(w[0]);
    if (i !== -1) { pool.splice(i, 1); initials += 1; }
  });
  return hits.length >= 1 && hits.length + initials >= Math.min(2, want.length);
}

async function loadManualPayments() {
  const wrap = document.getElementById('manualSentWrap');
  if (!wrap) return;
  try {
    const res = await api('GET', '/admin/payments/manual');
    const d = res.data || {};
    manualSetBadge((d.sent || []).length);
    const summary = document.getElementById('manualSummary');
    summary.innerHTML = d.mode === 'manual' && d.account
      ? `<p class="pset-sub" style="margin:0;">Clients are paying <strong>${esc(d.account.bankName)}, ${esc(groupedNumber(d.account.accountNumber))}, ${esc(d.account.accountName)}</strong>. Confirm a transfer only when the exact amount is in that account from the name shown.</p>`
      : `<p class="pset-sub" style="margin:0;">Paystack is ${d.mode === 'paystack' ? 'on' : 'not collecting'}, so clients are not being sent to the company account. Transfers already sent to it still show here.</p>`;

    const sent = d.sent || [];
    /* Rows are opened by their place in these lists, never by values written
       into an onclick: a client's name is theirs to type, and markup built
       from it is how a page gets scripted. */
    manualRows = {
      sent: sent.map((a) => ({ reference: a.reference, kind: a.kind, target: a.target, amount: a.expectedNaira, payerName: a.payerName,
        narration: a.narration, sentAt: a.sentAt, status: a.status, sentTo: a.sentTo })),
      waiting: (d.waiting || []).map((w) => ({ reference: w.started ? w.started.reference : null, kind: w.kind, target: w.target,
        amount: w.amount, payerName: w.payerName, narration: w.target, status: w.started ? w.started.status : null })),
    };
    wrap.innerHTML = sent.length ? `
      <table class="data-table">
        <thead><tr><th>For</th><th>Exact amount</th><th>Must come from</th><th>Description</th><th>Said sent</th><th></th></tr></thead>
        <tbody>${sent.map((a, i) => `
          <tr>
            <td><strong>${esc(MANUAL_KIND[a.kind] || a.kind)} ${esc(a.target)}</strong><br><span style="font-size:11.5px;color:var(--gray-light);">${esc(a.reference)}</span></td>
            <td><strong>${esc(naira0(a.expectedNaira))}</strong></td>
            <td>${esc(a.payerName || 'No name on record')}</td>
            <td>${esc(a.narration || a.target)}</td>
            <td>${esc(fmtTime(a.sentAt))}</td>
            <td><button class="btn btn-sm btn-primary${offClass()}"${offAttr()} type="button" onclick="openManualAt('sent', ${i})">Check</button></td>
          </tr>`).join('')}
        </tbody>
      </table>` : '<p class="empty-state">No client is waiting on a confirmation.</p>';

    const waiting = d.waiting || [];
    document.getElementById('manualWaitingWrap').innerHTML = waiting.length ? `
      <table class="data-table">
        <thead><tr><th>For</th><th>Amount</th><th>Must come from</th><th>Since</th><th>Client</th><th></th></tr></thead>
        <tbody>${waiting.map((w, i) => `
          <tr>
            <td><strong>${esc(MANUAL_KIND[w.kind] || w.kind)} ${esc(w.target)}</strong>${w.booking && w.booking !== w.target ? `<br><span style="font-size:11.5px;color:var(--gray-light);">Booking ${esc(w.booking)}</span>` : ''}</td>
            <td>${esc(naira0(w.amount))}</td>
            <td>${esc(w.payerName || 'No name on record')}</td>
            <td>${esc(fmtTime(w.since))}</td>
            <td>${esc(w.started ? (MANUAL_STATE[w.started.status] || w.started.status) : 'Not started')}</td>
            <td><button class="btn btn-sm btn-outline${offClass()}"${offAttr()} type="button" onclick="openManualAt('waiting', ${i})">Record a transfer</button></td>
          </tr>`).join('')}
        </tbody>
      </table>` : '<p class="empty-state">Nothing is waiting for payment.</p>';

    const held = d.held || [];
    document.getElementById('manualHeldWrap').innerHTML = held.length ? `
      <table class="data-table">
        <thead><tr><th>For</th><th>Arrived</th><th>From</th><th>Why</th><th></th></tr></thead>
        <tbody>${held.map((a) => `
          <tr>
            <td><strong>${esc(MANUAL_KIND[a.kind] || a.kind)} ${esc(a.target)}</strong><br><span style="font-size:11.5px;color:var(--gray-light);">${esc(a.reference)}</span></td>
            <td><strong>${esc(naira0(a.receivedNaira))}</strong> of ${esc(naira0(a.expectedNaira))}</td>
            <td>${esc(a.senderName || '')}<br><span style="font-size:11.5px;color:var(--gray-light);">expected ${esc(a.payerName || 'no name')}</span></td>
            <td style="max-width:260px;">${esc((a.review && (PAY_CODES[a.review.code] || a.review.code)) || '')}</td>
            <td><button class="btn btn-sm btn-outline" type="button" onclick="switchTab('payments');openPayment('${esc(a.reference)}')">Open in Payments review</button></td>
          </tr>`).join('')}
        </tbody>
      </table>` : '<p class="empty-state">Nothing is held.</p>';

    const recent = d.recent || [];
    document.getElementById('manualRecentWrap').innerHTML = recent.length ? `
      <table class="data-table">
        <thead><tr><th>For</th><th>Amount</th><th>From</th><th>Bank reference</th><th>Confirmed</th></tr></thead>
        <tbody>${recent.map((a) => `
          <tr>
            <td><strong>${esc(MANUAL_KIND[a.kind] || a.kind)} ${esc(a.target)}</strong><br><span style="font-size:11.5px;color:var(--gray-light);">${esc(MANUAL_STATE[a.status] || a.status)}</span></td>
            <td>${esc(naira0(a.receivedNaira))}</td>
            <td>${esc(a.senderName || '')}</td>
            <td>${esc(a.bankReference || '')}</td>
            <td>${esc(fmtTime(a.confirmedAt))}<br><span style="font-size:11.5px;color:var(--gray-light);">${esc(a.confirmedBy || '')}</span></td>
          </tr>`).join('')}
        </tbody>
      </table>` : '<p class="empty-state">Nothing confirmed yet.</p>';
    wrapTables();
  } catch (err) {
    wrap.innerHTML = `<p class="empty-state">${esc(err.message)}</p>`;
  }
}
window.loadManualPayments = loadManualPayments;

function manualSetBadge(n) {
  const b = document.getElementById('manualNavBadge');
  if (!b) return;
  b.textContent = String(n);
  b.style.display = n > 0 ? '' : 'none';
}

async function loadManualBadge() {
  try {
    const res = await api('GET', '/admin/payments/manual');
    manualSetBadge(((res.data && res.data.sent) || []).length);
  } catch { /* the badge is a convenience */ }
}

function manualChecks() {
  const m = manualCurrent;
  if (!m) return { amountOk: false, nameOk: false };
  const raw = document.getElementById('mpAmount').value.replace(/[^0-9.]/g, '');
  const kobo = Math.round(Number(raw) * 100);
  const due = Math.round(Number(m.amount) * 100);
  const sender = document.getElementById('mpSender').value.trim();
  const amountOk = raw !== '' && kobo === due;
  const nameOk = sender !== '' && nameMatches(m.payerName, sender);
  const a = document.getElementById('mpAmountCheck');
  a.className = 'mp-check' + (raw === '' ? '' : amountOk ? ' ok' : ' no');
  a.textContent = raw === '' ? '' : amountOk ? 'Exactly the amount due' : `Not ${naira0(m.amount)}: hold it, do not confirm`;
  const n = document.getElementById('mpSender');
  const c = document.getElementById('mpSenderCheck');
  c.className = 'mp-check' + (sender === '' ? '' : nameOk ? ' ok' : ' no');
  c.textContent = sender === '' ? '' : nameOk ? `Matches ${m.payerName}` : `Not ${m.payerName || 'the payer'}: hold it, do not confirm`;
  n.setAttribute('aria-invalid', sender !== '' && !nameOk ? 'true' : 'false');
  document.getElementById('mpConfirm').disabled = !(amountOk && nameOk && document.getElementById('mpRef').value.trim().length >= 4);
  return { amountOk, nameOk };
}

window.openManual = (m) => {
  if (!requireAdmin()) return;
  manualCurrent = m;
  const alertEl = document.getElementById('manualAlert');
  alertEl.className = 'inline-alert'; alertEl.textContent = '';
  ['mpAmount', 'mpSender', 'mpRef', 'mpNote'].forEach((id) => { document.getElementById(id).value = ''; });
  document.getElementById('manualModalTitle').textContent = m.status === 'processing' ? 'Check a transfer the client sent' : 'Record a bank transfer';
  document.getElementById('manualDue').innerHTML = `
    <div><div class="k">For</div><div class="v">${esc(MANUAL_KIND[m.kind] || m.kind)} ${esc(m.target)}</div></div>
    <div><div class="k">Exact amount</div><div class="v big">${esc(naira0(m.amount))}</div></div>
    <div class="full"><div class="k">Must come from an account named</div><div class="v">${esc(m.payerName || 'No name on record')}</div></div>
    <div><div class="k">Description</div><div class="v">${esc(m.narration || m.target)}</div></div>
    <div><div class="k">Client said sent</div><div class="v">${esc(m.sentAt ? fmtTime(m.sentAt) : 'Not yet')}</div></div>
    ${m.sentTo ? `<div class="full"><div class="k">They were shown</div><div class="v">${esc(m.sentTo.bank)}, ${esc(groupedNumber(m.sentTo.accountNumber))}</div></div>` : ''}`;
  document.getElementById('manualHow').textContent = `Open the company bank account and find a transfer of exactly ${naira0(m.amount)} from ${m.payerName || 'the payer'}. Type what the statement shows. Confirm only if both match; if the money is there but anything differs, hold it for review so it is returned, never applied.`;
  document.getElementById('mpNotReceived').style.display = m.status === 'processing' ? '' : 'none';
  manualChecks();
  document.getElementById('manualModal').classList.add('open');
  setTimeout(() => document.getElementById('mpAmount').focus(), 50);
};

['mpAmount', 'mpSender', 'mpRef'].forEach((id) => document.getElementById(id)?.addEventListener('input', manualChecks));
document.querySelectorAll('[data-close="manualModal"]').forEach((b) =>
  b.addEventListener('click', () => closeModal('manualModal')));

async function manualAct(action) {
  if (!requireAdmin() || !manualCurrent) return;
  const m = manualCurrent;
  const alertEl = document.getElementById('manualAlert');
  const fail = (msg) => { alertEl.className = 'inline-alert show error'; alertEl.textContent = msg; };
  const body = {
    amount: document.getElementById('mpAmount').value.replace(/[^0-9.]/g, ''),
    senderName: document.getElementById('mpSender').value.trim(),
    bankReference: document.getElementById('mpRef').value.trim(),
    note: document.getElementById('mpNote').value.trim(),
  };
  if (m.reference) body.reference = m.reference; else { body.kind = m.kind; body.target = m.target; }
  let path;
  if (action === 'confirm') {
    const c = manualChecks();
    if (!c.amountOk || !c.nameOk) return fail('The amount and the sender\'s name must both match before a transfer is confirmed. Hold it instead.');
    if (!window.confirm(`Confirm ${naira0(m.amount)} from ${body.senderName} for ${MANUAL_KIND[m.kind] || m.kind} ${m.target}?\n\nThis marks it paid. Only do this if the money is in the company account now.`)) return;
    path = '/admin/payments/manual/confirm';
  } else if (action === 'hold') {
    if (!body.amount || !body.senderName || body.bankReference.length < 4) return fail('Enter what arrived, the sender\'s name and the bank reference, so the money can be traced and returned.');
    if (body.note.length < 4) return fail('Add a note: what did not match.');
    if (!window.confirm('Hold this transfer for review? It is recorded as received and pays nothing. Return it from the bank, then record the refund in Payments review.')) return;
    path = '/admin/payments/manual/hold';
  } else {
    if (!m.reference) return;
    if (!window.confirm('Mark as not received? The client is told EBUTECH has not found it yet and can say they sent it again. Nothing is closed.')) return;
    path = '/admin/payments/manual/' + encodeURIComponent(m.reference) + '/not-received';
  }
  const btn = document.getElementById(action === 'confirm' ? 'mpConfirm' : action === 'hold' ? 'mpHold' : 'mpNotReceived');
  btn.disabled = true; btn.classList.add('loading');
  try {
    const res = await api('POST', path, action === 'not-received' ? { note: body.note } : body);
    const p = res.data && res.data.payment;
    closeModal('manualModal');
    toast(action === 'confirm'
      ? (p && p.status === 'paid' ? `Confirmed. ${MANUAL_KIND[m.kind] || ''} ${m.target} is paid.` : 'It was already paid another way: the transfer is held for review.')
      : action === 'hold' ? 'Held for review. Return it from the bank, then record the refund.' : 'Marked not received.',
    action === 'confirm' && !(p && p.status === 'paid') ? 'error' : 'success', 7000);
    await loadManualPayments();
  } catch (err) {
    fail(err.message);
  } finally {
    btn.classList.remove('loading');
    if (action !== 'confirm') btn.disabled = false; else manualChecks();
  }
}
document.getElementById('mpConfirm')?.addEventListener('click', () => manualAct('confirm'));
document.getElementById('mpHold')?.addEventListener('click', () => manualAct('hold'));
document.getElementById('mpNotReceived')?.addEventListener('click', () => manualAct('not-received'));

window.openWallet = async (clientId) => {
  const card = document.getElementById('walletDetailCard');
  const body = document.getElementById('walletDetailBody');
  const name = document.getElementById('walletDetailName');
  if (!card || !body) return;
  card.style.display = '';
  body.innerHTML = '<div class="loading-overlay"><div class="big-spinner"></div><span>Loading the ledger…</span></div>';
  card.scrollIntoView({ behavior: 'smooth', block: 'start' });
  try {
    const res = await api('GET', '/admin/wallets/' + encodeURIComponent(clientId));
    const { client, entries, reconciliation } = res.data;
    state.walletOpen = { clientId, client };
    name.textContent = client.name + ' · EBUPAY';

    /* THE RECONCILIATION LINE IS FIRST, and it is loud when it is wrong.
       Everything below it is only meaningful if the balance and the ledger
       agree; if they do not, nothing on this screen should be acted on. */
    const rec = reconciliation
      ? (reconciliation.agrees
        ? `<p style="font-size:12.5px;color:var(--gray-light);margin:0 0 14px;">
             Balance ${esc(money(reconciliation.cached))}. The ledger agrees.
           </p>`
        : `<p style="font-size:13px;color:#EF4444;font-weight:700;margin:0 0 14px;">
             The balance says ${esc(money(reconciliation.cached))} and the ledger says
             ${esc(money(reconciliation.derived))}, a difference of ${esc(money(reconciliation.drift))}.
             Do not act on this wallet until that is explained.
           </p>`)
      : '';

    body.innerHTML = rec + (entries.length ? `
      <table class="data-table" style="min-width:900px;">
        <thead><tr><th>When</th><th>What</th><th>Amount</th><th>Balance after</th><th>Status</th><th>Reference</th><th></th></tr></thead>
        <tbody>${entries.map((e) => {
          /* A refund is offered only where one is possible: a posted job
             payment that has not already been given back. The engine refuses
             the rest anyway, but offering a button that always fails is a
             screen that teaches people to ignore it. */
          const refundable = e.kind === 'payment' && e.status === 'posted'
            && !entries.some((x) => x.reference === 'RFD:' + e.reference);
          const already = e.kind === 'payment'
            && entries.some((x) => x.reference === 'RFD:' + e.reference);
          return `
          <tr>
            <td>${esc(when(e.at))}</td>
            <td>${esc(KIND_LABEL_ADMIN[e.kind] || e.kind)}${e.jobCode ? '<br><span style="font-size:11px;color:var(--gray-light)">' + esc(e.jobCode) + '</span>' : ''}</td>
            <td><strong>${esc((e.amount < 0 ? '−' : '+') + money(Math.abs(e.amount)))}</strong></td>
            <td>${e.balanceAfter == null ? '-' : esc(money(e.balanceAfter))}</td>
            <td>${esc(e.status)}${e.failureReason ? '<br><span style="font-size:11px;color:var(--gray-light)">' + esc(e.failureReason) + '</span>' : ''}</td>
            <td style="font-size:11px;">${esc(e.reference)}${e.gatewayReference ? '<br><span style="color:var(--gray-light)">' + esc(e.gatewayReference) + '</span>' : ''}${e.reason ? '<br><span style="color:var(--gray-light)">' + esc(e.reason) + '</span>' : ''}${e.actorAdmin ? '<br><span style="color:var(--gray-light)">by ' + esc(e.actorAdmin) + '</span>' : ''}</td>
            <td>${refundable
              ? `<button class="btn-ghost${offClass()}"${offAttr()} onclick="startRefund('${esc(e.reference)}', ${Math.abs(e.amount)})">Refund</button>`
              : already ? '<span style="font-size:11px;color:var(--gray-light)">refunded</span>' : ''}</td>
          </tr>`;
        }).join('')}</tbody>
      </table>` : '<p class="empty-state">Nothing has moved on this wallet yet.</p>');
    wrapTables();
  } catch (err) {
    body.innerHTML = `<p class="empty-state">${esc(err.message)}</p>`;
  }
};

/* ISSUING ONE. Two prompts and no shortcuts: how much, and why. The reason is
   not optional and the client reads it on their own receipt, so it has to be a
   sentence rather than a ticket number. */
window.startRefund = async (reference, most) => {
  if (!requireAdmin()) return;
  const open = state.walletOpen;
  if (!open) return;

  const raw = window.prompt(
    `Refund how much? The payment was ${money(most)}.\n\n`
    + 'Leave it as it is to refund the whole amount. A payment can be refunded '
    + 'ONCE, so a smaller figure here is final.',
    String(most),
  );
  if (raw === null) return;
  const amount = Number(String(raw).replace(/[^\d.]/g, ''));
  if (!Number.isFinite(amount) || amount <= 0) { toast('That is not an amount.', 'error'); return; }

  const reason = window.prompt(
    'Why is this being refunded? The client sees this sentence on their receipt.',
    '',
  );
  if (reason === null) return;
  if (String(reason).trim().length < 4) { toast('Please give a reason.', 'error'); return; }

  try {
    const res = await api('POST', `/admin/wallets/${encodeURIComponent(open.clientId)}/refund`, {
      reference, amount, reason: String(reason).trim(),
    });
    toast(res.message || 'Refunded.', res.alreadyRefunded ? 'info' : 'success');
    openWallet(open.clientId);
    loadWallets();
  } catch (err) {
    toast(err.message, 'error');
  }
};

(function initWalletDesk() {
  const search = document.getElementById('walletSearchInput');
  if (search) {
    let t;
    search.addEventListener('input', () => { clearTimeout(t); t = setTimeout(loadWallets, 350); });
  }
  const close = document.getElementById('walletDetailClose');
  if (close) {
    close.addEventListener('click', () => {
      document.getElementById('walletDetailCard').style.display = 'none';
      state.walletOpen = null;
    });
  }
})();

// ═══════════════════════════════════════════════════════════════
// THE SHOP: products, the ordering switch, and orders
// ═══════════════════════════════════════════════════════════════
// The catalogue (price, photographs, stock, on/off) is the main admin's;
// orders are day-to-day work a sub-admin can move along. The server enforces
// both (routes/adminRoutes.js); the controls here only follow it.
const SHOP_WORDS = {
  pending_payment: ['Waiting for payment', 'badge-pending'],
  paid: ['Paid, to pack', 'badge-progress'],
  processing: ['Being packed', 'badge-progress'],
  shipped: ['On its way', 'badge-progress'],
  delivered: ['Delivered', 'badge-completed'],
  cancelled: ['Cancelled', 'badge-cancelled'],
};
const SHOP_NEXT = {
  paid: [['processing', 'Mark as being packed']],
  processing: [['shipped', 'Mark as sent']],
  shipped: [['delivered', 'Mark as delivered']],
};
const naira0 = (n) => '₦' + Number(n || 0).toLocaleString('en-NG');
state.shop = { settings: null, products: [], orders: [], editing: null };

/** The same api() envelope, for a multipart upload. */
async function apiUpload(path, formData) {
  const headers = {};
  const token = sessionStorage.getItem('ebutech_admin_token');
  if (token) headers.Authorization = 'Bearer ' + token;
  const res = await fetch('/api' + path, { method: 'POST', credentials: 'include', headers, body: formData });
  const text = await res.text();
  const data = text ? JSON.parse(text) : {};
  if (!res.ok) throw new Error(data.message || `HTTP ${res.status}`);
  return data;
}

async function loadShop() {
  await Promise.all([loadShopSettings(), loadShopProducts(), loadShopOrders()]);
}

async function loadShopSettings() {
  try {
    const r = await api('GET', '/admin/shop/settings');
    state.shop.settings = r.data;
  } catch (e) { state.shop.settings = null; }
  renderShopSwitch();
}

function renderShopSwitch() {
  const s = state.shop.settings;
  const btn = document.getElementById('shopSwitchBtn');
  const txt = document.getElementById('shopSwitchText');
  if (!btn || !txt) return;
  if (!s) { txt.textContent = 'Could not read the switch.'; btn.style.display = 'none'; return; }
  btn.style.display = '';
  btn.textContent = s.checkoutOpen ? 'Stop taking orders' : 'Start taking orders';
  btn.classList.toggle('btn-danger', !!s.checkoutOpen);
  btn.classList.toggle('btn-primary', !s.checkoutOpen);
  const when = s.changedAt ? ` Changed by ${s.changedBy || 'an admin'} on ${fmtTime(s.changedAt)}.` : '';
  txt.textContent = s.checkoutOpen
    ? 'The store is taking orders. Clients can check out in the app and on the website.' + when
    : 'The store is NOT taking orders yet. Clients can see products on sale and fill a basket, but checkout '
      + 'says "Ordering opens soon". Before switching on: set PAYSTACK_SECRET_KEY on Render, register the '
      + 'webhook in Paystack, and make one real test payment end to end.' + when;
}

document.getElementById('shopSwitchBtn')?.addEventListener('click', () => {
  if (!requireAdmin()) return;
  const open = !(state.shop.settings && state.shop.settings.checkoutOpen);
  openConfirm(
    open ? 'Start taking orders?' : 'Stop taking orders?',
    open
      ? 'Clients will be able to place and pay for orders in the app and on the website. Do this only after a test payment has gone through end to end.'
      : 'Clients will no longer be able to place new orders. Orders already placed can still be paid and delivered.',
    async () => {
      const r = await api('PATCH', '/admin/shop/settings', { checkoutOpen: open });
      state.shop.settings = r.data;
      renderShopSwitch();
      toast(open ? 'The store is taking orders.' : 'The store has stopped taking orders.');
    },
    { confirmText: open ? 'Start taking orders' : 'Stop taking orders', danger: !open },
  );
});

async function loadShopProducts() {
  const wrap = document.getElementById('shopProductsWrap');
  if (!wrap) return;
  try {
    const r = await api('GET', '/admin/shop/products');
    state.shop.products = r.data || [];
    if (!state.shop.products.length) {
      wrap.innerHTML = '<p class="empty-state">No products yet. Add the first one.</p>';
      return;
    }
    wrap.innerHTML = `
    <table class="data-table">
      <thead><tr><th></th><th>Product</th><th>Price</th><th>Stock</th><th>Status</th><th></th></tr></thead>
      <tbody>${state.shop.products.map((p) => `
        <tr>
          <td style="width:64px">${p.images && p.images[0]
            ? `<img src="${esc(p.images[0].thumb || p.images[0].url)}" alt="" style="width:48px;height:48px;object-fit:cover;border-radius:10px;display:block">`
            : '<span style="display:block;width:48px;height:48px;border-radius:10px;background:var(--light-bg,#f3f4f6)"></span>'}</td>
          <td><strong>${esc(p.name)}</strong><div style="font-size:12px;color:var(--gray-light)">${esc(p.tagline || p.slug)}</div></td>
          <td>${p.priceNaira ? esc(naira0(p.priceNaira)) : '<span style="color:#b45309">No price yet</span>'}</td>
          <td>${p.stock === null || p.stock === undefined ? 'Made to order' : esc(String(p.stock))}</td>
          <td><span class="badge ${p.active ? 'badge-published' : 'badge-draft'}">${p.active ? 'On sale' : 'Off'}</span>${p.promoSettings && p.promoSettings.on ? ' <span class="badge badge-published">Offer</span>' : ''}${p.showcase && !p.showcase.ready ? ` <span class="badge badge-draft" title="Home and the offer popup only show a product with a photo, a name, a price and stock">Not on Home: needs ${esc((p.showcase.missing || []).join(', '))}</span>` : ''}</td>
          <td><button class="btn-ghost${offClass()}" ${offAttr()} onclick="openProduct('${esc(p.id)}')">Edit</button></td>
        </tr>`).join('')}
      </tbody>
    </table>`;
    wrapTables();
  } catch (err) {
    wrap.innerHTML = `<p class="empty-state">${esc(err.message)}</p>`;
  }
}

/* ── The product editor ──────────────────────────────────────── */
const PF = (id) => document.getElementById(id);
function productAlert(msg) {
  const el = PF('productAlert');
  if (!el) return;
  el.textContent = msg || '';
  el.className = 'inline-alert' + (msg ? ' show error' : '');
}

window.openProduct = (id) => {
  if (!requireAdmin()) return;
  const p = id ? state.shop.products.find((x) => x.id === id) : null;
  state.shop.editing = p ? { id: p.id, images: (p.images || []).slice() } : { id: null, images: [] };
  PF('productModalTitle').textContent = p ? p.name : 'New product';
  PF('pName').value = p ? p.name : '';
  PF('pSlug').value = p ? p.slug : '';
  PF('pTagline').value = p ? p.tagline : '';
  PF('pPrice').value = p && p.priceNaira ? p.priceNaira : '';
  PF('pCompare').value = p && p.compareAtNaira ? p.compareAtNaira : '';
  PF('pDelivery').value = p ? (p.deliveryFeeNaira || 0) : 0;
  PF('pDeliveryNote').value = p ? p.deliveryNote : '';
  PF('pWarranty').value = p ? p.warranty : '';
  PF('pStock').value = p && p.stock !== null && p.stock !== undefined ? p.stock : '';
  PF('pMax').value = p ? (p.maxPerOrder || 5) : 5;
  PF('pSort').value = p ? (p.sortOrder || 0) : 0;
  PF('pDesc').value = p ? p.description : '';
  PF('pHighlights').value = p ? (p.highlights || []).join('\n') : '';
  PF('pSpecs').value = p ? (p.specs || []).map((x) => `${x.label}: ${x.value}`).join('\n') : '';
  PF('pActive').checked = !!(p && p.active);
  const pr = (p && p.promoSettings) || { on: false, label: 'hot', headline: '' };
  PF('pPromoOn').checked = !!pr.on;
  PF('pPromoLabel').value = pr.label || 'hot';
  PF('pPromoHeadline').value = pr.headline || '';
  productAlert('');
  renderProductPhotos();
  PF('productModal').classList.add('open');
};
document.getElementById('addProductBtn')?.addEventListener('click', () => window.openProduct(null));
closeModalOn('productModal', ['closeProductModal', 'cancelProductBtn']);

function renderProductPhotos() {
  const wrap = PF('pPhotos');
  const ed = state.shop.editing;
  if (!wrap || !ed) return;
  PF('pPhotoInput').disabled = !ed.id || ed.images.length >= 8;
  PF('pPhotoNote').textContent = !ed.id
    ? 'Save the product first, then add its photographs.'
    : 'Each photo opens to crop before it uploads, and is resized in your browser so it goes up quickly.';
  wrap.innerHTML = ed.images.map((im, i) => `
    <div class="shop-photo">
      <img src="${esc(im.thumb || im.url)}" alt="" />
      <div class="shop-photo-acts">
        ${i ? `<button type="button" class="btn-ghost" data-photo-cover="${i}">Make cover</button>` : '<span class="shop-photo-cover">Cover</span>'}
        <button type="button" class="btn-ghost" data-photo-remove="${i}">Remove</button>
      </div>
    </div>`).join('') || '<p style="font-size:13px;color:var(--gray-light)">No photographs yet.</p>';
}

PF('pPhotos')?.addEventListener('click', async (e) => {
  const ed = state.shop.editing;
  if (!ed || !ed.id) return;
  const cover = e.target.closest('[data-photo-cover]');
  const remove = e.target.closest('[data-photo-remove]');
  if (!cover && !remove) return;
  const i = Number((cover || remove).dataset[cover ? 'photoCover' : 'photoRemove']);
  const next = ed.images.slice();
  if (cover) next.unshift(next.splice(i, 1)[0]);
  if (remove) next.splice(i, 1);
  try {
    // The server keeps only photographs the product already has, in this order.
    await api('PATCH', `/admin/shop/products/${ed.id}`, { images: next.map((x) => ({ url: x.url })) });
    ed.images = next;
    renderProductPhotos();
    loadShopProducts();
  } catch (err) { productAlert(err.message); }
});

/* COMPRESSED IN THE BROWSER. A phone photo is often 4 to 8MB and the CDN
   serves it at 1600px at most; shrinking it here first means seconds, not a
   minute, on a mobile connection. If anything about it fails, the original
   goes up instead: the image pipeline never blocks a save. */
function compressImage(file, maxEdge = 1600, quality = 0.85) {
  return new Promise((resolve) => {
    try {
      if (!/^image\/(jpeg|png|webp)$/.test(file.type)) return resolve(file);
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => {
        try {
          const scale = Math.min(1, maxEdge / Math.max(img.width, img.height));
          const w = Math.round(img.width * scale);
          const h = Math.round(img.height * scale);
          const c = document.createElement('canvas');
          c.width = w; c.height = h;
          c.getContext('2d').drawImage(img, 0, 0, w, h);
          URL.revokeObjectURL(url);
          c.toBlob((blob) => {
            if (!blob || blob.size >= file.size) return resolve(file);
            resolve(new File([blob], file.name.replace(/\.\w+$/, '') + '.jpg', { type: 'image/jpeg' }));
          }, 'image/jpeg', quality);
        } catch (e) { resolve(file); }
      };
      img.onerror = () => { URL.revokeObjectURL(url); resolve(file); };
      img.src = url;
    } catch (e) { resolve(file); }
  });
}

/* ── CROP BEFORE IT GOES UP, the way X does ───────────────────────────────
   Each chosen photo opens in a cropper: a frame of the chosen shape over the
   photo, which is dragged to place and pinched, scrolled or slid to zoom.
   Square is the default because that is the store's tile. What leaves the
   browser is the framed part only, at most 1600px on its long edge.
   The store ALSO frames every photo on the product when it shows it
   (Cloudinary g_auto, account-page.js shopImg and the app's sizedPhoto), so
   a photo uploaded as it is still arrives centred on the product. This is
   for when the admin wants to choose the framing themselves. */
const CROP_ASPECTS = [
  { key: '1', label: 'Square', ratio: 1 },
  { key: '4/3', label: 'Wide', ratio: 4 / 3 },
  { key: 'orig', label: 'Original', ratio: 0 },
];
const CROP_MAX_EDGE = 1600;
const CROP_MAX_ZOOM = 4;

function cropModal() {
  let el = document.getElementById('cropModal');
  if (el) return el;
  el = document.createElement('div');
  el.className = 'modal-overlay crop-overlay';
  el.id = 'cropModal';
  el.setAttribute('role', 'dialog');
  el.setAttribute('aria-modal', 'true');
  el.setAttribute('aria-labelledby', 'cropTitle');
  el.innerHTML = `
    <div class="crop-sheet">
      <div class="crop-head">
        <button type="button" class="crop-x" data-crop="cancel" aria-label="Cancel">&times;</button>
        <h3 id="cropTitle">Crop photo</h3>
        <button type="button" class="crop-apply" data-crop="apply">Apply</button>
      </div>
      <div class="crop-stage" id="cropStage" tabindex="0" aria-label="Drag to move the photo. Arrow keys move it, plus and minus zoom.">
        <img id="cropImg" alt="" draggable="false" />
        <div class="crop-frame" id="cropFrame"><i></i><i></i><i></i><i></i></div>
      </div>
      <div class="crop-tools">
        <div class="crop-aspects" role="radiogroup" aria-label="Shape">
          ${CROP_ASPECTS.map((a) => `<button type="button" role="radio" data-aspect="${a.key}">${a.label}</button>`).join('')}
        </div>
        <label class="crop-zoom">
          <span aria-hidden="true">&minus;</span>
          <input type="range" id="cropZoom" min="1" max="${CROP_MAX_ZOOM}" step="0.01" value="1" aria-label="Zoom" />
          <span aria-hidden="true">+</span>
        </label>
        <p class="crop-hint">Drag to frame the product. The store also centres each photo on the product by itself.</p>
      </div>
    </div>`;
  document.body.appendChild(el);
  return el;
}

/** Opens the cropper on one file. Resolves with the framed photo as a File,
    `null` to stop (Cancel), or the original file if the browser cannot draw
    it (an iPhone HEIC in some browsers): it then goes up as it was. */
function cropPhoto(file, n, of) {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const probe = new Image();
    probe.onerror = () => { URL.revokeObjectURL(url); resolve(file); };
    probe.onload = () => run(probe.naturalWidth, probe.naturalHeight);
    probe.src = url;

    function run(iw, ih) {
      const modal = cropModal();
      const stage = modal.querySelector('#cropStage');
      const img = modal.querySelector('#cropImg');
      const frame = modal.querySelector('#cropFrame');
      const zoomIn = modal.querySelector('#cropZoom');
      modal.querySelector('#cropTitle').textContent = of > 1 ? `Crop photo ${n} of ${of}` : 'Crop photo';
      img.src = url;

      // View state: the frame (stage px), the zoom, and the photo's centre
      // offset from the frame's centre (stage px).
      let aspect = CROP_ASPECTS[0];
      let fw = 0; let fh = 0; let fx = 0; let fy = 0;
      let zoom = 1; let ox = 0; let oy = 0;
      const base = () => Math.max(fw / iw, fh / ih); // the photo just covers the frame
      const scale = () => base() * zoom;

      function clamp() {
        const s = scale();
        const mx = Math.max(0, (iw * s - fw) / 2);
        const my = Math.max(0, (ih * s - fh) / 2);
        ox = Math.min(mx, Math.max(-mx, ox));
        oy = Math.min(my, Math.max(-my, oy));
      }
      function layoutFrame() {
        const sw = stage.clientWidth; const sh = stage.clientHeight;
        const pad = 20;
        const r = aspect.ratio || iw / ih;
        fw = Math.min(sw - pad * 2, (sh - pad * 2) * r);
        fh = fw / r;
        fx = (sw - fw) / 2; fy = (sh - fh) / 2;
        Object.assign(frame.style, { left: `${fx}px`, top: `${fy}px`, width: `${fw}px`, height: `${fh}px` });
        modal.querySelectorAll('[data-aspect]').forEach((b) => {
          const on = b.dataset.aspect === aspect.key;
          b.classList.toggle('is-on', on);
          b.setAttribute('aria-checked', on ? 'true' : 'false');
        });
      }
      function paint() {
        clamp();
        const s = scale();
        const w = iw * s; const h = ih * s;
        Object.assign(img.style, {
          width: `${w}px`, height: `${h}px`,
          left: `${fx + fw / 2 - w / 2 + ox}px`, top: `${fy + fh / 2 - h / 2 + oy}px`,
        });
        zoomIn.value = String(zoom);
      }
      function setZoom(z, cx, cy) {
        // Zoom about a point (the pinch or the pointer), so it stays put.
        const before = scale();
        zoom = Math.min(CROP_MAX_ZOOM, Math.max(1, z));
        const k = scale() / before;
        const px = (cx === undefined ? fx + fw / 2 : cx) - (fx + fw / 2);
        const py = (cy === undefined ? fy + fh / 2 : cy) - (fy + fh / 2);
        ox = px - (px - ox) * k;
        oy = py - (py - oy) * k;
        paint();
      }

      // Drag with one finger or the mouse, pinch with two.
      const pts = new Map();
      let pinch = null;
      const local = (e) => { const r = stage.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
      function down(e) {
        stage.setPointerCapture(e.pointerId);
        pts.set(e.pointerId, local(e));
        if (pts.size === 2) {
          const [a, b] = [...pts.values()];
          pinch = { d: Math.hypot(a.x - b.x, a.y - b.y), z: zoom };
        }
      }
      function move(e) {
        if (!pts.has(e.pointerId)) return;
        const prev = pts.get(e.pointerId);
        const now = local(e);
        pts.set(e.pointerId, now);
        if (pts.size >= 2 && pinch) {
          const [a, b] = [...pts.values()];
          setZoom(pinch.z * (Math.hypot(a.x - b.x, a.y - b.y) / Math.max(1, pinch.d)), (a.x + b.x) / 2, (a.y + b.y) / 2);
        } else if (pts.size === 1) {
          ox += now.x - prev.x; oy += now.y - prev.y;
          paint();
        }
      }
      function up(e) { pts.delete(e.pointerId); if (pts.size < 2) pinch = null; }
      function wheel(e) {
        e.preventDefault();
        const p = local(e);
        setZoom(zoom * Math.exp(-e.deltaY / 400), p.x, p.y);
      }
      function key(e) {
        // Only the cropper closes: the product form under it stays open.
        if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); finish(null); return; }
        if (e.key === 'Enter' && e.target.tagName !== 'BUTTON') { e.preventDefault(); finish(output()); return; }
        if (e.target !== stage) return;
        const step = e.shiftKey ? 40 : 10;
        const moves = { ArrowLeft: [step, 0], ArrowRight: [-step, 0], ArrowUp: [0, step], ArrowDown: [0, -step] };
        if (moves[e.key]) { e.preventDefault(); ox += moves[e.key][0]; oy += moves[e.key][1]; paint(); }
        if (e.key === '+' || e.key === '=') { e.preventDefault(); setZoom(zoom * 1.1); }
        if (e.key === '-') { e.preventDefault(); setZoom(zoom / 1.1); }
      }
      function click(e) {
        const a = e.target.closest('[data-aspect]');
        if (a) {
          aspect = CROP_ASPECTS.find((x) => x.key === a.dataset.aspect) || aspect;
          zoom = 1; ox = 0; oy = 0;
          layoutFrame(); paint();
          return;
        }
        const act = e.target.closest('[data-crop]');
        if (act) finish(act.dataset.crop === 'apply' ? output() : null);
      }
      const onZoom = () => setZoom(Number(zoomIn.value));
      const onResize = () => { layoutFrame(); paint(); };

      /** The framed part, drawn at up to CROP_MAX_EDGE. PNG stays PNG so a
          cut-out product keeps its clear background; everything else is JPEG. */
      function output() {
        const s = scale();
        const w = iw * s; const h = ih * s;
        const left = fx + fw / 2 - w / 2 + ox;
        const top = fy + fh / 2 - h / 2 + oy;
        const sx = Math.max(0, (fx - left) / s);
        const sy = Math.max(0, (fy - top) / s);
        const sWidth = Math.min(iw - sx, fw / s);
        const sHeight = Math.min(ih - sy, fh / s);
        const k = Math.min(1, CROP_MAX_EDGE / Math.max(sWidth, sHeight));
        const c = document.createElement('canvas');
        c.width = Math.max(1, Math.round(sWidth * k));
        c.height = Math.max(1, Math.round(sHeight * k));
        const g = c.getContext('2d');
        g.imageSmoothingQuality = 'high';
        g.drawImage(probe, sx, sy, sWidth, sHeight, 0, 0, c.width, c.height);
        const png = file.type === 'image/png';
        return new Promise((done) => c.toBlob((blob) => {
          if (!blob) return done(file);
          const name = file.name.replace(/\.\w+$/, '') + (png ? '.png' : '.jpg');
          done(new File([blob], name, { type: png ? 'image/png' : 'image/jpeg' }));
        }, png ? 'image/png' : 'image/jpeg', 0.88));
      }

      function finish(result) {
        stage.removeEventListener('pointerdown', down);
        stage.removeEventListener('pointermove', move);
        stage.removeEventListener('pointerup', up);
        stage.removeEventListener('pointercancel', up);
        stage.removeEventListener('wheel', wheel);
        modal.removeEventListener('keydown', key);
        modal.removeEventListener('click', click);
        zoomIn.removeEventListener('input', onZoom);
        window.removeEventListener('resize', onResize);
        modal.classList.remove('open');
        Promise.resolve(result).then((r) => { URL.revokeObjectURL(url); resolve(r); });
      }

      stage.addEventListener('pointerdown', down);
      stage.addEventListener('pointermove', move);
      stage.addEventListener('pointerup', up);
      stage.addEventListener('pointercancel', up);
      stage.addEventListener('wheel', wheel, { passive: false });
      modal.addEventListener('keydown', key);
      modal.addEventListener('click', click);
      zoomIn.addEventListener('input', onZoom);
      window.addEventListener('resize', onResize);
      modal.classList.add('open');
      layoutFrame(); paint();
      stage.focus({ preventScroll: true });
    }
  });
}

PF('pPhotoInput')?.addEventListener('change', async (e) => {
  const ed = state.shop.editing;
  const input = e.target;
  const files = Array.from(input.files || []).slice(0, Math.max(0, 8 - ((ed && ed.images.length) || 0)));
  input.value = '';
  if (!ed || !ed.id || !files.length) return;
  input.disabled = true;
  try {
    // Cropped one at a time, in the order chosen. Cancel stops there: the
    // ones already framed still go up, the rest do not.
    const framed = [];
    for (let i = 0; i < files.length; i += 1) {
      const f = await cropPhoto(files[i], i + 1, files.length);
      if (!f) break;
      // A framed photo is already sized; one the browser could not draw
      // goes through the old shrink, which hands it back as it was.
      framed.push(f === files[i] ? await compressImage(f) : f);
    }
    if (!framed.length) return;
    // Uploaded one after another so they keep the order chosen.
    const ready = framed;
    for (let i = 0; i < ready.length; i += 1) {
      PF('pPhotoNote').textContent = `Uploading ${i + 1} of ${ready.length}…`;
      const fd = new FormData();
      fd.append('photo', ready[i]);
      const r = await apiUpload(`/admin/shop/products/${ed.id}/photos`, fd);
      ed.images = (r.data && r.data.images) || ed.images;
      renderProductPhotos();
    }
    toast('Photographs added.');
    loadShopProducts();
  } catch (err) {
    productAlert(err.message);
  } finally {
    renderProductPhotos();
  }
});

function readProductForm() {
  const num = (id) => (PF(id).value === '' ? null : Math.floor(Number(PF(id).value)));
  const specs = PF('pSpecs').value.split('\n').map((l) => l.trim()).filter(Boolean).map((l) => {
    const at = l.indexOf(':');
    return at > 0 ? { label: l.slice(0, at).trim(), value: l.slice(at + 1).trim() } : { label: l, value: '' };
  });
  return {
    name: PF('pName').value.trim(),
    slug: PF('pSlug').value.trim().toLowerCase(),
    tagline: PF('pTagline').value.trim(),
    priceNaira: num('pPrice') || 0,
    compareAtNaira: num('pCompare'),
    deliveryFeeNaira: num('pDelivery') || 0,
    deliveryNote: PF('pDeliveryNote').value.trim(),
    warranty: PF('pWarranty').value.trim(),
    stock: num('pStock'),
    maxPerOrder: num('pMax') || 5,
    sortOrder: num('pSort') || 0,
    description: PF('pDesc').value.trim(),
    highlights: PF('pHighlights').value.split('\n').map((l) => l.trim()).filter(Boolean).slice(0, 8),
    specs: specs.slice(0, 24),
    active: PF('pActive').checked,
    promo: {
      on: PF('pPromoOn').checked,
      label: PF('pPromoLabel').value,
      headline: PF('pPromoHeadline').value.trim(),
    },
  };
}

/* ONE SAVE AT A TIME. On a slow connection a save takes seconds, and a second
   press would make a second product; the button is disabled until it lands. */
PF('saveProductBtn')?.addEventListener('click', async () => {
  const btn = PF('saveProductBtn');
  if (btn.disabled) return;
  const ed = state.shop.editing;
  const body = readProductForm();
  if (!body.name || !body.slug) { productAlert('A product needs a name and a web address.'); return; }
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(body.slug)) { productAlert('The web address is lower-case words joined by hyphens.'); return; }
  if (body.active && !(body.priceNaira > 0)) { productAlert('Set a price before putting it on sale.'); return; }
  btn.disabled = true; btn.classList.add('loading');
  try {
    if (ed && ed.id) {
      await api('PATCH', `/admin/shop/products/${ed.id}`, body);
      closeModal('productModal');
      toast('Product saved.');
    } else {
      const r = await api('POST', '/admin/shop/products', body);
      // Straight on to the photographs, which need the product to exist.
      state.shop.editing = { id: String(r.data._id || r.data.id), images: [] };
      PF('productModalTitle').textContent = body.name;
      renderProductPhotos();
      toast('Product created. Add its photographs.');
    }
    loadShopProducts();
  } catch (err) {
    productAlert(err.message);
  } finally {
    btn.disabled = false; btn.classList.remove('loading');
  }
});

/* ── Orders ──────────────────────────────────────────────────── */
async function loadShopOrders() {
  const wrap = document.getElementById('shopOrdersWrap');
  if (!wrap) return;
  const status = (document.getElementById('shopOrderFilter') || {}).value || '';
  try {
    const r = await api('GET', '/admin/shop/orders' + (status ? '?status=' + encodeURIComponent(status) : ''));
    state.shop.orders = r.data || [];
    const toPack = state.shop.orders.filter((o) => o.status === 'paid').length;
    const badge = document.getElementById('shopNavBadge');
    if (badge && !status) { badge.style.display = toPack ? '' : 'none'; badge.textContent = toPack; }
    if (!state.shop.orders.length) {
      wrap.innerHTML = '<p class="empty-state">No orders here.</p>';
      return;
    }
    wrap.innerHTML = `
    <table class="data-table">
      <thead><tr><th>Order</th><th>Client</th><th>Items</th><th>Total</th><th>Status</th><th></th></tr></thead>
      <tbody>${state.shop.orders.map((o) => {
        const w = SHOP_WORDS[o.status] || [o.status, 'badge-draft'];
        return `
        <tr>
          <td><strong>${esc(o.number)}</strong><div style="font-size:12px;color:var(--gray-light)">${esc(fmtTime(o.createdAt))}</div>
            ${o.needsAttention ? `<div style="font-size:12px;color:#b91c1c;font-weight:700;margin-top:4px">${esc(o.needsAttention)}</div>` : ''}</td>
          <td>${esc((o.client && o.client.name) || (o.delivery && o.delivery.name) || '')}</td>
          <td>${esc(o.items.map((l) => `${l.name} x ${l.qty}`).join(', '))}</td>
          <td><strong>${esc(naira0(o.totalNaira))}</strong></td>
          <td><span class="badge ${w[1]}">${esc(w[0])}</span></td>
          <td><button class="btn-ghost" onclick="openShopOrder('${esc(o.number)}')">Open</button></td>
        </tr>`;
      }).join('')}
      </tbody>
    </table>`;
    wrapTables();
  } catch (err) {
    wrap.innerHTML = `<p class="empty-state">${esc(err.message)}</p>`;
  }
}
document.getElementById('shopOrderFilter')?.addEventListener('change', loadShopOrders);
closeModalOn('shopOrderModal', ['closeShopOrderModal']);

window.openShopOrder = (number) => {
  const o = state.shop.orders.find((x) => x.number === number);
  if (!o) return;
  const d = o.delivery || {};
  const w = SHOP_WORDS[o.status] || [o.status, 'badge-draft'];
  const next = SHOP_NEXT[o.status] || [];
  const canCancel = ['pending_payment', 'paid', 'processing'].includes(o.status);
  document.getElementById('shopOrderTitle').textContent = `Order ${o.number}`;
  document.getElementById('shopOrderBody').innerHTML = `
    ${o.needsAttention ? `<div class="inline-alert show error">${esc(o.needsAttention)}</div>` : ''}
    <p><span class="badge ${w[1]}">${esc(w[0])}</span>
      <span style="margin-left:8px;font-size:13px;color:var(--gray)">${o.payment && o.payment.status === 'paid'
        ? esc(`Paid ${o.payment.channel === 'ebupay' ? 'from EBUPAY' : 'through Paystack'}${o.payment.paidAt ? ' on ' + fmtTime(o.payment.paidAt) : ''}`)
        : 'Not paid'}</span></p>
    <table class="data-table" style="margin-top:12px">
      <tbody>${o.items.map((l) => `<tr><td>${esc(l.name)} x ${esc(String(l.qty))}</td><td style="text-align:right">${esc(naira0(l.lineNaira))}</td></tr>`).join('')}
        <tr><td>Delivery</td><td style="text-align:right">${o.deliveryNaira ? esc(naira0(o.deliveryNaira)) : 'Free'}</td></tr>
        <tr><td><strong>Total</strong></td><td style="text-align:right"><strong>${esc(naira0(o.totalNaira))}</strong></td></tr>
      </tbody>
    </table>
    <h4 style="margin:18px 0 6px">Deliver to</h4>
    <p style="font-size:14px;line-height:1.6">${esc(d.name)}<br>${esc(d.phone)}<br>${esc(d.address)}, ${esc(d.state)}
      ${d.notes ? `<br><em>${esc(d.notes)}</em>` : ''}</p>
    ${o.client ? `<p style="font-size:13px;color:var(--gray)">Account: ${esc(o.client.name || '')} ${esc(o.client.email || '')} ${esc(o.client.phone || '')}</p>` : ''}
    <h4 style="margin:18px 0 6px">History</h4>
    <ul style="font-size:13px;line-height:1.7;padding-left:18px">${(o.history || []).map((h) =>
      `<li>${esc((SHOP_WORDS[h.status] || [h.status])[0])}, ${esc(fmtTime(h.at))}${h.by ? ' by ' + esc(h.by) : ''}${h.note ? ': ' + esc(h.note) : ''}</li>`).join('')}</ul>
    ${o.status === 'processing' ? `
      <div class="form-group" style="margin-top:14px"><label>Courier and tracking (shown to the client)</label>
        <input type="text" id="shopTrackNote" maxlength="200" placeholder="With GIG Logistics, tracking 77201945" /></div>` : ''}
    <div style="display:flex;gap:10px;flex-wrap:wrap;margin-top:16px">
      ${next.map(([to, label]) => `<button class="btn btn-primary btn-sm" data-shop-move="${esc(to)}" data-shop-order="${esc(o.number)}">${esc(label)}</button>`).join('')}
      ${canCancel ? `<button class="btn btn-danger btn-sm${offClass()}" ${offAttr()} data-shop-move="cancelled" data-shop-order="${esc(o.number)}">Cancel order</button>` : ''}
    </div>`;
  document.getElementById('shopOrderModal').classList.add('open');
};

document.getElementById('shopOrderBody')?.addEventListener('click', (e) => {
  const b = e.target.closest('[data-shop-move]');
  if (!b || b.disabled) return;
  const to = b.dataset.shopMove;
  const number = b.dataset.shopOrder;
  const o = state.shop.orders.find((x) => x.number === number) || {};
  const run = async () => {
    const noteEl = document.getElementById('shopTrackNote');
    const note = to === 'shipped' && noteEl ? noteEl.value.trim() : '';
    b.disabled = true;
    try {
      await api('PATCH', `/admin/shop/orders/${encodeURIComponent(number)}`, { status: to, note });
      closeModal('shopOrderModal');
      toast(to === 'cancelled' ? 'Order cancelled.' : 'Order updated. The client has been told.');
      loadShopOrders();
    } catch (err) {
      toast(err.message, 'error');
      b.disabled = false;
    }
  };
  if (to === 'cancelled') {
    if (!requireAdmin()) return;
    openConfirm('Cancel this order?',
      o.payment && o.payment.status === 'paid'
        ? `${number} is PAID. Cancelling returns its stock, and the client's money must be refunded by hand.`
        : `${number} has not been paid. Cancelling returns its stock.`,
      run, { confirmText: 'Cancel order' });
    return;
  }
  run();
});

// ═══════════════════════════════════════════════════════════════
// EBUTECH SUPPORT: the inbox, help articles and support accounts
// ═══════════════════════════════════════════════════════════════
//
// Three panes on a desktop (the queue, the conversation, what we know about
// the customer), one at a time on a phone. Polled, like EBUCHAT: the queue
// every 15 seconds and the open conversation every 5, only while this tab is
// showing and the page is visible.
//
// What a role may do is decided by the server (controllers/
// adminSupportController.js); the interface only hides what would be refused.

const SUP_VIEWS = [
  ['needs', 'Needs a person'], ['mine', 'Mine'], ['unassigned', 'Unassigned'],
  ['ai', 'Assistant'], ['resolved', 'Resolved'],
];
const SUP_REASON = {
  safety: 'Safety', fraud: 'Possible fraud', refund: 'Refund', payment_problem: 'Payment problem',
  complaint: 'Complaint', account_access: 'Account access', asked_for_person: 'Asked for a person',
  pin_reset: 'Forgotten PIN: check it is them, then Send login',
  no_answer: 'No answer found', long_conversation: 'Long conversation', needs_check: 'Needs a check', other: 'Needs a person',
};
const SUP_TOPIC = { booking: 'Booking', payment: 'Payment', shop: 'Shop order', account: 'Account', safety: 'Safety', jobs: 'Jobs', earnings: 'Earnings', other: 'General' };
const SUP_HANDLER = { ai: 'Assistant answering', queue: 'Waiting for a person', agent: 'With the team' };
const SUP_CATS = { orders: 'Orders and delivery', payments: 'Payments and EBUPAY', bookings: 'Bookings and services', account: 'Account and security', safety: 'Safety', jobs: 'Jobs (professionals)', earnings: 'Earnings (professionals)' };
const SUP_ENGINE = { faq: 'Built-in assistant (free)', groq: 'AI assistant: Groq', claude: 'AI assistant: Claude' };

state.sup = { section: 'inbox', view: 'needs', q: '', list: [], openId: null, open: null, stats: null, agents: [], articles: null, team: null, timers: [] };

function supAgo(iso) {
  if (!iso) return '';
  const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 60) return 'now';
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  return new Date(iso).toLocaleDateString('en-NG', { day: 'numeric', month: 'short' });
}
function supClock(iso) {
  return iso ? new Date(iso).toLocaleString('en-NG', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '';
}
function supBadge(n) {
  const b = document.getElementById('supportNavBadge');
  if (!b) return;
  b.textContent = n > 99 ? '99+' : String(n);
  b.style.display = n > 0 ? '' : 'none';
}
async function loadSupportBadge() {
  try {
    const r = await api('GET', '/admin/support/stats');
    state.sup.stats = r.data;
    supBadge(r.data.needs || 0);
  } catch { /* the badge is a convenience */ }
}

function supStopPolling() { state.sup.timers.forEach(clearInterval); state.sup.timers = []; }
function supLive() { return state.activeTab === 'support' && !document.hidden; }

async function loadSupport() {
  supStopPolling();
  document.querySelectorAll('[data-sup-admin-only]').forEach((el) => { el.hidden = !isMainAdmin(); });
  supShowSection(state.sup.section);
  try {
    if (!state.sup.agents.length) {
      const a = await api('GET', '/admin/support/agents');
      state.sup.agents = a.data.agents;
    }
  } catch { /* assignment just shows fewer names */ }
  await Promise.all([supLoadStats(), supLoadList()]);
  if (state.sup.openId) supOpen(state.sup.openId, { quiet: true });
  state.sup.timers.push(setInterval(() => { if (supLive() && state.sup.section === 'inbox') { supLoadStats(); supLoadList(true); } }, 15000));
  state.sup.timers.push(setInterval(() => { if (supLive() && state.sup.openId) supOpen(state.sup.openId, { quiet: true }); }, 5000));
}
window.loadSupport = loadSupport;

function supShowSection(name) {
  state.sup.section = name;
  document.querySelectorAll('[data-sup-section]').forEach((b) => b.classList.toggle('is-on', b.dataset.supSection === name));
  document.getElementById('supInbox').hidden = name !== 'inbox';
  document.getElementById('supArticles').hidden = name !== 'articles';
  document.getElementById('supTeam').hidden = name !== 'team';
  if (name === 'articles') supLoadArticles();
  if (name === 'team') supLoadTeam();
}

async function supLoadStats() {
  try {
    const r = await api('GET', '/admin/support/stats');
    state.sup.stats = r.data;
    supBadge(r.data.needs || 0);
    const st = r.data;
    const inHours = st.hours && st.hours.open;
    document.getElementById('supStatus').innerHTML =
      `<span class="sup-pill sup-pill-engine${st.assistant === 'faq' ? '' : ' is-ai'}">${esc(SUP_ENGINE[st.assistant] || st.assistant)}</span>`
      + `<span class="sup-pill ${inHours ? 'is-in' : ''}" title="${esc((st.hours && st.hours.window) || '')}"><i class="sup-live-dot"></i><span>${inHours ? 'Team hours' : 'Out of hours'}<span class="sup-pill-more"> · ${esc((st.hours && st.hours.window) || '')}</span></span></span>`;
    const counts = { needs: st.needs, mine: st.mine, unassigned: st.unassigned, ai: st.ai };
    document.getElementById('supViews').innerHTML = SUP_VIEWS.map(([k, label]) =>
      `<button type="button" role="tab" aria-selected="${state.sup.view === k}" class="sup-view${state.sup.view === k ? ' is-on' : ''}" data-sup-view="${k}">${k === 'needs' && st.urgent ? '<i class="sup-urgent-dot" title="Urgent"></i>' : ''}${esc(label)}${counts[k] ? `<b>${counts[k]}</b>` : ''}</button>`).join('');
  } catch (e) { /* the list still loads */ }
}

async function supLoadList(quiet) {
  const box = document.getElementById('supList');
  try {
    const qs = `view=${encodeURIComponent(state.sup.view)}${state.sup.q ? `&q=${encodeURIComponent(state.sup.q)}` : ''}`;
    const r = await api('GET', `/admin/support/conversations?${qs}`);
    state.sup.list = r.data.conversations;
    supRenderList();
  } catch (e) {
    if (!quiet) box.innerHTML = `<div class="empty-state">Could not load conversations. ${esc(e.message)}</div>`;
  }
}

function supRenderList() {
  const box = document.getElementById('supList');
  const rows = state.sup.list;
  if (!rows.length) {
    const words = { needs: 'Nobody is waiting for a person.', mine: 'Nothing assigned to you.', unassigned: 'Every open conversation has an owner.', ai: 'The assistant is not answering anyone right now.', resolved: 'Nothing resolved yet.' };
    box.innerHTML = `<div class="sup-list-empty">${esc(state.sup.q ? 'No conversation matches that search.' : words[state.sup.view] || 'Nothing here.')}</div>`;
    return;
  }
  box.innerHTML = rows.map((c) => {
    const reason = c.escalation && c.escalation.reason ? SUP_REASON[c.escalation.reason] || c.escalation.reason : null;
    const who = c.customer.kind === 'worker' ? 'Professional' : 'Client';
    const name = c.customer.name || who;
    return `<button type="button" class="sup-row${String(c.id) === String(state.sup.openId) ? ' is-open' : ''}${c.unread ? ' is-unread' : ''}" data-sup-open="${esc(c.id)}">
      <span class="sup-avatar is-sm" aria-hidden="true">${esc(name.trim().charAt(0).toUpperCase() || '?')}</span>
      <span class="sup-row-body">
      <span class="sup-row-top"><span class="sup-prio is-${esc(c.priority)}" aria-label="${esc(c.priority)} priority"></span><span class="sup-row-name">${esc(name)}</span><span class="sup-row-time">${esc(supAgo(c.lastMessageAt))}</span>${c.unread ? `<span class="sup-unread">${c.unread}</span>` : ''}</span>
      <span class="sup-row-prev">${c.lastFrom === 'agent' ? 'You: ' : c.lastFrom === 'ai' ? 'Assistant: ' : ''}${esc(c.lastPreview || '')}</span>
      <span class="sup-row-tags"><span class="sup-tag">${esc(who)}</span>${c.context ? `<span class="sup-tag">${esc(c.context.ref)}</span>` : `<span class="sup-tag">${esc(SUP_TOPIC[c.topic] || c.topic)}</span>`}${reason && c.handler !== 'ai' ? `<span class="sup-tag is-reason">${esc(reason)}</span>` : ''}${c.assignedName && c.handler === 'agent' ? `<span class="sup-tag">${esc(c.assignedName.split(' ')[0])}</span>` : ''}</span>
      </span>
    </button>`;
  }).join('');
}

async function supOpen(id, { quiet } = {}) {
  const grid = document.getElementById('supGrid');
  const firstOpen = String(state.sup.openId) !== String(id);
  state.sup.openId = id;
  grid.classList.add('is-open');
  if (firstOpen && !quiet) document.getElementById('supThread').innerHTML = '<div class="loading-overlay"><div class="big-spinner"></div><span>Loading…</span></div>';
  try {
    const r = await api('GET', `/admin/support/conversations/${encodeURIComponent(id)}`);
    const sig = JSON.stringify([r.data.messages.length, r.data.notes.length, r.data.conversation.handler, r.data.conversation.status, r.data.conversation.priority, r.data.conversation.assignedTo]);
    if (quiet && !firstOpen && sig === state.sup.lastSig) return;
    state.sup.lastSig = sig;
    state.sup.open = r.data;
    supRenderThread(firstOpen);
    supRenderSide();
    const row = state.sup.list.find((c) => String(c.id) === String(id));
    if (row) { row.unread = 0; supRenderList(); }
  } catch (e) {
    if (!quiet) document.getElementById('supThread').innerHTML = `<div class="sup-empty"><strong>Could not open it</strong><span>${esc(e.message)}</span></div>`;
  }
}

function supMessageHtml(m) {
  const mine = m.from === 'agent';
  const label = m.from === 'customer' ? '' : m.from === 'ai' ? `EBUTECH Assistant${m.via && m.via !== 'faq' && m.via !== 'rules' ? ` (${esc(m.via)})` : ''}` : esc(m.name || 'Team');
  const arts = (m.articles || []).map((a) => `<div class="sup-art"><b>${esc(a.question)}</b><span>${esc(a.answer)}</span></div>`).join('');
  const chips = (m.actions || []).length ? `<div class="sup-chips">${m.actions.map((x) => `<span>${esc(x)}</span>`).join('')}</div>` : '';
  return `<div class="sup-msg is-${esc(m.from)}${mine ? ' is-mine' : ''}">
    ${label ? `<span class="sup-msg-who">${label}</span>` : ''}
    <div class="sup-bubble">${esc(m.body || '').replace(/\n/g, '<br>')}${arts}${chips}</div>
    <span class="sup-msg-time">${esc(supClock(m.createdAt))}${m.redacted ? ' · a card number or PIN was removed' : ''}</span>
  </div>`;
}

function supRenderThread(scrollToEnd) {
  const d = state.sup.open;
  const c = d.conversation;
  const who = c.customer.kind === 'worker' ? 'Professional' : 'Client';
  const reason = c.escalation && c.escalation.reason ? SUP_REASON[c.escalation.reason] || c.escalation.reason : null;
  const agents = state.sup.agents.map((a) => `<option value="${esc(a.id)}"${String(a.id) === String(c.assignedTo) ? ' selected' : ''}>${esc(a.name)}</option>`).join('');
  const open = c.status === 'open';
  const box = document.getElementById('supThread');
  const draft = (document.getElementById('supReply') || {}).value || '';
  const name = c.customer.name || who;
  box.innerHTML = `
    <header class="sup-thread-head">
      <button type="button" class="sup-back" data-sup-back aria-label="Back to the list">‹</button>
      <span class="sup-avatar" aria-hidden="true">${esc(name.trim().charAt(0).toUpperCase() || '?')}</span>
      <div class="sup-thread-title">
        <strong>${esc(name)}</strong>
        <span>${esc(who)} · ${esc(SUP_TOPIC[c.topic] || c.topic)}${c.context ? ` · ${esc(c.context.ref)}` : ''}</span>
      </div>
      <span class="sup-state is-${esc(c.handler)}">${esc(open ? SUP_HANDLER[c.handler] : 'Resolved')}</span>
      <button type="button" class="sup-icon-btn" data-sup-details aria-label="Customer details" title="Customer details">
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><rect x="3" y="4" width="18" height="16" rx="3"/><path d="M15 4v16"/></svg>
      </button>
    </header>
    ${reason && c.handler !== 'ai' ? `<div class="sup-reason is-${esc(c.priority)}">${esc(reason)}${c.priority !== 'normal' ? ` · ${esc(c.priority)}` : ''}</div>` : ''}
    <div class="sup-tools">
      <div class="sup-tools-acts">
        ${open && c.handler !== 'agent' ? '<button type="button" class="btn btn-sm btn-primary" data-sup-act="takeover">Take over</button>' : ''}
        ${open && c.handler !== 'ai' ? '<button type="button" class="btn btn-sm btn-outline" data-sup-act="hand-to-ai">Hand to assistant</button>' : ''}
        ${open ? '<button type="button" class="btn btn-sm btn-outline" data-sup-act="resolve">Resolve</button>' : '<button type="button" class="btn btn-sm btn-outline" data-sup-act="reopen">Reopen</button>'}
      </div>
      <div class="sup-tools-meta">
        <label class="sup-select"><span>Priority</span><select data-sup-priority>${['normal', 'high', 'urgent'].map((p) => `<option value="${p}"${c.priority === p ? ' selected' : ''}>${p[0].toUpperCase() + p.slice(1)}</option>`).join('')}</select></label>
        <label class="sup-select"><span>Owner</span><select data-sup-assign><option value="">Nobody</option>${agents}</select></label>
      </div>
    </div>
    <div class="sup-msgs" id="supMsgs">${d.messages.map(supMessageHtml).join('')}</div>
    <form class="sup-compose" id="supCompose">
      <textarea id="supReply" rows="1" maxlength="4000" placeholder="${c.handler === 'ai' ? 'Reply to take over from the assistant' : 'Write a reply'}">${esc(draft)}</textarea>
      <button type="submit" class="btn btn-primary" id="supSend">Send</button>
    </form>`;
  const msgs = document.getElementById('supMsgs');
  if (msgs && scrollToEnd !== false) msgs.scrollTop = msgs.scrollHeight;
}

function supRenderSide() {
  const d = state.sup.open;
  const box = document.getElementById('supSide');
  const ctx = d.context || {};
  const cu = ctx.customer;
  const row = (k, v) => (v ? `<div class="sup-kv"><span>${esc(k)}</span><b>${esc(v)}</b></div>` : '');
  const sum = (s) => `<div class="sup-item"><b>${esc(s.ref)}</b><span>${esc(s.title)}</span><span class="sup-item-st">${esc(s.status)}${s.payment ? ` · ${esc(s.payment)}` : ''}</span></div>`;
  const recent = ctx.recent ? [...(ctx.recent.orders || []), ...(ctx.recent.bookings || [])].slice(0, 6) : [];
  box.innerHTML = `
    <div class="sup-side-head"><strong>Details</strong><button type="button" class="sup-icon-btn" data-sup-details aria-label="Close details">×</button></div>
    <div class="sup-card">
      <h3>${cu && cu.kind === 'worker' ? 'Professional' : 'Client'}</h3>
      ${cu ? row('Name', cu.name) + row('Email', cu.email) + row('Phone', cu.phone) + row('Worker number', cu.workerNumber)
        + row('Member since', cu.memberSince ? fmtDate(cu.memberSince) : '') + row('EBUPAY balance', cu.ebupay) : '<p class="sup-muted">This account no longer exists.</p>'}
    </div>
    ${ctx.linked ? `<div class="sup-card"><h3>About</h3>${sum(ctx.linked)}${ctx.payments ? `<div class="sup-pay">${row('Payment', ctx.payments.status)}${row('Amount', ctx.payments.amount)}${row('Channel', ctx.payments.channel)}${row('Paid', ctx.payments.paidAt ? supClock(ctx.payments.paidAt) : '')}${row('Receipt', ctx.payments.receipt)}${row('Reference', ctx.payments.reference)}</div>` : ''}</div>` : ''}
    ${recent.length ? `<div class="sup-card"><h3>Recent</h3>${recent.map(sum).join('')}</div>` : ''}
    <div class="sup-card">
      <h3>Team notes <small>Only the team sees these</small></h3>
      ${d.notes.map((n) => `<div class="sup-note"><span>${esc(n.body)}</span><small>${esc(n.name || '')} · ${esc(supClock(n.createdAt))}</small></div>`).join('') || '<p class="sup-muted">No notes yet.</p>'}
      <form class="sup-note-form" id="supNoteForm"><textarea id="supNoteText" rows="2" maxlength="2000" placeholder="Add a note for the team"></textarea><button type="submit" class="btn btn-sm btn-outline">Add note</button></form>
    </div>
    <details class="sup-card sup-audit"><summary>History</summary>
      ${d.audit.map((a) => `<div class="sup-audit-row"><span>${esc(a.action.replace(/_/g, ' '))}${a.detail ? `: ${esc(a.detail)}` : ''}</span><small>${esc(a.actor || 'System')} · ${esc(supClock(a.at))}</small></div>`).join('') || '<p class="sup-muted">Nothing yet.</p>'}
    </details>`;
}

async function supAct(path, body, method = 'POST') {
  const id = state.sup.openId;
  if (!id) return;
  try {
    await api(method, `/admin/support/conversations/${encodeURIComponent(id)}${path}`, body);
    state.sup.lastSig = '';
    await Promise.all([supOpen(id, { quiet: true }), supLoadList(true), supLoadStats()]);
  } catch (e) { toast(e.message || 'That did not work', 'error'); }
}

/* ── Help articles ───────────────────────────────────────────── */
async function supLoadArticles() {
  const box = document.getElementById('supArticles');
  box.innerHTML = '<div class="loading-overlay"><div class="big-spinner"></div><span>Loading…</span></div>';
  try {
    const r = await api('GET', '/admin/support/articles');
    state.sup.articles = r.data.articles;
    supRenderArticles();
  } catch (e) { box.innerHTML = `<div class="empty-state">Could not load the articles. ${esc(e.message)}</div>`; }
}

function supRenderArticles(editing) {
  const box = document.getElementById('supArticles');
  const can = isMainAdmin();
  const by = {};
  state.sup.articles.forEach((a) => { (by[a.category] = by[a.category] || []).push(a); });
  box.innerHTML = `
    <div class="panel-card">
      <div class="panel-card-header"><h2>Help articles</h2><div class="toolbar">${can ? '<button type="button" class="btn btn-sm btn-primary" data-sup-art-new>New article</button>' : ''}</div></div>
      <p class="pset-intro">What the Help Center shows on the app, the web account and the main site, and the only knowledge the assistant answers from. Keep each answer to two or three short sentences.${can ? '' : ' Only the main admin can edit them.'}</p>
      ${editing === 'new' ? supArticleForm(null) : ''}
      ${Object.keys(SUP_CATS).filter((k) => by[k]).map((k) => `
        <div class="sup-art-group"><h3>${esc(SUP_CATS[k])}</h3>
          ${by[k].map((a) => (String(editing) === String(a.id) ? supArticleForm(a) : `
            <button type="button" class="sup-art-row${a.published ? '' : ' is-off'}" ${can ? `data-sup-art-edit="${esc(a.id)}"` : 'disabled'}>
              <b>${esc(a.question)}</b><span>${esc(a.answer)}</span>
              <small>${esc((a.audience || []).map((x) => ({ client: 'Clients', worker: 'Professionals', public: 'Main site' }[x])).join(', '))}${a.published ? '' : ' · Hidden'}</small>
            </button>`)).join('')}
        </div>`).join('')}
    </div>`;
}

function supArticleForm(a) {
  const aud = (a && a.audience) || ['client', 'public'];
  return `<form class="sup-art-form" data-sup-art-form="${a ? esc(a.id) : 'new'}">
    <div class="form-group"><label>Question</label><input name="question" maxlength="160" value="${esc(a ? a.question : '')}" required /></div>
    <div class="form-group"><label>Answer</label><textarea name="answer" rows="3" maxlength="1200" required>${esc(a ? a.answer : '')}</textarea></div>
    <div class="form-row">
      <div class="form-group"><label>Category</label><select name="category">${Object.keys(SUP_CATS).map((k) => `<option value="${k}"${a && a.category === k ? ' selected' : ''}>${esc(SUP_CATS[k])}</option>`).join('')}</select></div>
      <div class="form-group"><label>Also matches these words</label><input name="keywords" value="${esc(a ? (a.keywords || []).join(', ') : '')}" placeholder="refund, money back" /></div>
    </div>
    <div class="sup-checks">
      ${[['client', 'Clients'], ['worker', 'Professionals'], ['public', 'Main site']].map(([k, l]) => `<label><input type="checkbox" name="aud" value="${k}"${aud.includes(k) ? ' checked' : ''}> ${l}</label>`).join('')}
      <label><input type="checkbox" name="published"${!a || a.published ? ' checked' : ''}> Published</label>
    </div>
    <div class="sup-form-acts">
      <button type="submit" class="btn btn-sm btn-primary">Save</button>
      <button type="button" class="btn btn-sm btn-outline" data-sup-art-cancel>Cancel</button>
      ${a ? `<button type="button" class="btn btn-sm btn-outline sup-danger" data-sup-art-delete="${esc(a.id)}">Delete</button>` : ''}
    </div>
  </form>`;
}

/* ── Support accounts (main admin) ───────────────────────────── */
async function supLoadTeam() {
  const box = document.getElementById('supTeam');
  if (!isMainAdmin()) { box.innerHTML = '<div class="empty-state">Only the main admin manages support accounts.</div>'; return; }
  try {
    const r = await api('GET', '/admin/support/team');
    state.sup.team = r.data.team;
  } catch (e) { box.innerHTML = `<div class="empty-state">Could not load the team. ${esc(e.message)}</div>`; return; }
  box.innerHTML = `
    <div class="panel-card">
      <div class="panel-card-header"><h2>Support accounts</h2></div>
      <p class="pset-intro">A support account signs in at the admin page and sees the Support tab only: no workers, payments, catalogue or settings for the business. Give them a temporary password; they change it in Settings.</p>
      <div class="sup-team">${state.sup.team.length ? state.sup.team.map((m) => `
        <div class="sup-team-row"><div><b>${esc(m.name)}</b><span>${esc(m.email)}${m.lastLogin ? ` · last in ${esc(fmtDate(m.lastLogin))}` : ' · not signed in yet'}</span></div>
          <button type="button" class="btn btn-sm btn-outline" data-sup-team-toggle="${esc(m.id)}" data-active="${m.active ? '1' : '0'}">${m.active ? 'Switch off' : 'Switch on'}</button></div>`).join('') : '<p class="sup-muted">No support accounts yet.</p>'}</div>
      <form class="sup-team-form" id="supTeamForm">
        <div class="form-row">
          <div class="form-group"><label>Name</label><input name="name" maxlength="80" required /></div>
          <div class="form-group"><label>Email</label><input name="email" type="email" required /></div>
        </div>
        <div class="form-group"><label>Temporary password</label><input name="password" type="text" minlength="12" placeholder="At least 12 characters, letters and numbers" required autocomplete="off" /></div>
        <button type="submit" class="btn btn-primary">Create support account</button>
      </form>
    </div>`;
}

/* ── Events ──────────────────────────────────────────────────── */
document.getElementById('tab-support').addEventListener('click', async (e) => {
  const t = e.target.closest('button, [data-sup-open]');
  if (!t) return;
  if (t.dataset.supSection) return supShowSection(t.dataset.supSection);
  if (t.hasAttribute('data-sup-menu')) {
    document.getElementById('sidebar').classList.add('open');
    document.getElementById('sidebarOverlay').classList.add('open');
    return;
  }
  /* The details column: shown beside the conversation on a wide screen and
     hidden until asked for on a narrow one; this flips whichever applies. */
  if (t.hasAttribute('data-sup-details')) return document.getElementById('supGrid').classList.toggle('side-flip');
  if (t.dataset.supView) {
    state.sup.view = t.dataset.supView;
    supLoadStats();
    return supLoadList();
  }
  if (t.dataset.supOpen) return supOpen(t.dataset.supOpen);
  if (t.hasAttribute('data-sup-back')) {
    document.getElementById('supGrid').classList.remove('is-open', 'side-flip');
    state.sup.openId = null;
    return supRenderList();
  }
  if (t.dataset.supAct) {
    const a = t.dataset.supAct;
    if (a === 'resolve') return supAct('', { status: 'resolved' }, 'PATCH');
    if (a === 'reopen') return supAct('', { status: 'open' }, 'PATCH');
    return supAct(`/${a}`, {});
  }
  if (t.hasAttribute('data-sup-art-new')) return supRenderArticles('new');
  if (t.dataset.supArtEdit) return supRenderArticles(t.dataset.supArtEdit);
  if (t.hasAttribute('data-sup-art-cancel')) return supRenderArticles();
  if (t.dataset.supArtDelete) {
    return openConfirm('Delete this article?', 'It disappears from the Help Center and the assistant stops using it. Unpublishing keeps it for later.', async () => {
      try { await api('DELETE', `/admin/support/articles/${encodeURIComponent(t.dataset.supArtDelete)}`); toast('Article deleted'); supLoadArticles(); } catch (err) { toast(err.message, 'error'); }
    }, { confirmText: 'Delete' });
  }
  if (t.dataset.supTeamToggle) {
    try {
      await api('PATCH', `/admin/support/team/${encodeURIComponent(t.dataset.supTeamToggle)}`, { active: t.dataset.active !== '1' });
      supLoadTeam();
    } catch (err) { toast(err.message, 'error'); }
  }
});

document.getElementById('tab-support').addEventListener('change', (e) => {
  if (e.target.matches('[data-sup-priority]')) supAct('', { priority: e.target.value }, 'PATCH');
  if (e.target.matches('[data-sup-assign]')) supAct('/assign', { admin: e.target.value || null });
});

document.getElementById('tab-support').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = e.target;
  if (f.id === 'supCompose') {
    const ta = document.getElementById('supReply');
    const body = ta.value.trim();
    if (!body) return;
    const btn = document.getElementById('supSend');
    btn.disabled = true;
    try {
      await api('POST', `/admin/support/conversations/${encodeURIComponent(state.sup.openId)}/messages`, { body });
      ta.value = '';
      state.sup.lastSig = '';
      await Promise.all([supOpen(state.sup.openId, { quiet: true }), supLoadList(true), supLoadStats()]);
    } catch (err) { toast(err.message || 'Could not send', 'error'); } finally { btn.disabled = false; }
    return;
  }
  if (f.id === 'supNoteForm') {
    const ta = document.getElementById('supNoteText');
    const body = ta.value.trim();
    if (!body) return;
    try {
      await api('POST', `/admin/support/conversations/${encodeURIComponent(state.sup.openId)}/notes`, { body });
      state.sup.lastSig = '';
      supOpen(state.sup.openId, { quiet: true });
    } catch (err) { toast(err.message, 'error'); }
    return;
  }
  if (f.dataset.supArtForm) {
    const fd = new FormData(f);
    const payload = {
      question: fd.get('question'), answer: fd.get('answer'), category: fd.get('category'),
      keywords: String(fd.get('keywords') || ''), audience: fd.getAll('aud'), published: fd.get('published') === 'on',
    };
    try {
      if (f.dataset.supArtForm === 'new') await api('POST', '/admin/support/articles', payload);
      else await api('PATCH', `/admin/support/articles/${encodeURIComponent(f.dataset.supArtForm)}`, payload);
      toast('Saved');
      supLoadArticles();
    } catch (err) { toast(err.message, 'error'); }
    return;
  }
  if (f.id === 'supTeamForm') {
    const fd = new FormData(f);
    try {
      await api('POST', '/admin/support/team', { name: fd.get('name'), email: fd.get('email'), password: fd.get('password') });
      toast('Support account created');
      state.sup.agents = [];
      supLoadTeam();
    } catch (err) { toast(err.message, 'error'); }
  }
});

let supSearchTimer = null;
document.getElementById('supSearch').addEventListener('input', (e) => {
  clearTimeout(supSearchTimer);
  supSearchTimer = setTimeout(() => { state.sup.q = e.target.value.trim(); supLoadList(); }, 300);
});
// The reply box grows with what is typed, up to its max-height.
document.getElementById('tab-support').addEventListener('input', (e) => {
  if (e.target.id !== 'supReply') return;
  e.target.style.height = 'auto';
  e.target.style.height = `${e.target.scrollHeight + 2}px`;
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && document.getElementById('supGrid').classList.contains('side-flip') && window.innerWidth < 1280) {
    document.getElementById('supGrid').classList.remove('side-flip');
  }
  if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && e.target && e.target.id === 'supReply') {
    document.getElementById('supCompose').requestSubmit();
  }
});

/* THE IIFE DOES NOT END HERE ANY MORE. It used to, and the price grid and
   the worker-request, client-report and refund desks below were written
   after it, at global scope, where api(), toast(), esc() and icon() do not
   exist. The Prices tab threw "toast is not defined" on open and the grid
   never loaded; Approve, Refuse, Answer and Mark refund sent each threw
   before sending anything. Everything in this file shares one scope now,
   and scripts/check-admin-tabs.js opens every tab to keep it that way. */

// ═══════════════════════════════════════════════════════════════════════════
// THE PRICE GRID
// ═══════════════════════════════════════════════════════════════════════════
//
// "Full building wiring" in a two-bedroom flat is an afternoon; in a secondary
// school it is a fortnight. Same words, different job — so a price against the
// service alone is wrong for nearly everybody who reads it, and the grid is
// keyed on the building.
//
// THIS PAGE IS SHAPED AROUND FILLING IT, because a grid nobody can fill is the
// same as not having built it. There are a few hundred cells. So:
//
//   · the whole category arrives in ONE request and renders as a table
//   · a row's band can be set ACROSS every building in one action, which is
//     the common case — a socket costs the same in a shop as in a house
//   · a spreadsheet pastes straight in
//   · the coverage strip says what is still missing, so "start with the top 20
//     services" is a worklist rather than an intention
//
// Writing is main-admin only: a band is a commercial commitment AND it sets the
// ceiling under which a worker can bill a client with nobody approving it, so
// widening a band quietly widens that ceiling.

const pgState = { categories: [], categoryId: null, grid: null, loading: false, types: [] };

function pgNaira(n) {
  return n || n === 0 ? '₦' + Number(n).toLocaleString('en-NG') : '-';
}

async function initPrices() {
  await Promise.all([pgLoadCategories(), pgLoadTypes(), pgLoadCoverage()]);
}

async function pgLoadCategories() {
  try {
    const res = await api('GET', '/admin/services/tree');
    pgState.categories = (res.data || []).map((c) => ({ id: c._id, name: c.name }));
    const sel = document.getElementById('priceCategory');
    if (!sel) return;
    sel.innerHTML = pgState.categories
      .map((c) => `<option value="${esc(c.id)}">${esc(c.name)}</option>`).join('');
    if (!pgState.categoryId && pgState.categories.length) pgState.categoryId = pgState.categories[0].id;
    sel.value = pgState.categoryId || '';
    await pgLoadGrid();
  } catch (err) {
    toast(err.message || 'Could not load the catalogue', 'error');
  }
}

async function pgLoadGrid() {
  const host = document.getElementById('priceGrid');
  if (!host || !pgState.categoryId) return;
  host.innerHTML = '<p class="pg-lead">Loading…</p>';
  try {
    const res = await api('GET', '/admin/price-grid?categoryId=' + encodeURIComponent(pgState.categoryId));
    pgState.grid = res.data;
    pgRenderGrid();
  } catch (err) {
    host.innerHTML = `<p class="pg-lead">${esc(err.message || 'Could not load the grid')}</p>`;
  }
}

function pgRenderGrid() {
  const host = document.getElementById('priceGrid');
  const g = pgState.grid;
  if (!host || !g) return;

  if (!g.rows.length) {
    host.innerHTML = '<p class="pg-lead">No services in this category yet.</p>';
    return;
  }

  /* A CELL IS TWO INPUTS, not a dialog. Opening a modal per cell would be a
     few hundred modals; the whole point of a table is that somebody can work
     across it with a keyboard. */
  const header = '<tr><th class="pg-svc">Service</th>'
    + g.columns.map((c) => `<th>${esc(c.name)}</th>`).join('')
    + '<th class="pg-all">All buildings</th></tr>';

  const rows = g.rows.map((r) => {
    const cells = r.cells.map((c) => {
      const id = `${r.serviceId}|${c.propertyTypeId || 'null'}`;
      return `<td class="pg-cell${c.priced ? ' is-set' : ''}">
        <div class="pg-band">
          <input class="pg-in" data-cell="${esc(id)}" data-k="min" inputmode="numeric"
                 value="${c.priced ? c.min : ''}" placeholder="low" aria-label="Lowest price for ${esc(r.name)} in a ${esc(c.propertyTypeName)}" />
          <input class="pg-in" data-cell="${esc(id)}" data-k="max" inputmode="numeric"
                 value="${c.priced ? c.max : ''}" placeholder="high" aria-label="Highest price for ${esc(r.name)} in a ${esc(c.propertyTypeName)}" />
        </div>
        ${c.priced ? `<span class="pg-typ">${pgNaira(c.typical)}</span>` : ''}
      </td>`;
    }).join('');
    /* The "all buildings" column writes one band to every column in the row.
       Most services are flat across small buildings and only diverge at
       school or factory scale, so this is the gesture an admin makes over and
       over — and typing it twenty times is how a grid stays empty. */
    return `<tr data-svc="${esc(r.serviceId)}">
      <th class="pg-svc">${esc(r.name)}${r.isActive ? '' : ' <span class="pg-off">off</span>'}${r.remote ? ' <span class="pg-rem">remote</span>' : ''}</th>
      ${cells}
      <td class="pg-all">
        <div class="pg-band">
          <input class="pg-in" data-all="${esc(r.serviceId)}" data-k="min" inputmode="numeric" placeholder="low" aria-label="Lowest price for ${esc(r.name)} in every building" />
          <input class="pg-in" data-all="${esc(r.serviceId)}" data-k="max" inputmode="numeric" placeholder="high" aria-label="Highest price for ${esc(r.name)} in every building" />
        </div>
        <button class="btn btn-secondary btn-sm pg-applyall${offClass()}" data-apply-all="${esc(r.serviceId)}">Apply to all</button>
      </td>
    </tr>`;
  }).join('');

  host.innerHTML = `
    <div class="pg-meta">
      <strong>${esc(g.category.name)}</strong>
      <span>${g.coverage.priced} of ${g.coverage.total} cells priced</span>
      ${g.category.remote ? '<span class="pg-rem">Remote. No building, one price each</span>' : ''}
    </div>
    <div class="table-scroll"><table class="data-table pg-table">
      <thead>${header}</thead><tbody>${rows}</tbody>
    </table></div>
    <p class="pg-lead">Type a low and a high figure and tab out. It saves on its own.
      Empty both to clear a cell. The typical price is the midpoint unless you set one.</p>`;

  host.querySelectorAll('[data-cell]').forEach((el) => {
    el.addEventListener('change', () => pgSaveCell(el.dataset.cell));
  });
  host.querySelectorAll('[data-apply-all]').forEach((el) => {
    el.addEventListener('click', () => pgApplyAll(el.dataset.applyAll));
  });
}

function pgPair(selector) {
  const min = document.querySelector(`${selector}[data-k="min"]`);
  const max = document.querySelector(`${selector}[data-k="max"]`);
  return {
    minAmount: min ? min.value.replace(/[^\d]/g, '') : '',
    maxAmount: max ? max.value.replace(/[^\d]/g, '') : '',
  };
}

async function pgSaveCell(cellId) {
  if (!isMainAdmin()) { toast('Only a main admin can change prices', 'error'); return; }
  const [serviceId, propertyTypeId] = String(cellId).split('|');
  const band = pgPair(`[data-cell="${cellId}"]`);
  /* Half a band is a typo in progress, not an instruction — wait for the
     second figure rather than refusing and clearing what they typed. */
  if ((band.minAmount && !band.maxAmount) || (!band.minAmount && band.maxAmount)) return;
  try {
    await api('PUT', '/admin/price-grid/cell', {
      serviceId,
      propertyTypeId: propertyTypeId === 'null' ? null : propertyTypeId,
      minAmount: band.minAmount,
      maxAmount: band.maxAmount,
    });
    toast(band.minAmount ? 'Saved' : 'Cleared');
    await Promise.all([pgLoadGrid(), pgLoadCoverage()]);
  } catch (err) {
    toast(err.message || 'Could not save that', 'error');
  }
}

async function pgApplyAll(serviceId) {
  if (!isMainAdmin()) { toast('Only a main admin can change prices', 'error'); return; }
  const band = pgPair(`[data-all="${serviceId}"]`);
  if (!band.minAmount || !band.maxAmount) {
    toast('Enter a low and a high figure first', 'error');
    return;
  }
  const ids = (pgState.grid.columns || []).map((c) => c.id);
  try {
    const res = await api('POST', '/admin/price-grid/bulk', {
      serviceId, propertyTypeIds: ids, minAmount: band.minAmount, maxAmount: band.maxAmount,
    });
    const d = res.data || {};
    toast(`${d.saved} saved${d.failed ? `, ${d.failed} refused` : ''}`);
    if (d.failed && (d.problems || []).length) {
      // Named, not counted. "3 refused" is not something anybody can act on.
      toast((d.problems[0].reason || 'One cell was refused'), 'error', 6000);
    }
    await Promise.all([pgLoadGrid(), pgLoadCoverage()]);
  } catch (err) {
    toast(err.message || 'Could not save those', 'error');
  }
}

async function pgLoadCoverage() {
  const host = document.getElementById('priceCoverage');
  if (!host) return;
  try {
    const res = await api('GET', '/admin/price-grid/coverage');
    const d = res.data || {};
    const t = d.totals || { priced: 0, total: 0 };
    const pct = t.total ? Math.round((t.priced / t.total) * 100) : 0;
    const worst = (d.categories || []).filter((c) => c.total > c.priced).slice(0, 4);
    host.innerHTML = `
      <div class="pg-cover-bar"><span style="width:${pct}%"></span></div>
      <p class="pg-cover-t"><strong>${t.priced} of ${t.total}</strong> prices set across
        ${d.propertyTypes} building types.</p>
      ${worst.length
        ? `<p class="pg-cover-t">Most still to do:
            ${worst.map((c) => `<button class="pg-jump" data-jump="${esc(c.categoryId)}">${esc(c.name)} (${c.total - c.priced})</button>`).join(' ')}</p>`
        : '<p class="pg-cover-t">Every service is priced for every building.</p>'}`;
    host.querySelectorAll('[data-jump]').forEach((el) => {
      el.addEventListener('click', () => {
        pgState.categoryId = el.dataset.jump;
        const sel = document.getElementById('priceCategory');
        if (sel) sel.value = el.dataset.jump;
        pgLoadGrid();
      });
    });
  } catch (err) {
    host.innerHTML = '';
  }
}

async function pgLoadTypes() {
  const host = document.getElementById('propertyTypes');
  if (!host) return;
  try {
    const res = await api('GET', '/admin/property-types');
    pgState.types = res.data || [];
    host.innerHTML = pgState.types.map((t) => `
      <div class="pg-type${t.isActive ? '' : ' is-off'}">
        <span class="pg-type-n">${esc(t.icon || '')} ${esc(t.name)}</span>
        <span class="pg-type-c">${t.pricedServices} priced</span>
        ${t.hint ? `<span class="pg-type-h">${esc(t.hint)}</span>` : ''}
        <button class="pg-type-x${offClass()}" data-pt-toggle="${esc(t.id)}"
                data-active="${t.isActive ? '1' : ''}">${t.isActive ? 'Hide' : 'Show'}</button>
      </div>`).join('');
    host.querySelectorAll('[data-pt-toggle]').forEach((el) => {
      el.addEventListener('click', async () => {
        if (!isMainAdmin()) { toast('Only a main admin can change these', 'error'); return; }
        try {
          await api('PATCH', '/admin/property-types/' + encodeURIComponent(el.dataset.ptToggle),
            { isActive: !el.dataset.active });
          await Promise.all([pgLoadTypes(), pgLoadGrid(), pgLoadCoverage()]);
        } catch (err) { toast(err.message || 'Could not change that', 'error'); }
      });
    });
  } catch (err) {
    host.innerHTML = `<p class="pg-lead">${esc(err.message || 'Could not load these')}</p>`;
  }
}

/* Paste from a spreadsheet. Matched by NAME, because the thing an admin has in
   front of them is a spreadsheet of names — asking them to paste ObjectIds is
   asking them not to use it. Unmatched rows come back listed rather than
   silently dropped: a price that quietly did not import is a client quoted
   nothing. */
async function pgImport() {
  if (!isMainAdmin()) { toast('Only a main admin can change prices', 'error'); return; }
  const text = window.prompt(
    'Paste rows, one per line, tab or comma separated:\n\n'
    + 'Service, Property type, low, high, typical (optional), note (optional)\n\n'
    + 'Changing sockets, Home / House, 8000, 15000\n'
    + 'Full building wiring, School, 600000, 1200000, 850000\n\n'
    + 'Use "Remote" as the property type for web work.',
  );
  if (!text) return;
  try {
    const res = await api('POST', '/admin/price-grid/import', { text });
    const d = res.data || {};
    toast(`${d.saved} imported${d.failed ? `, ${d.failed} could not be` : ''}`);
    (d.problems || []).slice(0, 3).forEach((p) => toast(p.reason || 'A row was refused', 'error', 7000));
    await Promise.all([pgLoadGrid(), pgLoadCoverage()]);
  } catch (err) {
    toast(err.message || 'Could not import that', 'error');
  }
}

document.addEventListener('DOMContentLoaded', () => {
  const sel = document.getElementById('priceCategory');
  if (sel) {
    sel.addEventListener('change', () => { pgState.categoryId = sel.value; pgLoadGrid(); });
  }
  const imp = document.getElementById('priceImportBtn');
  if (imp) imp.addEventListener('click', pgImport);
  const add = document.getElementById('ptAdd');
  if (add) {
    add.addEventListener('click', async () => {
      if (!isMainAdmin()) { toast('Only a main admin can add these', 'error'); return; }
      const name = (document.getElementById('ptName') || {}).value || '';
      const hint = (document.getElementById('ptHint') || {}).value || '';
      if (!name.trim()) { toast('Give it a name', 'error'); return; }
      try {
        await api('POST', '/admin/property-types', { name: name.trim(), hint: hint.trim() });
        document.getElementById('ptName').value = '';
        document.getElementById('ptHint').value = '';
        toast('Added');
        await Promise.all([pgLoadTypes(), pgLoadGrid(), pgLoadCoverage()]);
      } catch (err) { toast(err.message || 'Could not add that', 'error'); }
    });
  }
});

// ═══════════════════════════════════════════════════════════════════════════
// MONEY ASKED FOR ON A JOB, AND WHAT THE CLIENT SAID WENT WRONG
// ═══════════════════════════════════════════════════════════════════════════
//
// Both live on the booking, not on a queue of their own, and that is the
// decision: a request for money and a complaint are facts ABOUT A JOB, and an
// admin answering either needs the job in front of them — who was assigned,
// what was booked, what EBUTECH quoted, what has already been asked for. A
// separate inbox would make somebody answer a figure with none of that.
//
// Only requests that reached a desk can be decided here. The rest went straight
// to the client, because the figure was agreed with them in person and they pay
// it themselves — see controllers/paymentRequestController.js.

const REQ_STATE = {
  pending_admin: ['Waiting on you', '#92400e', '#fef3c7'],
  awaiting_payment: ['With the client', '#1e40af', '#dbeafe'],
  paid: ['Paid', '#166534', '#dcfce7'],
  rejected: ['Not approved', '#6b7280', '#f3f4f6'],
  cancelled: ['Withdrawn', '#6b7280', '#f3f4f6'],
};

function reqPill(status) {
  const [label, fg, bg] = REQ_STATE[status] || [status, '#6b7280', '#f3f4f6'];
  return `<span style="display:inline-block;padding:2px 9px;border-radius:999px;font-size:11px;
    font-weight:800;letter-spacing:.3px;color:${fg};background:${bg};">${esc(label)}</span>`;
}

function moneyOnJobHtml(r) {
  const list = (r.paymentRequests || []);
  const adj = r.priceAdjustment;
  if (!list.length && !(adj && adj.status)) return '';

  /* WAITING ON YOU FIRST, and urgent above that. A worker with an unanswered
     request is standing still on somebody else's time; a list in the order it
     was created buries that under the ones already settled. */
  const order = { pending_admin: 0, awaiting_payment: 1, paid: 2, rejected: 3, cancelled: 4 };
  const sorted = list.slice().sort((a, b) => (order[a.status] - order[b.status])
    || (b.urgent ? 1 : 0) - (a.urgent ? 1 : 0));

  const rows = sorted.map((q) => `
    <div class="amr">
      <div class="amr-top">
        <span class="amr-what">${esc(q.label || q.purpose)}
          ${q.urgent ? '<span class="amr-urg">urgent</span>' : ''}
          ${q.blocksWork ? '<span class="amr-blk">work is waiting</span>' : ''}</span>
        <span class="amr-amt">${fmtNaira(q.amount)}</span>
      </div>
      <div class="amr-meta">
        ${reqPill(q.status)}
        <span>${esc(q.raisedBy || 'the professional')}${q.raisedAt ? ' · ' + fmtTime(q.raisedAt) : ''}</span>
      </div>
      ${(q.items || []).length ? `<ul class="amr-items">${q.items.map((i) => `
        <li><span>${Number(i.qty) > 1 ? esc(String(i.qty)) + ' × ' : ''}${esc(i.name)}</span>
        <span>${i.amount ? fmtNaira(i.amount) : ''}</span></li>`).join('')}</ul>` : ''}
      ${q.reason ? `<p class="amr-why"><strong>Why:</strong> ${esc(q.reason)}</p>` : ''}
      ${q.reviewNote ? `<p class="amr-why"><strong>Your note:</strong> ${esc(q.reviewNote)}</p>` : ''}
      ${q.status === 'pending_admin' ? `
        <div class="amr-act">
          <input class="form-input amr-amt-in" id="reqAmt-${esc(q.id)}" inputmode="numeric"
                 value="${q.amount}" aria-label="Amount to approve" />
          <input class="form-input amr-note-in" id="reqNote-${esc(q.id)}"
                 placeholder="A note (the worker sees this)" aria-label="Note" />
          <button class="btn btn-primary btn-sm" onclick="decideRequest('${esc(r._id)}','${esc(q.id)}',true)">Approve</button>
          <button class="btn btn-secondary btn-sm" onclick="decideRequest('${esc(r._id)}','${esc(q.id)}',false)">Refuse</button>
        </div>
        <p class="amr-hint">Your figure is the one the client is asked for. Approving creates the
          payment request and emails them; refusing tells the worker and the client never hears
          about it.</p>` : ''}
    </div>`).join('');

  const adjHtml = adj && adj.status ? `
    <div class="amr">
      <div class="amr-top">
        <span class="amr-what">Added to the price by the professional</span>
        <span class="amr-amt">${fmtNaira(adj.amount)}</span>
      </div>
      <div class="amr-meta">
        ${adj.status === 'proposed' ? reqPill('awaiting_payment') : reqPill(adj.status === 'accepted' ? 'paid' : 'rejected')}
        <span>${adj.status === 'proposed' ? 'the client has not answered, nobody is travelling'
          : adj.status === 'accepted' ? 'the client agreed' : 'the client said no'}</span>
      </div>
      ${adj.reason ? `<p class="amr-why"><strong>Why:</strong> ${esc(adj.reason)}</p>` : ''}
      <p class="amr-hint">Capped at ${fmtNaira(adj.cap || 10000)}, once per job. There is nothing
        for you to do here. The client decides.</p>
    </div>` : '';

  return `
    <div class="modal-divider"></div>
    <h4 class="amr-h">${icon('naira', 18)} Money asked for on this job</h4>
    <div class="amr-wrap">${adjHtml}${rows}</div>`;
}

const REPORT_LABEL = {
  overpaid: 'Charged more than agreed',
  charged_for_work_not_done: 'Paid for work not done',
  asked_for_cash: 'Asked to pay someone directly',
  work_quality: 'Work not done properly',
  damage: 'Something was damaged',
  conduct: 'How they were treated',
  other: 'Something else',
};

function clientReportsHtml(r) {
  const list = (r.clientReports || []);
  if (!list.length) return '';

  const rows = list.map((c) => `
    <div class="amr${c.kind === 'asked_for_cash' ? ' is-grave' : ''}">
      <div class="amr-top">
        <span class="amr-what">${esc(REPORT_LABEL[c.kind] || c.kind)}
          ${c.kind === 'asked_for_cash' ? '<span class="amr-urg">conduct</span>' : ''}</span>
        ${c.amount ? `<span class="amr-amt">${fmtNaira(c.amount)}</span>` : ''}
      </div>
      <div class="amr-meta">
        ${reqPill(c.status === 'open' ? 'pending_admin' : c.status === 'resolved' ? 'paid' : 'rejected')}
        <span>${c.raisedAt ? fmtTime(c.raisedAt) : ''}</span>
      </div>
      ${c.note ? `<p class="amr-why">${esc(c.note)}</p>` : ''}
      ${c.decision && c.decision.note
        ? `<p class="amr-why"><strong>Answered:</strong> ${esc(c.decision.note)}</p>` : ''}
      ${c.decision && c.decision.outcome === 'refund' ? `
        <p class="amr-why"><strong>Refund agreed:</strong> ${fmtNaira(c.decision.refundAmount)}, 
          ${c.decision.refundSent
            ? `sent ${c.decision.refundSentAt ? fmtTime(c.decision.refundSentAt) : ''}`
            : '<span style="color:#9a3412;font-weight:700;">NOT SENT YET</span>'}</p>
        ${!c.decision.refundSent ? `
        <div class="amr-act">
          <input class="form-input amr-note-in" id="refRef-${esc(c.id)}"
                 placeholder="Paystack refund reference (optional)" aria-label="Refund reference" />
          <button class="btn btn-primary btn-sm" onclick="markRefundSent('${esc(r._id)}','${esc(c.id)}')">
            I have sent it</button>
        </div>
        <p class="amr-hint">Make the transfer in Paystack first. Nothing here moves money, 
          this only records that it has gone.</p>` : ''}` : ''}
      ${c.status === 'open' ? `
        <div class="amr-act">
          <select class="form-input amr-out" id="repOut-${esc(c.id)}" aria-label="Outcome">
            <option value="upheld">They were right, sorted out</option>
            <option value="refund">They were right, refund owed</option>
            <option value="declined">No change needed</option>
          </select>
          <input class="form-input amr-amt-in" id="repRefund-${esc(c.id)}" inputmode="numeric"
                 value="${c.amount || ''}" placeholder="Refund ₦" aria-label="Refund amount" />
          <input class="form-input amr-note-in" id="repNote-${esc(c.id)}"
                 placeholder="What you found. The client reads this" aria-label="Your answer" />
          <button class="btn btn-primary btn-sm" onclick="decideReport('${esc(r._id)}','${esc(c.id)}')">Answer</button>
        </div>
        <p class="amr-hint">The client is emailed your note, so write it for them. A decision with
          no explanation is worse than no answer. Refunds are never automatic, choosing "refund
          owed" records it and tells them; you still make the transfer by hand.</p>` : ''}
    </div>`).join('');

  return `
    <div class="modal-divider"></div>
    <h4 class="amr-h">${icon('triangle-alert', 18)} What the client reported</h4>
    <div class="amr-wrap">${rows}</div>`;
}

async function decideRequest(inquiryId, requestId, approve) {
  const amt = (document.getElementById('reqAmt-' + requestId) || {}).value || '';
  const note = (document.getElementById('reqNote-' + requestId) || {}).value || '';
  try {
    await api('POST', `/admin/inquiries/${inquiryId}/payment-requests/${requestId}/decide`, {
      approve, amount: approve ? amt.replace(/[^\d]/g, '') : undefined, note,
    });
    toast(approve ? 'Approved. The client has been asked' : 'Refused. The worker has been told');
    openRequestModal(inquiryId);
  } catch (err) {
    toast(err.message || 'Could not record that', 'error');
  }
}
window.decideRequest = decideRequest;

async function decideReport(inquiryId, reportId) {
  const outcome = (document.getElementById('repOut-' + reportId) || {}).value || '';
  const note = (document.getElementById('repNote-' + reportId) || {}).value || '';
  const refund = (document.getElementById('repRefund-' + reportId) || {}).value || '';
  if (note.trim().length < 5) {
    toast('Say what you found. The client reads this', 'error');
    return;
  }
  try {
    const res = await api('POST', `/admin/inquiries/${inquiryId}/reports/${reportId}/decide`, {
      outcome, note, refundAmount: outcome === 'refund' ? refund.replace(/[^\d]/g, '') : undefined,
    });
    toast((res && res.message) || 'Recorded and the client has been told', 'success', 6000);
    openRequestModal(inquiryId);
  } catch (err) {
    toast(err.message || 'Could not record that', 'error');
  }
}
window.decideReport = decideReport;

async function markRefundSent(inquiryId, reportId) {
  const ref = (document.getElementById('refRef-' + reportId) || {}).value || '';
  try {
    await api('POST', `/admin/inquiries/${inquiryId}/reports/${reportId}/refund-sent`, { reference: ref });
    toast('Recorded as sent');
    openRequestModal(inquiryId);
  } catch (err) {
    toast(err.message || 'Could not record that', 'error');
  }
}
window.markRefundSent = markRefundSent;

// ═══════════════════════════════════════════════════════════════
// START: last, so every const above exists before a tab can open
// (boot can restore the Prices tab, which reads pgState).
// ═══════════════════════════════════════════════════════════════
boot();

})();
