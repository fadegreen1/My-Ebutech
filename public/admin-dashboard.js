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
  siteContent: null,
  catalogue: [],          // full Service Catalogue tree (admin view — includes disabled items)
  workers: [],            // Worker roster (Worker Management / Assignment picker)
  expandedCats: new Set(),
  expandedGroups: new Set(),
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
const ROLE_LABEL = { admin: 'Admin', subadmin: 'Sub-Admin' };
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
const fmtDate = (d) => d ? new Date(d).toLocaleDateString('en-NG', { day:'numeric', month:'short', year:'numeric' }) : '—';
const fmtTime = (d) => d ? new Date(d).toLocaleString('en-NG', { day:'numeric', month:'short', year:'numeric', hour:'2-digit', minute:'2-digit' }) : '—';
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

// ─── Lucide icon helper (replaces emoji glyphs with clean SVG icons) ───────
const ICON_CDN = 'https://unpkg.com/lucide-static/icons/';
function icon(name, size = 18, extraStyle = '') {
  return `<img src="${ICON_CDN}${name}.svg" alt="" width="${size}" height="${size}" style="vertical-align:middle;${extraStyle}">`;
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
  requests:     'Service Requests',
  workers:      'Worker Management',
  reports:      'Monthly Reports',
  applications: 'Professional Applications',
  testimonials: 'Testimonials',
  services:     'Service Catalogue',
  website:      'Website Editor',
  settings:     'Settings',
};

