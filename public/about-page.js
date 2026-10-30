/* ============================================================
   EBUTECH — About page: core values carousel
   Auto-cycling, infinite loop, smooth slide. Swipe/drag on touch,
   arrows + dots, pauses on interaction and resumes automatically.
   ============================================================ */
(function () {
  'use strict';

  var carousel = document.getElementById('valuesCarousel');
  if (!carousel) return;

  var track = document.getElementById('valuesTrack');
  var dots = Array.prototype.slice.call(document.getElementById('valuesDots').children);
  var prevBtn = document.getElementById('valuesPrev');
  var nextBtn = document.getElementById('valuesNext');

  var real = dots.length;                 // number of real values
  var total = track.children.length;      // real + 1 clone (of the first)
  var index = 0;
  var animating = false;
  var AUTO_MS = 3800;
  var timer = null;
  var reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  var EASE = 'transform 0.6s cubic-bezier(0.16, 1, 0.3, 1)';

  function setX(i, withTransition) {
    track.style.transition = (withTransition === false) ? 'none' : EASE;
    track.style.transform = 'translateX(' + (-i * 100) + '%)';
  }
  function updateDots() {
    var active = ((index % real) + real) % real;
    dots.forEach(function (d, k) { d.classList.toggle('active', k === active); });
  }
  function go(i) {
    if (animating) return;
    animating = true;
    index = i;
    setX(index, true);
    updateDots();
  }

  track.addEventListener('transitionend', function () {
    animating = false;
    if (index === total - 1) {     // reached the clone → snap to the real first
      index = 0;
      setX(0, false);
      updateDots();
    }
  });

  function next() { go(index + 1); }
  function prev() {
    if (animating) return;
    if (index <= 0) {
      // jump instantly to the clone, then slide back one for a seamless wrap
      setX(total - 1, false);
      void track.offsetWidth;      // force reflow so the jump paints first
      index = total - 1;
      go(total - 2);
    } else {
      go(index - 1);
    }
  }

  function start() { if (reduce) return; stop(); timer = setInterval(next, AUTO_MS); }
  function stop() { if (timer) { clearInterval(timer); timer = null; } }
  function bump() { stop(); setTimeout(start, 6000); } // resume after interaction

  dots.forEach(function (d, k) {
    d.addEventListener('click', function () {
      if (!animating && k !== ((index % real) + real) % real) { index = k; setX(index, true); updateDots(); }
      bump();
    });
  });
  if (nextBtn) nextBtn.addEventListener('click', function () { next(); bump(); });
  if (prevBtn) prevBtn.addEventListener('click', function () { prev(); bump(); });

  // Pause on hover (desktop)
  carousel.addEventListener('mouseenter', stop);
  carousel.addEventListener('mouseleave', start);

  // Swipe / drag
  var startX = 0, dx = 0, dragging = false, w = 1;
  function down(x) { if (animating) return; dragging = true; startX = x; dx = 0; w = carousel.clientWidth || 1; stop(); carousel.classList.add('dragging'); }
  function moveTo(x) { if (!dragging) return; dx = x - startX; track.style.transform = 'translateX(calc(' + (-index * 100) + '% + ' + dx + 'px))'; }
  function upTo() {
    if (!dragging) return;
    dragging = false; carousel.classList.remove('dragging');
    var threshold = w * 0.18;
    if (dx < -threshold) next();
    else if (dx > threshold) prev();
    else setX(index, true);
    dx = 0; bump();
  }
  carousel.addEventListener('touchstart', function (e) { down(e.touches[0].clientX); }, { passive: true });
  carousel.addEventListener('touchmove', function (e) { moveTo(e.touches[0].clientX); }, { passive: true });
  carousel.addEventListener('touchend', upTo);
  carousel.addEventListener('touchcancel', upTo);
  carousel.addEventListener('mousedown', function (e) { down(e.clientX); });
  window.addEventListener('mousemove', function (e) { if (dragging) { e.preventDefault(); moveTo(e.clientX); } });
  window.addEventListener('mouseup', upTo);

  // Pause when the tab is hidden
  document.addEventListener('visibilitychange', function () { if (document.hidden) stop(); else start(); });

  setX(0, false);
  updateDots();
  start();
})();
