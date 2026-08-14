/**
 * BinWise.ui — presentation layer.
 *
 * Thin DOM glue between the app state (BinWise.main) and the static markup in
 * index.html. Everything here is class-toggling and text injection; there is no
 * business logic. All styling is Tailwind utility classes.
 *
 * Public API (attached to window.BinWise.ui):
 *   showPermission(errorObj, onRetry) / hidePermission()
 *   showLoading(label) / hideLoading()
 *   toast(message)
 *   setMode('barcode' | 'object')
 *   openResult(payload, onOpenChange) -> Promise (resolves when the sheet closes)
 *   closeResult()
 */
(function (root) {
  'use strict';

  var NS = (root.BinWise = root.BinWise || {});

  function el(id) { return document.getElementById(id); }

  var els = {
    permission: el('permission-screen'),
    permissionIcon: el('permission-icon'),
    permissionTitle: el('permission-title'),
    permissionMessage: el('permission-message'),
    permissionRetry: el('permission-retry'),
    loadingBox: el('loading-box'),
    loadingLabel: el('loading-label'),
    toast: el('toast'),
    captureBtn: el('capture-btn'),
    modeHint: el('mode-hint'),
    scanLine: el('scan-line'),
    viewfinder: el('viewfinder'),
    backdrop: el('result-backdrop'),
    sheet: el('result-sheet'),
    handle: el('sheet-handle'),
    header: el('result-header'),
    binLabel: el('result-bin-label'),
    binTitle: el('result-bin-title'),
    binIcon: el('result-bin-icon'),
    itemName: el('result-item-name'),
    note: el('result-note'),
    source: el('result-source'),
    sourceDetail: el('result-source-detail'),
    doneBtn: el('result-done'),
  };

  /* ------------------------------------------------------------------ *
   * Permission / error screen
   * ------------------------------------------------------------------ */

  var retryHandler = null;

  function showPermission(err, onRetry) {
    retryHandler = onRetry;
    els.permissionIcon.textContent = err.icon || '📷';
    els.permissionTitle.textContent = err.title || 'Camera unavailable';
    els.permissionMessage.textContent = err.message || '';
    els.permission.classList.remove('hidden');
    els.permission.classList.add('flex');
  }

  function hidePermission() {
    els.permission.classList.add('hidden');
    els.permission.classList.remove('flex');
  }

  els.permissionRetry.addEventListener('click', function () {
    hidePermission();
    if (typeof retryHandler === 'function') retryHandler();
  });

  /* ------------------------------------------------------------------ *
   * In-box loading spinner
   * ------------------------------------------------------------------ */

  function showLoading(label) {
    if (label) els.loadingLabel.textContent = label;
    els.loadingBox.classList.remove('hidden');
    els.loadingBox.classList.add('flex');
  }

  function hideLoading() {
    els.loadingBox.classList.add('hidden');
    els.loadingBox.classList.remove('flex');
  }

  /* ------------------------------------------------------------------ *
   * Toast
   * ------------------------------------------------------------------ */

  var toastTimer = null;

  function toast(message) {
    var p = els.toast.querySelector('p');
    p.textContent = message;
    els.toast.classList.remove('hidden');
    els.toast.classList.add('flex');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () {
      els.toast.classList.add('hidden');
      els.toast.classList.remove('flex');
    }, 2600);
  }

  /* ------------------------------------------------------------------ *
   * Mode toggle (barcode ⇄ object)
   * ------------------------------------------------------------------ */

  var MODE_BUTTONS = {
    barcode: el('mode-barcode'),
    object: el('mode-object'),
  };

  var MODE_HINTS = {
    barcode: 'Hold steady — we scan the barcode automatically',
    object: 'Point at the item, then tap the shutter',
  };

  // Viewfinder shape per mode (classes pinned in index.html's style pin).
  var VIEWFINDER_CLASSES = {
    // Barcode: small, tight square in the center.
    barcode: ['w-64', 'h-64', 'border-2', 'border-green-400'],
    // Object: large dashed box for big items.
    object: ['w-[90%]', 'h-[80%]', 'border-4', 'border-dashed', 'border-blue-400', 'rounded-xl'],
  };

  /** Style the segmented toggle and show/hide mode-specific chrome. */
  function setMode(mode) {
    var isBarcode = mode === 'barcode';

    Object.keys(MODE_BUTTONS).forEach(function (key) {
      var btn = MODE_BUTTONS[key];
      var active = key === mode;
      btn.classList.toggle('bg-white', active);
      btn.classList.toggle('text-slate-900', active);
      btn.classList.toggle('text-white/70', !active);
      btn.setAttribute('aria-pressed', String(active));
    });

    // Shutter button only exists in object mode.
    els.captureBtn.classList.toggle('hidden', isBarcode);
    els.captureBtn.classList.toggle('flex', !isBarcode);

    // The scan line is a barcode-mode affordance.
    els.scanLine.classList.toggle('hidden', !isBarcode);

    // Morph the viewfinder: swap the shape classes for the active mode. The
    // width/height/border/radius changes animate via transition-all.
    ['barcode', 'object'].forEach(function (key) {
      VIEWFINDER_CLASSES[key].forEach(function (cls) {
        els.viewfinder.classList.toggle(cls, key === mode);
      });
    });

    // Self-heal: some webviews cache computed styles for initial-DOM nodes and
    // freeze them after class swaps (observed with the shrinking transition).
    // After the 300ms transition, if the settled border width doesn't match
    // the active mode, re-insert the node to force a clean recalc. Real
    // browsers pass the check, so the CSS transition still animates there.
    setTimeout(function () {
      var expectedBorder = isBarcode ? 2 : 4;
      var actualBorder = parseInt(getComputedStyle(els.viewfinder).borderTopWidth, 10) || 0;
      if (actualBorder !== expectedBorder) {
        els.viewfinder.parentNode.appendChild(els.viewfinder);
      }
    }, 360);

    els.modeHint.textContent = MODE_HINTS[mode] || '';
  }

  /* ------------------------------------------------------------------ *
   * Result bottom sheet
   *
   * The sheet is animated with JS-driven inline transforms (requestAnimation-
   * Frame) rather than CSS transition utilities: display toggling + inline
   * styles are the most robust primitives across webviews, and this keeps the
   * animation fully deterministic for the swipe gesture. `hidden` (display:
   * none) is the master switch — the sheet can never be visible by accident.
   * ------------------------------------------------------------------ */

  var HEADER_BG_CLASSES = ['bg-blue-600', 'bg-green-600', 'bg-slate-800', 'bg-amber-500'];

  var resolveClose = null;
  var onOpenChange = null;
  var sheetOpen = false;
  // Cancellable handles for the sheet + backdrop animations. Each animation
  // owns its own frame id so concurrent sheet/backdrop tweens never cancel
  // each other.
  var sheetAnim = null;
  var backdropAnim = null;

  function setSheetOpen(open) {
    sheetOpen = open;
    if (typeof onOpenChange === 'function') onOpenChange(open);
  }

  /** Current inline translateY of the sheet, in px (0 when none). */
  function currentTranslateY() {
    var m = /translateY\((-?[\d.]+)px\)/.exec(els.sheet.style.transform || '');
    return m ? parseFloat(m[1]) : 0;
  }

  /**
   * Animate a numeric property with cubic ease-out, calling done() at the end.
   * Returns a cancel() function. Each call owns its own rAF loop.
   */
  function animate(from, to, durationMs, setter, done) {
    var start = null;
    var frameId = null;
    var cancelled = false;

    function step(ts) {
      if (cancelled) return;
      if (start === null) start = ts;
      var t = Math.min(1, (ts - start) / durationMs);
      var eased = 1 - Math.pow(1 - t, 3); // ease-out cubic
      setter(from + (to - from) * eased);
      if (t < 1) {
        frameId = requestAnimationFrame(step);
      } else if (done) {
        done();
      }
    }
    frameId = requestAnimationFrame(step);

    return function cancel() {
      cancelled = true;
      if (frameId) cancelAnimationFrame(frameId);
    };
  }

  /**
   * Slide the result sheet up and fill it with the payload.
   * Resolves once the sheet is fully closed (swipe, backdrop, button, or Esc).
   */
  function openResult(payload, openChangeCb) {
    onOpenChange = openChangeCb;

    var meta = payload.binMeta;

    // Color-coded header: swap only the background utility class.
    HEADER_BG_CLASSES.forEach(function (cls) { els.header.classList.remove(cls); });
    els.header.classList.add(meta.headerClass);

    els.binLabel.textContent = meta.label;
    els.binTitle.textContent = meta.title;
    els.binIcon.textContent = meta.icon;
    els.itemName.textContent = payload.itemName || meta.title;
    els.note.textContent = payload.note || meta.tagline || '';
    els.source.textContent = payload.source || '';
    els.sourceDetail.textContent = payload.sourceDetail || '';

    // Make the sheet measurable (display:block), then start it below the fold.
    els.backdrop.classList.remove('hidden');
    els.sheet.classList.remove('hidden');
    void els.sheet.offsetHeight; // commit display change + measure
    var height = els.sheet.offsetHeight;
    els.sheet.style.transform = 'translateY(' + height + 'px)';
    els.backdrop.style.opacity = '0';
    void els.sheet.offsetHeight; // commit the off-screen start position

    setSheetOpen(true);

    // Slide up + fade the backdrop in (ease-out over ~280ms).
    if (sheetAnim) sheetAnim();
    if (backdropAnim) backdropAnim();
    sheetAnim = animate(height, 0, 280, function (v) {
      els.sheet.style.transform = 'translateY(' + v + 'px)';
    });
    backdropAnim = animate(0, 1, 280, function (v) { els.backdrop.style.opacity = String(v); });

    return new Promise(function (resolve) {
      resolveClose = resolve;
    });
  }

  function closeResult() {
    if (!sheetOpen) return;

    var height = els.sheet.offsetHeight || currentTranslateY();
    if (sheetAnim) sheetAnim();
    if (backdropAnim) backdropAnim();
    sheetAnim = animate(currentTranslateY(), height, 260, function (v) {
      els.sheet.style.transform = 'translateY(' + v + 'px)';
    }, function () {
      els.sheet.classList.add('hidden');
      els.sheet.style.transform = '';
      els.backdrop.classList.add('hidden');
      els.backdrop.style.opacity = '';
      setSheetOpen(false);
      if (resolveClose) {
        var r = resolveClose;
        resolveClose = null;
        r();
      }
    });
    backdropAnim = animate(1, 0, 260, function (v) { els.backdrop.style.opacity = String(v); });
  }

  /* ----- swipe-down to close (pointer events) ----- */

  (function enableSwipeClose() {
    var startY = 0;
    var dragging = false;
    var CLOSE_DISTANCE = 110; // px of downward drag that triggers a close

    els.handle.addEventListener('pointerdown', function (e) {
      dragging = true;
      startY = e.clientY;
      els.sheet.style.transform = 'translateY(' + currentTranslateY() + 'px)';
      try { els.handle.setPointerCapture(e.pointerId); } catch (err) { /* synthetic events */ }
    });

    els.handle.addEventListener('pointermove', function (e) {
      if (!dragging) return;
      var dy = Math.max(0, e.clientY - startY);
      // Light rubber-banding: the sheet lags the finger.
      els.sheet.style.transform = 'translateY(' + Math.round(dy * 0.5) + 'px)';
    });

    function endDrag(e) {
      if (!dragging) return;
      dragging = false;
      var dy = Math.max(0, e.clientY - startY);
      if (dy >= CLOSE_DISTANCE) {
        closeResult(); // animates the rest of the way down
      } else {
        // Spring back to fully open.
        if (sheetAnim) sheetAnim();
        sheetAnim = animate(currentTranslateY(), 0, 180, function (v) {
          els.sheet.style.transform = 'translateY(' + v + 'px)';
        });
      }
    }

    els.handle.addEventListener('pointerup', endDrag);
    els.handle.addEventListener('pointercancel', endDrag);
  })();

  /* ----- other close paths ----- */

  els.backdrop.addEventListener('click', closeResult);
  els.doneBtn.addEventListener('click', closeResult);

  /*
   * Boot-time layout nudge: re-insert the nodes whose runtime styling we
   * manipulate. Some webviews cache computed styles for initial-DOM nodes and
   * never re-resolve them after the Tailwind stylesheet is injected asynchronously;
   * re-appending forces a clean style recalc. Harmless in well-behaved browsers
   * (same parent + position, so no visual change).
   */
  ['result-sheet', 'result-backdrop', 'viewfinder', 'scan-line'].forEach(function (id) {
    var node = el(id);
    if (node && node.parentNode) node.parentNode.appendChild(node);
  });
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && sheetOpen) closeResult();
  });

  NS.ui = {
    showPermission: showPermission,
    hidePermission: hidePermission,
    showLoading: showLoading,
    hideLoading: hideLoading,
    toast: toast,
    setMode: setMode,
    openResult: openResult,
    closeResult: closeResult,
  };
})(window);