function switchTab(tab) {
  state.activeTab = tab;
  document.querySelectorAll('.nav-item').forEach(b => b.classList.toggle('active', b.dataset.tab === tab));
  document.querySelectorAll('.tab-panel').forEach(p => p.classList.toggle('active', p.id === 'tab-' + tab));
  document.getElementById('pageTitle').textContent = TAB_TITLES[tab] || tab;
  // Lazy load
  if (tab === 'requests')     loadRequests();
  if (tab === 'workers')      loadWorkers();
  if (tab === 'applications') loadApplications();
  if (tab === 'testimonials') loadTestimonials();
  if (tab === 'services')     loadCatalogue();
  if (tab === 'website')      loadCMSContent();
  if (tab === 'reports')      initReports();
  // Close sidebar on mobile
  document.getElementById('sidebar').classList.remove('open');
  document.getElementById('sidebarOverlay').classList.remove('open');
}
window.switchTab = switchTab;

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
    loadOverview();
    populateCategoryFilter();
    loadApplicationBadge();
  } catch {
    window.location.href = '/admin-login.html';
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
  window.location.href = '/admin-login.html';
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
        <img src="https://unpkg.com/lucide-static/icons/clipboard-list.svg" alt="Total Requests" width="24" height="24">
      </div>
    </div>
    <div class="stat-card stat-pending">
      <div class="stat-label">Pending</div>
      <div class="stat-value" id="sv-pending">${pending}</div>
      <div class="stat-icon">
        <img src="https://unpkg.com/lucide-static/icons/clock.svg" alt="Pending" width="24" height="24">
      </div>
    </div>
    <div class="stat-card stat-progress">
      <div class="stat-label">In Progress</div>
      <div class="stat-value" id="sv-progress">${progress}</div>
      <div class="stat-icon">
        <img src="https://unpkg.com/lucide-static/icons/wrench.svg" alt="In Progress" width="24" height="24">
      </div>
    </div>
    <div class="stat-card stat-completed">
      <div class="stat-label">Completed</div>
      <div class="stat-value" id="sv-completed">${completed}</div>
      <div class="stat-icon">
        <img src="https://unpkg.com/lucide-static/icons/circle-check.svg" alt="Completed" width="24" height="24">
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
      <td>${esc(r.specificService?.name || '—')}</td>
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
      <td><div class="td-name">${esc(r.specificService?.name || '—')}</div><div class="td-sub">${esc(r.serviceCategory?.name || '')} › ${esc(r.serviceGroup?.name || '')}</div></td>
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
        <div class="detail-item full">
          <div class="detail-label">Service Requested</div>
          <div class="detail-value">${esc(r.serviceCategory?.name)} › ${esc(r.serviceGroup?.name)} › <strong>${esc(r.specificService?.name)}</strong></div>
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
        <div class="detail-item"><div class="detail-label">Property Type</div><div class="detail-value">${esc(r.propertyType || '—')}</div></div>
        <div class="detail-item full"><div class="detail-label">Address</div><div class="detail-value">${esc(r.address)}</div></div>
        <div class="detail-item"><div class="detail-label">Preferred Date</div><div class="detail-value">${r.preferredDate ? fmtDate(r.preferredDate) : '—'}</div></div>
        <div class="detail-item"><div class="detail-label">Submitted</div><div class="detail-value">${fmtTime(r.createdAt)}</div></div>
        <div class="detail-item"><div class="detail-label">Current Status</div><div class="detail-value">${badgeHtml(r.status)}</div></div>
        ${r.assignedWorker && r.assignedWorker.name
          ? `<div class="detail-item"><div class="detail-label">Assigned Worker</div><div class="detail-value">${icon('hard-hat', 16)} ${esc(r.assignedWorker.name)} <span class="worker-code-pill">${esc(r.assignedWorker.verificationCode)}</span></div></div>`
          : (r.technician ? `<div class="detail-item"><div class="detail-label">Assigned Technician (legacy)</div><div class="detail-value">${icon('hard-hat', 16)} ${esc(r.technician)}</div></div>` : '')}
        ${r.jobPrice != null ? `<div class="detail-item"><div class="detail-label">Job Price</div><div class="detail-value" style="font-weight:700;color:#166534;">${fmtNaira(r.jobPrice)}</div></div>` : ''}
        <div class="detail-item full">
          <div class="detail-label">Customer Description</div>
          <div class="detail-message">${esc(r.message)}</div>
        </div>
        ${attachmentsHtml}
      </div>

      <div class="modal-divider"></div>
      <h4 style="font-size:14px;font-weight:700;margin-bottom:14px;display:flex;align-items:center;gap:8px;">
        <img src="https://unpkg.com/lucide-static/icons/settings.svg" alt="" width="18" height="18">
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

// Kept in sync with models/Worker.js PROFESSIONS and the public
// Workforce page's "Available Professionals" list.
const PROFESSIONS = [
  'Electrical Engineers', 'Solar Engineers', 'Mechanical Engineers', 'Civil Engineers',
  'Industrial Technicians', 'Electricians', 'Plumbers', 'AC Technicians',
  'CCTV Installers', 'Generator Engineers', 'Painters', 'Carpenters',
  'Furniture Installers', 'POP Installers', 'Tile Installers', 'Welders',
  'Fabricators', 'Facility Managers', 'Cleaners', 'Security Personnel',
  'Drivers', 'Heavy Equipment Operators', 'Industrial Safety Officers',
  'Maintenance Technicians', 'Construction Workers', 'General Labour',
];

const NIGERIA_STATES = [
  'Abia', 'Adamawa', 'Akwa Ibom', 'Anambra', 'Bauchi', 'Bayelsa', 'Benue', 'Borno',
  'Cross River', 'Delta', 'Ebonyi', 'Edo', 'Ekiti', 'Enugu', 'FCT - Abuja', 'Gombe',
  'Imo', 'Jigawa', 'Kaduna', 'Kano', 'Katsina', 'Kebbi', 'Kogi', 'Kwara', 'Lagos',
  'Nasarawa', 'Niger', 'Ogun', 'Ondo', 'Osun', 'Oyo', 'Plateau', 'Rivers', 'Sokoto',
  'Taraba', 'Yobe', 'Zamfara',
];

// Best-effort default suggestion for the "Assign Worker" profession filter,
// based on the request's Service Category name. Admin can always override
// the dropdown manually — this just saves a click in the common case
// (e.g. a CCTV request pre-filters to CCTV Installers).
const CATEGORY_PROFESSION_MAP = {
  'electrical services': 'Electricians',
  'solar services': 'Solar Engineers',
  'cctv & security systems': 'CCTV Installers',
  'air conditioning services': 'AC Technicians',
  'plumbing & water services': 'Plumbers',
  'fabrication & construction support': 'Fabricators',
  'industrial services': 'Industrial Technicians',
  'oil & gas services': 'Industrial Safety Officers',
  'mechanical & hydraulic services': 'Mechanical Engineers',
  'interior & finishing services': 'POP Installers',
  'furniture & interior services': 'Furniture Installers',
  'appliance repair services': 'Maintenance Technicians',
};
function suggestProfession(categoryName) {
  return CATEGORY_PROFESSION_MAP[String(categoryName || '').trim().toLowerCase()] || '';
}

function populateWorkerStaticSelects() {
  const professionOptions = PROFESSIONS.map(p => `<option value="${esc(p)}">${esc(p)}</option>`).join('');
  const stateOptions = NIGERIA_STATES.map(s => `<option value="${esc(s)}">${esc(s)}</option>`).join('');

  const profFilter = document.getElementById('workerProfessionFilter');
  if (profFilter) profFilter.innerHTML = '<option value="">All Professions</option>' + professionOptions;

  const wProfession = document.getElementById('wProfession');
  if (wProfession) wProfession.innerHTML = '<option value="">Select profession…</option>' + professionOptions;

  const wState = document.getElementById('wState');
  if (wState) wState.innerHTML = '<option value="">Select state…</option>' + stateOptions;
}
populateWorkerStaticSelects();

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

function renderWorkersTable() {
  const wrap = document.getElementById('workersTableWrap');
  if (!state.workers.length) {
    wrap.innerHTML = `<div class="state-msg"><span class="emoji">${icon('users', 18)}</span>No workers match your filters.</div>`;
    return;
  }
  const rows = state.workers.map(w => `
    <tr>
      <td><div class="td-name">${esc(w.fullName)}</div><div class="td-sub">${esc(w.state)}</div></td>
      <td>${esc(w.phone)}<div class="td-sub">${esc(w.email)}</div></td>
      <td>${esc(w.profession)}</td>
      <td><span class="worker-code-pill">${esc(w.verificationCode)}</span></td>
      <td><span class="badge ${w.isActive ? 'badge-published' : 'badge-draft'}">${w.isActive ? 'Active' : 'Inactive'}</span></td>
      <td style="white-space:nowrap;">
        <button class="btn btn-outline btn-sm" onclick="openWorkerModal('${w._id}')">Edit</button>
        <button class="btn btn-danger btn-sm${offClass()}"${offAttr()} onclick="deleteWorker('${w._id}')">Del</button>
      </td>
    </tr>`).join('');
  wrap.innerHTML = `
    <table class="data-table">
      <thead><tr><th>Name</th><th>Contact</th><th>Profession</th><th>Verification Code</th><th>Status</th><th></th></tr></thead>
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
  document.getElementById('wActive').checked = true;
  hideAlert(document.getElementById('workerAlert'));
  document.getElementById('workerModal').classList.add('open');
});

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
      toast(`Worker added — code ${res.data.verificationCode}`, 'success', 5000);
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
  if (!list.length) { toast('No workers to print — adjust your filters.', 'error'); return; }

  const rows = list.map(w => `
    <tr>
      <td>${esc(w.fullName)}</td>
      <td>${esc(w.email)}</td>
      <td>${esc(w.phone)}</td>
      <td>${esc(w.profession)}</td>
      <td>${esc(w.state)}</td>
      <td>${esc(w.verificationCode)}</td>
    </tr>`).join('');

  printArea.innerHTML = `
    <div style="padding:32px;font-family:Inter,Arial,sans-serif;">
      <h1 style="font-size:20px;margin-bottom:4px;">EBUTECH — Worker Records</h1>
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

  profSelect.innerHTML = '<option value="">All professions</option>' +
    PROFESSIONS.map(p => `<option value="${esc(p)}">${esc(p)}</option>`).join('');

  const suggested = suggestProfession(r.serviceCategory?.name);
  if (suggested) profSelect.value = suggested;

  async function refreshWorkerOptions() {
    workerSelect.innerHTML = '<option value="">Loading workers…</option>';
    try {
      const params = new URLSearchParams({ isActive: 'true' });
      if (profSelect.value) params.set('profession', profSelect.value);
      const res = await api('GET', `/admin/workers?${params.toString()}`);
      const workers = res.data || [];
      if (!workers.length) {
        workerSelect.innerHTML = '<option value="">No active workers for this profession</option>';
        return;
      }
      workerSelect.innerHTML = '<option value="">Select a worker…</option>' +
        workers.map(w => `<option value="${w._id}">${esc(w.fullName)} — ${esc(w.profession)} (${esc(w.state)})</option>`).join('');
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
      toast('Worker assigned — client and worker notified by email', 'success', 5000);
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
    // Filter groups/services by search query, but keep the category visible if any descendant matches
    const catMatches = matchesSearch(cat.name, query);
    const visibleGroups = cat.groups.filter(grp => {
      const grpMatches = matchesSearch(grp.name, query);
      const anySvcMatches = grp.services.some(s => matchesSearch(s.name, query));
      return catMatches || grpMatches || anySvcMatches;
    });
    if (query && !catMatches && !visibleGroups.length) return '';

    const isExpanded = query ? true : state.expandedCats.has(cat._id);
    const totalServices = cat.groups.reduce((n, g) => n + g.services.length, 0);

    const groupsHtml = visibleGroups.map(grp => {
      const grpExpanded = query ? true : state.expandedGroups.has(grp._id);
      const visibleServices = query
        ? grp.services.filter(s => matchesSearch(s.name, query) || matchesSearch(grp.name, query))
        : grp.services;

      const servicesHtml = visibleServices.length
        ? visibleServices.map(svc => `
            <div class="svc-row ${svc.isActive ? '' : 'is-disabled'}">
              <span class="svc-name">${esc(svc.name)}</span>
              ${!svc.isActive ? '<span class="svc-disabled-tag">Disabled</span>' : ''}
              <div class="svc-actions">
                <button class="icon-btn${offClass()}"${offAttr()} title="${svc.isActive ? 'Disable' : 'Enable'}" onclick="event.stopPropagation(); toggleServiceActive('${svc._id}', ${!svc.isActive})">${svc.isActive ? icon('power', 14) : icon('check', 14)}</button>
                <button class="icon-btn${offClass()}"${offAttr()} title="Edit" onclick="event.stopPropagation(); openServiceModal('${svc._id}')">${icon('pencil', 14)}</button>
                <button class="icon-btn danger${offClass()}"${offAttr()} title="Delete" onclick="event.stopPropagation(); deleteService('${svc._id}', ${esc(JSON.stringify(svc.name || ''))})">${icon('trash-2', 14)}</button>
              </div>
            </div>`).join('')
        : '<div class="empty-hint">No specific services in this group yet.</div>';

      return `
        <div class="grp-block ${grpExpanded ? 'expanded' : ''} ${grp.isActive ? '' : 'is-disabled'}" data-group-id="${grp._id}">
          <div class="grp-header" onclick="toggleGroupExpand('${grp._id}')">
            <svg class="chevron" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><polyline points="9 18 15 12 9 6"/></svg>
            <span class="grp-title">${esc(grp.name)}</span>
            <span class="grp-count">${grp.services.length} service${grp.services.length === 1 ? '' : 's'}</span>
            ${!grp.isActive ? '<span class="svc-disabled-tag">Disabled</span>' : ''}
            <div class="grp-actions">
              <button class="icon-btn${offClass()}"${offAttr()} title="${grp.isActive ? 'Disable' : 'Enable'}" onclick="event.stopPropagation(); toggleGroupActive('${grp._id}', ${!grp.isActive})">${grp.isActive ? icon('power', 14) : icon('check', 14)}</button>
              <button class="icon-btn${offClass()}"${offAttr()} title="Edit" onclick="event.stopPropagation(); openGroupModal('${grp._id}')">${icon('pencil', 14)}</button>
              <button class="icon-btn danger${offClass()}"${offAttr()} title="Delete" onclick="event.stopPropagation(); deleteGroup('${grp._id}', ${esc(JSON.stringify(grp.name || ''))})">${icon('trash-2', 14)}</button>
            </div>
          </div>
          <div class="grp-body">
            ${servicesHtml}
            <button class="add-inline-btn${offClass()}"${offAttr()} onclick="openServiceModal(null, '${cat._id}', '${grp._id}')">＋ Add Specific Service</button>
          </div>
        </div>`;
    }).join('');

    return `
      <div class="cat-block ${isExpanded ? 'expanded' : ''} ${cat.isActive ? '' : 'is-disabled'}" data-cat-id="${cat._id}">
        <div class="cat-header" onclick="toggleCatExpand('${cat._id}')">
          <svg class="chevron" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><polyline points="9 18 15 12 9 6"/></svg>
          <span class="cat-icon">${categoryIconSvg(cat)}</span>
          <span class="cat-title">${esc(cat.name)}</span>
          <span class="cat-count">${cat.groups.length} group${cat.groups.length === 1 ? '' : 's'} · ${totalServices} service${totalServices === 1 ? '' : 's'}</span>
          ${!cat.isActive ? '<span class="svc-disabled-tag">Disabled</span>' : ''}
          <div class="cat-actions">
            <button class="icon-btn${offClass()}"${offAttr()} title="${cat.isActive ? 'Disable' : 'Enable'}" onclick="event.stopPropagation(); toggleCategoryActive('${cat._id}', ${!cat.isActive})">${cat.isActive ? icon('power', 14) : icon('check', 14)}</button>
            <button class="icon-btn${offClass()}"${offAttr()} title="Edit" onclick="event.stopPropagation(); openCategoryModal('${cat._id}')">${icon('pencil', 14)}</button>
            <button class="icon-btn danger${offClass()}"${offAttr()} title="Delete" onclick="event.stopPropagation(); deleteCategory('${cat._id}', ${esc(JSON.stringify(cat.name || ''))})">${icon('trash-2', 14)}</button>
          </div>
        </div>
        <div class="cat-body">
          ${groupsHtml || '<div class="empty-hint">No service groups in this category yet.</div>'}
          <button class="add-inline-btn${offClass()}"${offAttr()} onclick="openGroupModal(null, '${cat._id}')">＋ Add Service Group</button>
        </div>
      </div>`;
  }).join('');

  wrap.innerHTML = `<div class="catalogue-tree">${html || `<div class="state-msg"><span class="emoji">${icon('search-x', 18)}</span>No matches found.</div>`}</div>`;
}

window.toggleCatExpand = (id) => {
  state.expandedCats.has(id) ? state.expandedCats.delete(id) : state.expandedCats.add(id);
  renderCatalogue(document.getElementById('catalogueSearch').value.trim().toLowerCase());
};
window.toggleGroupExpand = (id) => {
  state.expandedGroups.has(id) ? state.expandedGroups.delete(id) : state.expandedGroups.add(id);
  renderCatalogue(document.getElementById('catalogueSearch').value.trim().toLowerCase());
};

// ─── Toggle enable/disable shortcuts (no modal needed) ─────────────────────
window.toggleCategoryActive = async (id, nextActive) => {
  if (!requireAdmin()) return;
  try { await api('PATCH', `/admin/services/categories/${id}`, { isActive: nextActive }); toast(nextActive ? 'Category enabled' : 'Category disabled', 'info'); loadCatalogue(); }
  catch (err) { toast(err.message, 'error'); }
};
window.toggleGroupActive = async (id, nextActive) => {
  if (!requireAdmin()) return;
  try { await api('PATCH', `/admin/services/groups/${id}`, { isActive: nextActive }); toast(nextActive ? 'Group enabled' : 'Group disabled', 'info'); loadCatalogue(); }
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
  openConfirm('Delete Service Category', `This will permanently delete "${name}" and every group and service nested under it. This cannot be undone.`, async () => {
    await api('DELETE', `/admin/services/categories/${id}`);
    toast('Category deleted', 'info');
    loadCatalogue();
  });
};
window.deleteGroup = (id, name) => {
  if (!requireAdmin()) return;
  openConfirm('Delete Service Group', `This will permanently delete "${name}" and every specific service nested under it. This cannot be undone.`, async () => {
    await api('DELETE', `/admin/services/groups/${id}`);
    toast('Group deleted', 'info');
    loadCatalogue();
  });
};
window.deleteService = (id, name) => {
  if (!requireAdmin()) return;
  openConfirm('Delete Specific Service', `This will permanently delete "${name}". This cannot be undone.`, async () => {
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
        const r = (res.data && res.data.removed) || {};
        toast(`Catalogue updated · +${(c.categories || 0) + (c.groups || 0) + (c.services || 0)} added, −${(r.categories || 0) + (r.groups || 0) + (r.services || 0)} removed`, 'success', 5000);
        loadCatalogue();
      } catch (err) {
        toast(err.message || 'Could not update the catalogue.', 'error');
      } finally {
        if (btn) btn.disabled = false;
      }
    }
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
  } else {
    titleEl.textContent = 'Add Service Category';
    btnText.textContent = 'Add Category';
    document.getElementById('catName').value = '';
    document.getElementById('catDescription').value = '';
    document.getElementById('catActive').checked = true;
  }
  document.getElementById('categoryModal').classList.add('open');
};

