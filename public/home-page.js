/* ============================================================
   EBUTECH — Home page interactions
   1) Scroll-enter reveal for [data-animate] (fade + rise + scale)
   2) Count-up animation for the stat numbers
   3) FAQ accordion (smooth expand, single item open at a time)
   ============================================================ */
(function () {
  'use strict';

  var reduce = window.matchMedia &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  /* ---------- 1) Reveal on scroll ---------- */
  var revealEls = Array.prototype.slice.call(document.querySelectorAll('[data-animate]'));

  if (revealEls.length) {
    if (reduce || !('IntersectionObserver' in window)) {
      revealEls.forEach(function (el) { el.classList.add('in'); });
    } else {
      var revealObs = new IntersectionObserver(function (entries, obs) {
        entries.forEach(function (entry) {
          if (entry.isIntersecting) {
            entry.target.classList.add('in');
            obs.unobserve(entry.target);
          }
        });
      }, { threshold: 0.18, rootMargin: '0px 0px -8% 0px' });
      revealEls.forEach(function (el) { revealObs.observe(el); });
    }
  }

  /* ---------- 2) Count-up stats ---------- */
  var nums = Array.prototype.slice.call(document.querySelectorAll('.stat-num[data-count]'));

  function easeOut(t) { return 1 - Math.pow(1 - t, 3); }

  function countUp(el) {
    var target = parseFloat(el.getAttribute('data-count')) || 0;
    var suffix = el.getAttribute('data-suffix') || '';
    if (reduce) { el.textContent = target + suffix; return; }

    var duration = 1600;
    var startTime = null;

    function tick(now) {
      if (startTime === null) startTime = now;
      var p = Math.min((now - startTime) / duration, 1);
      var value = Math.round(target * easeOut(p));
      el.textContent = value + suffix;
      if (p < 1) requestAnimationFrame(tick);
      else el.textContent = target + suffix;
    }
    requestAnimationFrame(tick);
  }

  if (nums.length) {
    if (reduce || !('IntersectionObserver' in window)) {
      nums.forEach(countUp);
    } else {
      var numObs = new IntersectionObserver(function (entries, obs) {
        entries.forEach(function (entry) {
          if (entry.isIntersecting) {
            countUp(entry.target);
            obs.unobserve(entry.target);
          }
        });
      }, { threshold: 0.5 });
      nums.forEach(function (el) { numObs.observe(el); });
    }
  }

  /* ---------- 3) Step 1 request slider (auto, back and forth) ---------- */
  var slider = document.getElementById('reqSlider');
  if (slider) {
    var track = slider.querySelector('.phone-track');
    var dots = Array.prototype.slice.call(slider.querySelectorAll('.phone-dot'));
    var count = dots.length;
    var cur = 0;
    var slideTimer = null;

    function showSlide(i) {
      cur = i;
      track.style.transform = 'translateX(-' + (i * 50) + '%)';
      dots.forEach(function (d, k) { d.classList.toggle('is-active', k === i); });
    }
    function nextSlide() { showSlide((cur + 1) % count); }
    function playSlider() { if (reduce) return; stopSlider(); slideTimer = setInterval(nextSlide, 2600); }
    function stopSlider() { if (slideTimer) { clearInterval(slideTimer); slideTimer = null; } }

    document.addEventListener('visibilitychange', function () {
      if (document.hidden) stopSlider(); else playSlider();
    });

    if ('IntersectionObserver' in window) {
      new IntersectionObserver(function (entries) {
        entries.forEach(function (entry) {
          if (entry.isIntersecting) playSlider(); else stopSlider();
        });
      }, { threshold: 0.3 }).observe(slider);
    } else {
      playSlider();
    }
  }

  /* ---------- 4) FAQ accordion ---------- */
  var faqList = document.getElementById('faqList');
  if (faqList) {
    var items = Array.prototype.slice.call(faqList.querySelectorAll('.faq-item'));
    items.forEach(function (item) {
      var btn = item.querySelector('.faq-q');
      if (!btn) return;
      btn.addEventListener('click', function () {
        var isOpen = item.classList.contains('open');
        // close every item first (single-open behaviour)
        items.forEach(function (other) { other.classList.remove('open'); });
        if (!isOpen) item.classList.add('open');
      });
    });
  }
})();
