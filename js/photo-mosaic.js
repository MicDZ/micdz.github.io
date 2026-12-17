/* Shared mosaic packer (travel gallery + homepage photo preview).
 *
 *   PhotoMosaic.pack(container, cols)
 *
 * Lays out the container's <figure data-ar="w/h"> children on a CSS grid with
 * `cols` columns and square rows. Each tile spans cells according to its shape so
 * portrait and landscape photos get similar area. Tiles are placed first-fit;
 * each has two size options, and a fixed-seed search keeps the gap-free layout
 * that crops the thumbnails least. Leftover gaps are filled by stretching tiles. */
(function () {
  if (window.PhotoMosaic) return;

  function options(ar) {
    if (ar >= 1.7) return [[4, 2], [6, 3]];
    if (ar >= 1.2) return [[3, 2], [4, 3]];
    if (ar >= 0.85) return [[2, 2], [3, 3]];
    if (ar >= 0.62) return [[2, 3], [2, 4]];
    return [[2, 4], [2, 3]];
  }

  function place(list, cols) {
    var occ = [];
    var out = [];
    function free(r, c) { return !(occ[r] && occ[r][c]); }
    function set(r, c) { (occ[r] = occ[r] || [])[c] = 1; }

    list.forEach(function (entry) {
      var w = Math.min(entry[0], cols), h = entry[1], idx = entry[2];
      for (var r = 0; ; r++) {
        for (var c = 0; c + w <= cols; c++) {
          var ok = true;
          for (var i = 0; i < h && ok; i++) for (var j = 0; j < w && ok; j++) ok = free(r + i, c + j);
          if (ok) {
            for (var i2 = 0; i2 < h; i2++) for (var j2 = 0; j2 < w; j2++) set(r + i2, c + j2);
            out.push({ r: r, c: c, w: w, h: h, idx: idx });
            return;
          }
        }
      }
    });

    var rows = 0;
    out.forEach(function (t) { rows = Math.max(rows, t.r + t.h); });

    function rowFree(r, c0, w) { for (var j = 0; j < w; j++) if (!free(r, c0 + j)) return false; return true; }
    function colFree(c, r0, h) { for (var i = 0; i < h; i++) if (!free(r0 + i, c)) return false; return true; }

    // Stretch tiles into leftover gaps (down, right, up, left).
    for (var changed = true; changed;) {
      changed = false;
      out.forEach(function (t) {
        var k;
        if (t.r + t.h < rows && rowFree(t.r + t.h, t.c, t.w)) { for (k = 0; k < t.w; k++) set(t.r + t.h, t.c + k); t.h++; changed = true; }
        if (t.c + t.w < cols && colFree(t.c + t.w, t.r, t.h)) { for (k = 0; k < t.h; k++) set(t.r + k, t.c + t.w); t.w++; changed = true; }
        if (t.r > 0 && rowFree(t.r - 1, t.c, t.w)) { t.r--; t.h++; for (k = 0; k < t.w; k++) set(t.r, t.c + k); changed = true; }
        if (t.c > 0 && colFree(t.c - 1, t.r, t.h)) { t.c--; t.w++; for (k = 0; k < t.h; k++) set(t.r + k, t.c); changed = true; }
      });
    }

    var holes = 0;
    for (var r = 0; r < rows; r++) for (var c = 0; c < cols; c++) if (free(r, c)) holes++;
    return { out: out, holes: holes };
  }

  function pack(container, cols) {
    container.style.setProperty('--cols', cols);
    var figs = Array.prototype.slice.call(container.querySelectorAll('figure'));
    if (!figs.length) return;
    var opts = figs.map(function (f) { return options(Number(f.getAttribute('data-ar')) || 1.5); });

    var seed = 7;
    function rand() { seed = (seed * 16807) % 2147483647; return seed / 2147483647; }

    var best = null;
    for (var trial = 0; trial < 400; trial++) {
      var pick = opts.map(function () { return trial === 0 || rand() < 0.8 ? 0 : 1; });
      var order = figs.map(function (_, i) { return i; });
      if (trial > 0) {
        for (var i = 0; i + 1 < order.length; i++) {
          if (rand() < 0.15) { var tmp = order[i]; order[i] = order[i + 1]; order[i + 1] = tmp; }
        }
      }
      var res = place(order.map(function (idx) { return opts[idx][pick[idx]].concat(idx); }), cols);
      var moved = 0, bigger = 0;
      order.forEach(function (v, i) { if (v !== i) moved++; });
      pick.forEach(function (k) { bigger += k; });
      var score = res.holes * 1000 + bigger * 2 + moved;
      if (!best || score < best.score) best = { out: res.out, score: score };
      if (best.score === 0) break;
    }

    best.out.forEach(function (t) {
      var f = figs[t.idx];
      f.style.gridColumn = (t.c + 1) + ' / span ' + t.w;
      f.style.gridRow = (t.r + 1) + ' / span ' + t.h;
    });
  }

  window.PhotoMosaic = { pack: pack };
})();