document.getElementById('saveCategoryBtn').addEventListener('click', async () => {
  const alertEl = document.getElementById('categoryAlert');
  const btn = document.getElementById('saveCategoryBtn');
  hideAlert(alertEl);

  const payload = {
    name: document.getElementById('catName').value.trim(),
    description: document.getElementById('catDescription').value.trim(),
    isActive: document.getElementById('catActive').checked,
  };
  if (!payload.name) { showAlert(alertEl, 'Category name is required.'); return; }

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
  } catch (err) {
    showAlert(alertEl, err.message);
    toast(err.message, 'error');
  } finally {
    btn.classList.remove('loading'); btn.disabled = false;
  }
});

closeModalOn('categoryModal', ['closeCategoryModal', 'closeCategoryModalFooter']);

// ─── GROUP modal ─────────────────────────────────────────────────────────
let editingGroupId = null;

function populateCategorySelect(selectEl, selectedId) {
  selectEl.innerHTML = state.catalogue.map(c =>
    `<option value="${c._id}" ${c._id === selectedId ? 'selected' : ''}>${esc(c.name)}</option>`
  ).join('');
}

window.openGroupModal = (id, presetCategoryId) => {
  if (!requireAdmin()) return;
  editingGroupId = id;
  const titleEl = document.getElementById('groupModalTitle');
  const btnText = document.getElementById('groupBtnText');
  hideAlert(document.getElementById('groupAlert'));
  const catSelect = document.getElementById('grpCategory');

  if (id) {
    let group = null, parentCatId = null;
    for (const cat of state.catalogue) {
      const found = cat.groups.find(g => g._id === id);
      if (found) { group = found; parentCatId = cat._id; break; }
    }
    if (!group) return;
    populateCategorySelect(catSelect, parentCatId);
    titleEl.textContent = 'Edit Service Group';
    btnText.textContent = 'Save Changes';
    document.getElementById('grpName').value = group.name || '';
    document.getElementById('grpDescription').value = group.description || '';
    document.getElementById('grpActive').checked = group.isActive !== false;
  } else {
    populateCategorySelect(catSelect, presetCategoryId);
    titleEl.textContent = 'Add Service Group';
    btnText.textContent = 'Add Group';
    document.getElementById('grpName').value = '';
    document.getElementById('grpDescription').value = '';
    document.getElementById('grpActive').checked = true;
  }
  document.getElementById('groupModal').classList.add('open');
};

