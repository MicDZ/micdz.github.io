/* Shared full-screen photo viewer used by the travel gallery and the photo map.
 *
 *   PhotoLightbox.open(photos, index, { onChange(photo, i), onClose() })
 *
 * `photos` are entries from /assets/maps/locations.json. The viewer DOM is
 * created on first use, so any page can call it. */
(function () {
  if (window.PhotoLightbox) return;

  function pad2(n) { return String(n).padStart(2, '0'); }

  function formatDate(value) {
    if (!value) return '';
    var d = new Date(value);
    if (isNaN(d.getTime())) return '';
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
  }

  function formatDateTime(value) {
    var date = formatDate(value);
    if (!date) return '';
    var d = new Date(value);
    return date + ' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes());
  }

  function trimNum(n, digits) {
    return n.toFixed(digits).replace(/\.0+$/, '').replace(/(\.\d*?)0+$/, '$1');
  }

  function formatExposure(value) {
    var n = Number(value);
    if (!isFinite(n) || n <= 0) return '';
    if (n >= 1) return trimNum(n, 1) + 's';
    return '1/' + Math.round(1 / n) + 's';
  }

  function positive(value) {
    var n = Number(value);
    return isFinite(n) && n > 0 ? n : 0;
  }

  function metaText(photo) {
    var p = photo || {};
    var f = positive(p.f_number);
    var focal = positive(p.focal_length);
    return [
      formatDateTime(p.shot_time),
      p.camera_model || '',
      focal ? trimNum(focal, 1) + 'mm' : '',
      f ? 'f/' + trimNum(f, 1) : '',
      formatExposure(p.exposure_time),
      p.iso ? 'ISO ' + p.iso : ''
    ].filter(Boolean).join(' · ');
  }

  function escapeHtml(text) {
    return String(text == null ? '' : text)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  var lb = null, img, titleEl, countEl, exifEl;
  var list = [], current = -1, opts = {};

  function build() {
    lb = document.createElement('div');
    lb.className = 'travel-lightbox';
    lb.setAttribute('role', 'dialog');
    lb.setAttribute('aria-modal', 'true');
    lb.setAttribute('aria-label', 'Photo viewer');
    lb.setAttribute('aria-hidden', 'true');
    lb.innerHTML =
      '<div class="stage">' +
        '<img alt="">' +
        '<button type="button" class="prev" aria-label="Previous photo">&lsaquo;</button>' +
        '<button type="button" class="next" aria-label="Next photo">&rsaquo;</button>' +
        '<button type="button" class="close" aria-label="Close">&times;</button>' +
      '</div>' +
      '<div class="meta">' +
        '<div><strong></strong> <span class="count"></span></div>' +
        '<div class="exif"></div>' +
      '</div>';
    document.body.appendChild(lb);

    img = lb.querySelector('.stage img');
    titleEl = lb.querySelector('.meta strong');
    countEl = lb.querySelector('.meta .count');
    exifEl = lb.querySelector('.meta .exif');

    lb.querySelector('.close').onclick = close;
    lb.querySelector('.prev').onclick = function (e) { e.stopPropagation(); show(current - 1); };
    lb.querySelector('.next').onclick = function (e) { e.stopPropagation(); show(current + 1); };
    lb.addEventListener('click', function (e) {
      if (e.target === lb || e.target.classList.contains('stage')) close();
    });
    document.addEventListener('keydown', function (e) {
      if (!lb.classList.contains('open')) return;
      if (e.key === 'Escape') close();
      if (e.key === 'ArrowLeft') show(current - 1);
      if (e.key === 'ArrowRight') show(current + 1);
    });

    // Swipe on touch screens.
    var x0 = null;
    lb.addEventListener('touchstart', function (e) { x0 = e.touches[0].clientX; }, { passive: true });
    lb.addEventListener('touchend', function (e) {
      if (x0 === null) return;
      var dx = e.changedTouches[0].clientX - x0;
      if (Math.abs(dx) > 50) show(current + (dx < 0 ? 1 : -1));
      x0 = null;
    });
  }

  function show(i) {
    if (!list.length) return;
    current = (i + list.length) % list.length;
    var p = list[current];
    img.src = p.photo_src;
    img.alt = p.place_name || p.name || '';
    titleEl.textContent = p.place_name || p.name || '';
    exifEl.textContent = metaText(p);
    countEl.textContent = list.length > 1 ? (current + 1) + ' / ' + list.length : '';
    var multi = list.length > 1;
    lb.querySelector('.prev').hidden = !multi;
    lb.querySelector('.next').hidden = !multi;
    // Preload neighbours for smooth arrow navigation.
    if (multi) {
      [1, -1].forEach(function (d) {
        var n = list[(current + d + list.length) % list.length];
        if (n) new Image().src = n.photo_src;
      });
    }
    if (typeof opts.onChange === 'function') opts.onChange(p, current);
  }

  function open(photos, index, options) {
    if (!lb) build();
    list = Array.isArray(photos) ? photos : [];
    opts = options || {};
    if (!list.length) return;
    lb.classList.add('open');
    lb.setAttribute('aria-hidden', 'false');
    document.body.style.overflow = 'hidden';
    show(index || 0);
  }

  function close() {
    if (!lb || !lb.classList.contains('open')) return;
    lb.classList.remove('open');
    lb.setAttribute('aria-hidden', 'true');
    document.body.style.overflow = '';
    img.removeAttribute('src');
    if (typeof opts.onClose === 'function') opts.onClose();
  }

  window.PhotoLightbox = {
    open: open,
    close: close,
    isOpen: function () { return !!lb && lb.classList.contains('open'); },
    metaText: metaText,
    formatDate: formatDate,
    escapeHtml: escapeHtml
  };
})();
