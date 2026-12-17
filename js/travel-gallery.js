(function () {
  var grid = document.getElementById('travelGalleryGrid');
  var LB = window.PhotoLightbox;
  if (!grid || !LB || !window.PhotoMosaic) return;

  var emptyEl = document.getElementById('travelGalleryEmpty');
  var moreBtn = document.getElementById('travelGalleryMore');
  var sentinel = document.getElementById('travelGallerySentinel');
  var escapeHtml = LB.escapeHtml;

  var items = [];

  function photoKey(photo) {
    return String(photo.name || photo.id);
  }

  /* ---------- batched render ----------
   * Photos are rendered in batches. Each batch is its own mosaic block, packed
   * independently, so appending a batch never moves tiles already on screen.
   * The next batch loads when the sentinel nears the viewport (or via the
   * "Load more" button). */

  var BATCH_SIZE = 24;
  var rendered = 0;
  var observer = null;

  function figureHtml(photo, i) {
    var place = photo.place_name || '';
    var date = LB.formatDate(photo.shot_time);
    var ar = photo.width && photo.height ? photo.width / photo.height : 1.5;
    return (
      '<figure tabindex="0" data-index="' + i + '" data-ar="' + ar + '">' +
        '<img src="' + escapeHtml(photo.photo_src) + '" alt="' + escapeHtml(place || photo.name || 'photo') + '" loading="lazy" decoding="async">' +
        '<figcaption>' + escapeHtml(place) + (date ? '<span>' + escapeHtml(date) + '</span>' : '') + '</figcaption>' +
      '</figure>'
    );
  }

  function updateMore() {
    var left = items.length - rendered;
    if (moreBtn) {
      moreBtn.hidden = left <= 0;
      moreBtn.textContent = 'Load more (' + left + ' left)';
    }
    if (left <= 0 && observer) {
      observer.disconnect();
      observer = null;
    }
  }

  function renderNextBatch() {
    if (rendered >= items.length) return;
    var end = Math.min(rendered + BATCH_SIZE, items.length);
    var block = document.createElement('div');
    block.className = 'travel-mosaic';
    var html = '';
    for (var i = rendered; i < end; i++) html += figureHtml(items[i], i);
    block.innerHTML = html;
    grid.appendChild(block);
    pack(block);
    rendered = end;
    updateMore();
  }

  function render() {
    if (emptyEl) emptyEl.hidden = items.length > 0;
    grid.innerHTML = '';
    rendered = 0;
    renderNextBatch();

    if (sentinel && 'IntersectionObserver' in window) {
      observer = new IntersectionObserver(function (entries) {
        if (entries.some(function (e) { return e.isIntersecting; })) renderNextBatch();
      }, { rootMargin: '600px 0px' });
      observer.observe(sentinel);
    }
    updateMore();
  }

  /* ---------- mosaic layout (photo-mosaic.js) ---------- */

  var lastCols = 0;
  function currentCols() {
    // 12 columns on wide containers (about four photos per row), 6 on phones.
    return grid.clientWidth < 560 ? 6 : 12;
  }

  function pack(block) {
    lastCols = currentCols();
    window.PhotoMosaic.pack(block, lastCols);
  }

  var resizeTimer = null;
  window.addEventListener('resize', function () {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(function () {
      if (currentCols() !== lastCols) {
        Array.prototype.forEach.call(grid.querySelectorAll('.travel-mosaic'), pack);
      }
    }, 150);
  });

  /* ---------- lightbox ---------- */

  function open(i) {
    LB.open(items, i, {
      onChange: function (p) {
        history.replaceState(null, '', '#' + encodeURIComponent(photoKey(p)));
      },
      onClose: function () {
        history.replaceState(null, '', location.pathname + location.search);
      }
    });
  }

  grid.addEventListener('click', function (e) {
    var f = e.target && e.target.closest ? e.target.closest('figure') : null;
    if (f) open(Number(f.getAttribute('data-index')));
  });
  grid.addEventListener('keydown', function (e) {
    if (e.key !== 'Enter') return;
    var f = e.target && e.target.closest ? e.target.closest('figure') : null;
    if (f) open(Number(f.getAttribute('data-index')));
  });

  if (moreBtn) moreBtn.addEventListener('click', renderNextBatch);

  /* ---------- data ---------- */

  fetch('/assets/maps/locations.json')
    .then(function (res) {
      if (!res.ok) throw new Error('Failed to load locations.json');
      return res.json();
    })
    .then(function (data) {
      var list = Array.isArray(data && data.locations) ? data.locations : [];
      items = list.slice().sort(function (a, b) {
        var ta = a && a.shot_time ? new Date(a.shot_time).getTime() : 0;
        var tb = b && b.shot_time ? new Date(b.shot_time).getTime() : 0;
        return tb - ta;
      });
      render();
      // Deep link: /travel/#<photo-name> opens that photo.
      var hash = decodeURIComponent(location.hash.slice(1));
      if (hash) {
        var at = items.findIndex(function (p) { return photoKey(p) === hash; });
        if (at >= 0) open(at);
      }
    })
    .catch(function () {
      grid.innerHTML = '';
      if (moreBtn) moreBtn.hidden = true;
      if (emptyEl) {
        emptyEl.textContent = 'Failed to load gallery data.';
        emptyEl.hidden = false;
      }
    });
})();