document.getElementById('saveGroupBtn').addEventListener('click', async () => {
  const alertEl = document.getElementById('groupAlert');
  const btn = document.getElementById('saveGroupBtn');
  hideAlert(alertEl);

  const payload = {
    category: document.getElementById('grpCategory').value,
    name: document.getElementById('grpName').value.trim(),
    description: document.getElementById('grpDescription').value.trim(),
    isActive: document.getElementById('grpActive').checked,
  };
  if (!payload.category) { showAlert(alertEl, 'Please choose a parent category.'); return; }
  if (!payload.name) { showAlert(alertEl, 'Group name is required.'); return; }

  btn.classList.add('loading'); btn.disabled = true;
  try {
    if (editingGroupId) {
      await api('PATCH', `/admin/services/groups/${editingGroupId}`, payload);
      toast('Group updated', 'success');
    } else {
      await api('POST', '/admin/services/groups', payload);
      toast('Group added', 'success');
    }
    closeModal('groupModal');
    loadCatalogue();
  } catch (err) {
    showAlert(alertEl, err.message);
    toast(err.message, 'error');
  } finally {
    btn.classList.remove('loading'); btn.disabled = false;
  }
});

closeModalOn('groupModal', ['closeGroupModal', 'closeGroupModalFooter']);

// ─── SPECIFIC SERVICE modal ─────────────────────────────────────────────
let editingServiceId = null;

