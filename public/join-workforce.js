/* ============================================================
   EBUTECH – Join Workforce (landing)
   "Apply Now" → shows a brief loading animation, then routes
   to the multi-step application wizard at /apply.
   ============================================================ */
(function () {
  'use strict';
  var btn = document.getElementById('jwApplyNow');
  var loader = document.getElementById('jwLoader');
  if (!btn || !loader) return;

  btn.addEventListener('click', function (e) {
    e.preventDefault();
    loader.classList.add('show');
    loader.removeAttribute('aria-hidden');
    // Let the animation play, then navigate.
    setTimeout(function () { window.location.href = '/apply'; }, 1300);
  });

  // If the user comes back via the browser's back button, hide the loader.
  window.addEventListener('pageshow', function () {
    loader.classList.remove('show');
    loader.setAttribute('aria-hidden', 'true');
  });
})();