function populateGroupSelect(selectEl, categoryId, selectedGroupId) {
  const cat = state.catalogue.find(c => c._id === categoryId);
  const groups = cat ? cat.groups : [];
  selectEl.innerHTML = groups.length
    ? groups.map(g => `<option value="${g._id}" ${g._id === selectedGroupId ? 'selected' : ''}>${esc(g.name)}</option>`).join('')
    : '<option value="" disabled>No groups in this category — add one first</option>';
}

window.openServiceModal = (id, presetCategoryId, presetGroupId) => {
  if (!requireAdmin()) return;
  editingServiceId = id;
  const titleEl = document.getElementById('serviceModalTitle');
  const btnText = document.getElementById('serviceBtnText');
  hideAlert(document.getElementById('serviceAlert'));
  const catSelect = document.getElementById('svcCategory');
  const grpSelect = document.getElementById('svcGroup');

  const wireCascade = () => {
    catSelect.onchange = () => populateGroupSelect(grpSelect, catSelect.value, null);
  };

  if (id) {
    let svc = null, parentGroupId = null, parentCatId = null;
    for (const cat of state.catalogue) {
      for (const grp of cat.groups) {
        const found = grp.services.find(s => s._id === id);
        if (found) { svc = found; parentGroupId = grp._id; parentCatId = cat._id; break; }
      }
      if (svc) break;
    }
    if (!svc) return;
    populateCategorySelect(catSelect, parentCatId);
    populateGroupSelect(grpSelect, parentCatId, parentGroupId);
    wireCascade();
    titleEl.textContent = 'Edit Specific Service';
    btnText.textContent = 'Save Changes';
    document.getElementById('svcName').value = svc.name || '';
    document.getElementById('svcDescription').value = svc.description || '';
    document.getElementById('svcActive').checked = svc.isActive !== false;
  } else {
    const defaultCatId = presetCategoryId || (state.catalogue[0] && state.catalogue[0]._id);
    populateCategorySelect(catSelect, defaultCatId);
    populateGroupSelect(grpSelect, defaultCatId, presetGroupId);
    wireCascade();
    titleEl.textContent = 'Add Specific Service';
    btnText.textContent = 'Add Service';
    document.getElementById('svcName').value = '';
    document.getElementById('svcDescription').value = '';
    document.getElementById('svcActive').checked = true;
  }
  document.getElementById('serviceModal').classList.add('open');
};

document.getElementById('saveServiceBtn').addEventListener('click', async () => {
  const alertEl = document.getElementById('serviceAlert');
  const btn = document.getElementById('saveServiceBtn');
  hideAlert(alertEl);

  const payload = {
    group: document.getElementById('svcGroup').value,
    name: document.getElementById('svcName').value.trim(),
    description: document.getElementById('svcDescription').value.trim(),
    isActive: document.getElementById('svcActive').checked,
  };
  if (!payload.group) { showAlert(alertEl, 'Please choose a parent group.'); return; }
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
// WEBSITE CMS EDITOR
// ═══════════════════════════════════════════════════════════════
async function loadCMSContent() {
  const wrap = document.getElementById('editorSections');
  if (state.siteContent) { renderCMS(); return; }
  wrap.innerHTML = '<div class="loading-overlay"><div class="big-spinner"></div><span>Loading content…</span></div>';
  try {
    const res = await api('GET', '/site-content');
    state.siteContent = res.data;
    renderCMS();
  } catch (err) {
    wrap.innerHTML = `<div class="state-msg"><span class="emoji">${icon('triangle-alert', 18)}</span>${esc(err.message)}</div>`;
  }
}

function renderCMS() {
  const c = state.siteContent;
  const wrap = document.getElementById('editorSections');
  wrap.innerHTML = `
    ${cmsSection('hero', `${icon('home', 18)} Hero Section`, `
      <div class="form-group"><label>Eyebrow Text (small text above headline)</label>
        <input type="text" id="cms-hero-eyebrow" value="${esc(c.hero?.eyebrow||'')}" /></div>
      <div class="form-group"><label>Main Headline</label>
        <textarea id="cms-hero-title" rows="3">${esc(c.hero?.title||'')}</textarea></div>
      <div class="form-group"><label>Description Paragraph</label>
        <textarea id="cms-hero-description" rows="3">${esc(c.hero?.description||'')}</textarea></div>
      <div class="form-group"><label>CTA Button Text</label>
        <input type="text" id="cms-hero-ctaText" value="${esc(c.hero?.ctaText||'')}" /></div>
      <button class="btn btn-primary btn-sm" onclick="saveCMSSection('hero',['eyebrow','title','description','ctaText'])">
        Save Hero Section
      </button>`)}

    ${cmsSection('about', `${icon('book-open', 18)} About Section`, `
      <div class="form-group"><label>Eyebrow Text</label>
        <input type="text" id="cms-about-eyebrow" value="${esc(c.about?.eyebrow||'')}" /></div>
      <div class="form-group"><label>Section Heading</label>
        <input type="text" id="cms-about-heading" value="${esc(c.about?.heading||'')}" /></div>
      <div class="form-group"><label>First Paragraph</label>
        <textarea id="cms-about-paragraph1" rows="3">${esc(c.about?.paragraph1||'')}</textarea></div>
      <div class="form-group"><label>Second Paragraph</label>
        <textarea id="cms-about-paragraph2" rows="3">${esc(c.about?.paragraph2||'')}</textarea></div>
      <button class="btn btn-primary btn-sm" onclick="saveCMSSection('about',['eyebrow','heading','paragraph1','paragraph2'])">
        Save About Section
      </button>`)}

    ${cmsSection('contact', `${icon('phone', 18)} Contact Information`, `
      <div class="form-row">
        <div class="form-group"><label>Display Phone</label>
          <input type="text" id="cms-contact-phone" value="${esc(c.contact?.phone||'')}" placeholder="081-6012-5533" /></div>
        <div class="form-group"><label>Raw Phone (for tel: links)</label>
          <input type="text" id="cms-contact-phoneRaw" value="${esc(c.contact?.phoneRaw||'')}" placeholder="08160125533" /></div>
      </div>
      <div class="form-group"><label>WhatsApp Number (with country code)</label>
        <input type="text" id="cms-contact-whatsapp" value="${esc(c.contact?.whatsapp||'')}" placeholder="+2348160125533" /></div>
      <div class="form-group"><label>Email Address</label>
        <input type="email" id="cms-contact-email" value="${esc(c.contact?.email||'')}" /></div>
      <div class="form-group"><label>Address</label>
        <input type="text" id="cms-contact-address" value="${esc(c.contact?.address||'')}" /></div>
      <button class="btn btn-primary btn-sm" onclick="saveCMSSection('contact',['phone','phoneRaw','whatsapp','email','address'])">
        Save Contact Info
      </button>`)}

    ${cmsSection('company', `${icon('building-2', 18)} Company Details`, `
      <div class="form-group"><label>Company Name</label>
        <input type="text" id="cms-company-name" value="${esc(c.company?.name||'')}" /></div>
      <div class="form-group"><label>Tagline</label>
        <input type="text" id="cms-company-tagline" value="${esc(c.company?.tagline||'')}" /></div>
      <div class="form-group"><label>Registration Number (optional)</label>
        <input type="text" id="cms-company-registrationNumber" value="${esc(c.company?.registrationNumber||'')}" /></div>
      <button class="btn btn-primary btn-sm" onclick="saveCMSSection('company',['name','tagline','registrationNumber'])">
        Save Company Details
      </button>`)}
  `;

  // Accordion toggle
  document.querySelectorAll('.editor-section-header').forEach(header => {
    header.addEventListener('click', () => {
      const section = header.closest('.editor-section');
      const body    = section.querySelector('.editor-section-body');
      const isOpen  = body.classList.contains('open');
      document.querySelectorAll('.editor-section-body').forEach(b => b.classList.remove('open'));
      document.querySelectorAll('.editor-section').forEach(s => s.classList.remove('expanded'));
      if (!isOpen) { body.classList.add('open'); section.classList.add('expanded'); }
    });
  });
  // Open first section by default
  const firstBody = document.querySelector('.editor-section-body');
  if (firstBody) { firstBody.classList.add('open'); firstBody.closest('.editor-section').classList.add('expanded'); }

  // Sub-admins can view the Website Editor but not edit it — switch every
  // control off and show a clear notice.
  if (!isMainAdmin()) {
    wrap.classList.add('cms-locked');
    wrap.querySelectorAll('input, textarea, select, button').forEach((el) => { el.disabled = true; });
    wrap.insertAdjacentHTML('afterbegin',
      `<div class="restricted-banner">${icon('lock', 16)} The Website Editor is available to the main admin only. You can view the content, but editing is switched off for your account.</div>`);
  }
}

function cmsSection(id, title, content) {
  return `
    <div class="editor-section" id="cms-section-${id}">
      <div class="editor-section-header">
        <h3 style="display:flex;align-items:center;gap:8px;">${title}</h3>
        <svg class="chevron" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="6 9 12 15 18 9"/></svg>
      </div>
      <div class="editor-section-body">
        ${content}
        <div class="inline-alert" id="cms-alert-${id}" style="margin-top:12px;"></div>
      </div>
    </div>`;
}

window.saveCMSSection = async (section, fields) => {
  if (!requireAdmin()) return;
  const alert = document.getElementById(`cms-alert-${section}`);
  hideAlert(alert);
  const data = {};
  fields.forEach(f => {
    const el = document.getElementById(`cms-${section}-${f}`);
    if (el) data[f] = el.value;
  });
  try {
    const res = await api('PATCH', '/admin/site-content', { section, data });
    state.siteContent = res.data;
    showAlert(alert, '✓ Saved! Changes are now live on your website.', 'success');
    toast(`${section.charAt(0).toUpperCase() + section.slice(1)} section updated`, 'success');
  } catch (err) {
    showAlert(alert, err.message, 'error');
    toast(err.message, 'error');
  }
};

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
function openConfirm(title, message, onConfirm) {
  document.getElementById('confirmTitle').textContent   = title;
  document.getElementById('confirmMessage').textContent = message;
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
          <td>${esc(j.specificService?.name || '—')}</td>
          <td>${esc(j.assignedWorker?.name || j.technician || '—')}</td>
          <td>${j.appointmentDate ? fmtDate(j.appointmentDate) : fmtDate(j.updatedAt)}</td>
          <td style="font-weight:700;color:#16a34a;">${j.jobPrice != null ? fmtNaira(j.jobPrice) : '—'}</td>
        </tr>`).join('');

    const allRows = jobs.map((j, i) => `
      <tr>
        <td>${i + 1}</td>
        <td>${esc(j.name)}</td>
        <td>${esc(j.phone)}</td>
        <td>${esc(j.specificService?.name || '—')}</td>
        <td>${esc(j.assignedWorker?.name || j.technician || '—')}</td>
        <td>${badgeHtml(j.status)}</td>
        <td>${j.appointmentDate ? fmtDate(j.appointmentDate) : '—'}</td>
        <td style="font-weight:600;">${j.jobPrice != null ? fmtNaira(j.jobPrice) : '—'}</td>
      </tr>`).join('');

    out.innerHTML = `
      <div id="printableReport">
        <!-- Report Header -->
        <div style="display:flex;align-items:flex-start;justify-content:space-between;flex-wrap:wrap;gap:16px;margin-bottom:24px;">
          <div>
            <h2 style="font-size:22px;font-weight:800;margin:0 0 4px;">EBUTECH Global Hub Innovation</h2>
            <p style="color:var(--gray);font-size:13px;margin:0;">Monthly Service Report — <strong>${esc(period.label)}</strong></p>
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
          ${icon('circle-check', 18)} Completed Jobs — Proof of Work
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
    const map = { o: 'overview', r: 'requests', t: 'testimonials', c: 'services', m: 'reports', w: 'website', s: 'settings' };
    if (map[e.key]) { switchTab(map[e.key]); gPressed = false; }
  }
});

// ═══════════════════════════════════════════════════════════════
// SETTINGS — populate session info & clear all
// ═══════════════════════════════════════════════════════════════
function populateSettings() {
  if (!state.admin) return;
  const set = (id, val) => { const el = document.getElementById(id); if (el) el.textContent = val || '—'; };
  set('settingsName',  state.admin.name);
  set('settingsRole',  ROLE_LABEL[state.admin.role] || state.admin.role);
  set('settingsEmail', state.admin.email);
  set('settingsLoginTime', new Date().toLocaleString('en-NG', { day:'numeric', month:'short', year:'numeric', hour:'2-digit', minute:'2-digit' }));
}

// Populate when settings tab opens
document.querySelectorAll('.nav-item').forEach(btn => {
  if (btn.dataset.tab === 'settings') {
    btn.addEventListener('click', () => setTimeout(populateSettings, 50));
  }
});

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
// MODAL UTILS
// ═══════════════════════════════════════════════════════════════
function closeModal(id) { document.getElementById(id).classList.remove('open'); }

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
    ['requestModal','workerModal','testimonialModal','categoryModal','groupModal','serviceModal','confirmModal','applicationModal'].forEach(id => closeModal(id));
    if (wasOpen) loadOverview();
  }
});

// ═══════════════════════════════════════════════════════════════
// PROFESSIONAL APPLICATIONS
// ═══════════════════════════════════════════════════════════════
state.applications = { page: 1, pages: 1, total: 0, data: [], filters: { status: '', profession: '', search: '' } };

const APP_PROFESSIONS = [
  'Electrical Engineer','Solar Engineer','CCTV Technician','Network Engineer','Mechanical Engineer',
  'Civil Engineer','Plumber','HVAC Technician','Air Conditioning Technician','Carpenter','Welder',
  'Fabricator','Generator Technician','Painter','POP Installer','Tiler','Mason','Borehole Technician',
  'Furniture Installer','Facility Manager','Industrial Technician','Instrumentation Technician',
  'Automation Technician','Heavy Equipment Operator','Marine Technician','Safety Officer (HSE)',
  'Cleaner','Security Personnel','Driver','General Technician','Other',
];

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
  if (profSel) profSel.innerHTML = '<option value="">All Professions</option>' +
    APP_PROFESSIONS.map(p => `<option value="${esc(p)}">${esc(p)}</option>`).join('');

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
    return `
    <tr onclick="window.openApplicationModal('${a._id}')">
      <td><div class="td-name">${esc(name)}</div><div class="td-sub">${esc(a.email)}</div></td>
      <td>${esc(prof || '—')}</td>
      <td>${a.yearsOfExperience != null ? esc(a.yearsOfExperience) + ' yr' : '—'}</td>
      <td>${appBadge(a.status)}</td>
      <td>${fmtDate(a.createdAt)}</td>
    </tr>`;
  }).join('');
  wrap.innerHTML = `
    <table class="data-table">
      <thead><tr><th>Applicant</th><th>Profession</th><th>Exp.</th><th>Status</th><th>Applied</th></tr></thead>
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
  return `<div class="detail-item"><div class="detail-label">${esc(label)}</div><div class="detail-value">${value == null || value === '' ? '—' : esc(String(value))}</div></div>`;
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
      <span class="detail-value" style="font-weight:600;">${esc(prof || '')}</span>
      <span class="detail-label" style="margin-left:auto;">Applied ${fmtTime(a.createdAt)}</span>
    </div>

    ${sect('Personal', grid([
      di('Full name', name), di('Date of birth', a.dateOfBirth ? fmtDate(a.dateOfBirth) : '—'),
      di('Gender', a.gender), di('Nationality', a.nationality),
      di('State', a.stateOfResidence), di('LGA', a.lga),
      di('Phone', a.phone), di('Alt. phone', a.altPhone),
      di('Email', a.email), di('Expected income', a.expectedMonthlyIncome),
      `<div class="detail-item full">${'' }<div class="detail-label">Residential address</div><div class="detail-value">${esc(a.residentialAddress || '—')}</div></div>`,
    ]))}

    ${sect('Professional', grid([
      di('Profession', prof), di('Experience', a.yearsOfExperience != null ? a.yearsOfExperience + ' years' : '—'),
      di('Employment status', a.employmentStatus), di('Availability', a.availability),
      di('Works weekends', a.canWorkWeekends), di('Owns tools', a.ownsTools),
      di('Worked with customers', a.workedWithCustomers), di('Willing to travel', a.willingToTravel),
    ]) + (a.toolsDescription ? `<div class="detail-item full"><div class="detail-label">Tools</div><div class="detail-value">${esc(a.toolsDescription)}</div></div>` : ''))}

    ${screening ? sect('Screening', grid([screening])) : ''}

    ${sect('Identity verification', grid([
      di('ID type', a.identity && a.identity.idType), di('ID number', a.identity && a.identity.idNumber),
      di('Selfie check', (sv.status || 'not_started').replace(/_/g, ' ')), di('Provider', sv.provider),
    ]) + (selfie ? `<div style="margin-top:12px;"><div class="detail-label" style="margin-bottom:6px;">Live selfie</div><img class="app-selfie" src="/api/admin/applications/${a._id}/documents/${selfie._id}" alt="Applicant selfie"/></div>` : ''))}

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
      `<div class="detail-item full"><div class="detail-label">Address</div><div class="detail-value">${esc(a.guarantor.residentialAddress || '—')}</div></div>`,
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
      <button class="btn btn-outline" onclick="window.print()">Print</button>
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
    toast('Status updated — applicant notified by email.', 'success');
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
      toast('Test email failed — see details.', 'error');
    } finally {
      btn.disabled = false;
      txt.textContent = orig;
    }
  });
})();

// ═══════════════════════════════════════════════════════════════
// START
// ═══════════════════════════════════════════════════════════════
boot();

})();
