/**
 * BinWise.main — application bootstrap and state machine.
 *
 * Orchestrates the modules (camera, barcode, services, rules, ui) around a
 * simple state object:
 *
 *   mode       'barcode' | 'object'   — which recognition channel is active
 *   camera     handle from BinWise.camera.startCamera()
 *   scan       handle from BinWise.barcode.startBarcodeScan()
 *   processing true while a detection is being resolved
 *   sheetOpen  true while the result modal is on screen
 *
 * Data flow (both modes):
 *   detect → show loading → services (mock API) → rules (sorting) → result sheet
 */
(function () {
  'use strict';

  var NS = window.BinWise;

  var state = {
    mode: 'barcode',
    camera: null,
    scan: null,
    processing: false,
    sheetOpen: false,
    visible: !document.hidden,
  };

  function el(id) { return document.getElementById(id); }

  /* ------------------------------------------------------------------ *
   * Boot
   * ------------------------------------------------------------------ */

  async function init() {
    registerServiceWorker();
    bindControls();

    // Live rules if Supabase is configured; otherwise the local dataset.
    NS.rules.initRules();

    NS.ui.setMode('barcode');
    await startCameraFlow();
    if (state.visible && state.mode === 'barcode') startScanning();
  }

  /* ------------------------------------------------------------------ *
   * Camera lifecycle
   * ------------------------------------------------------------------ */

  async function startCameraFlow() {
    try {
      state.camera = await NS.camera.startCamera(el('camera-feed'));
      NS.ui.hidePermission();
      wireCameraLoss();
    } catch (err) {
      NS.ui.showPermission(err, function retry() {
        // Resume scanning once the retried camera actually starts. Without
        // this, a successful retry leaves the camera live but ZXing idle.
        startCameraFlow().then(maybeResumeScanning);
      });
    }
  }

  /** If the OS revokes the stream mid-session, try to reconnect quietly. */
  function wireCameraLoss() {
    state.camera.stream.getTracks().forEach(function (track) {
      track.addEventListener('ended', function onEnded() {
        track.removeEventListener('ended', onEnded);
        if (state.processing || state.sheetOpen || !state.visible) return;
        stopScanning();
        NS.ui.toast('Camera disconnected — reconnecting…');
        setTimeout(function () {
          startCameraFlow().then(function () { maybeResumeScanning(); });
        }, 600);
      });
    });
  }

  /* ------------------------------------------------------------------ *
   * Barcode mode
   * ------------------------------------------------------------------ */

  function startScanning() {
    if (!state.camera || state.scan) return;
    state.scan = NS.barcode.startBarcodeScan({
      stream: state.camera.stream,
      video: el('camera-feed'),
      onDetected: handleBarcodeDetected,
      onError: function (err) {
        // Hard scanner failure: drop the handle so the watchdog re-arms the
        // loop on its next tick (a dead loop with a live camera should never
        // leave the app silently idle).
        if (state.scan) { state.scan.stop(); state.scan = null; }
        NS.ui.toast('Scanner error: ' + err.message);
      },
    });
  }

  /*
   * Scan watchdog: every few seconds, if barcode mode SHOULD be scanning
   * (camera live, no modal/processing) but no loop is running, re-arm it.
   * Self-heals stale states — e.g. a loop killed by a hard decode error, a
   * webview restoring a half-broken DOM, or a camera reconnect that never
   * resumed scanning. Cheap (one check per tick) and silent.
   */
  setInterval(function () {
    if (state.mode !== 'barcode') return;
    if (state.sheetOpen || state.processing || !state.visible) return;
    if (!state.camera) return; // camera flow owns recovery via retry/reconnect
    if (!state.scan) startScanning();
  }, 3000);

  function stopScanning() {
    if (state.scan) {
      state.scan.stop();
      state.scan = null;
    }
  }

  /** Barcode read → mock Open Food Facts → rules engine → result sheet. */
  async function handleBarcodeDetected(text, format) {
    if (state.processing || state.sheetOpen) return;
    state.processing = true;
    stopScanning();
    // Immediate sensory feedback: haptic pulse + shutter click + green flash.
    NS.feedback.success();
    NS.ui.showLoading('Looking up barcode…');

    try {
      var product = await NS.services.lookupProductByBarcode(text);
      // Live per-scan Supabase query with the OFF-extracted product name +
      // packaging material text; falls back to the loaded dataset matcher.
      var rule =
        (await NS.rules.lookupRule(product.searchText || product.query)) ||
        NS.rules.resolveSortingRule({
          query: product.query,
          category: product.category,
        });

      NS.ui.hideLoading(); // modal is about to cover the viewfinder
      await NS.ui.openResult({
        itemName: product.name,
        binMeta: rule.binMeta,
        note: rule.note,
        source: rule.source,
        sourceDetail: product.source + ' · ' + (format || 'barcode') + ' ' + text,
      }, setSheetOpen);
    } catch (err) {
      NS.ui.toast('Lookup failed: ' + err.message);
    } finally {
      NS.ui.hideLoading();
      state.processing = false;
      maybeResumeScanning();
    }
  }

  /* ------------------------------------------------------------------ *
   * Object mode
   * ------------------------------------------------------------------ */

  /** Frame capture → mock Cloud Vision → rules engine → result sheet. */
  async function handleCapture() {
    if (state.processing || !state.camera) return;
    state.processing = true;
    // Shutter feedback the moment the frame is captured.
    NS.feedback.success();
    NS.ui.showLoading('Identifying object…');

    try {
      var frame = NS.camera.captureFrame(el('camera-feed'));
      var vision = await NS.services.identifyObject(frame);
      var rule = NS.rules.resolveSortingRule({
        query: vision.query,
        category: vision.category,
      });

      NS.ui.hideLoading(); // modal is about to cover the viewfinder

      // Gemini returns no confidence score; only append it when present
      // (the mock model provides one).
      var detail = vision.source;
      if (typeof vision.confidence === 'number') {
        detail += ' · ' + Math.round(vision.confidence * 100) + '% confidence';
      }

      await NS.ui.openResult({
        itemName: vision.label,
        binMeta: rule.binMeta,
        note: rule.note,
        source: rule.source,
        sourceDetail: detail,
      }, setSheetOpen);
    } catch (err) {
      NS.ui.toast('Recognition failed: ' + err.message);
    } finally {
      NS.ui.hideLoading();
      state.processing = false;
    }
  }

  /* ------------------------------------------------------------------ *
   * Mode switching
   * ------------------------------------------------------------------ */

  function setMode(mode) {
    state.mode = mode;
    NS.ui.setMode(mode);
    if (mode === 'barcode') {
      startScanning();
    } else {
      stopScanning(); // object mode only captures on demand
    }
  }

  function maybeResumeScanning() {
    if (state.mode === 'barcode' && !state.sheetOpen && state.visible && state.camera) {
      startScanning();
    }
  }

  /* ------------------------------------------------------------------ *
   * Event wiring
   * ------------------------------------------------------------------ */

  function bindControls() {
    // Segmented mode toggle.
    document.querySelectorAll('#mode-toggle [data-mode]').forEach(function (btn) {
      btn.addEventListener('click', function () { setMode(btn.getAttribute('data-mode')); });
    });

    // Shutter button (object mode).
    el('capture-btn').addEventListener('click', handleCapture);

    // Help button — explain the V1 mock behavior honestly.
    el('help-btn').addEventListener('click', function () {
      NS.ui.toast(
        'BinWise matches items to Toronto’s Waste Wizard rules. ' +
        'Barcode & object recognition are simulated in this demo.'
      );
    });

    // Pause scanning when the tab is hidden; resume when it returns.
    document.addEventListener('visibilitychange', function () {
      state.visible = !document.hidden;
      if (state.visible) {
        maybeResumeScanning();
      } else {
        stopScanning();
      }
    });
  }

  function setSheetOpen(open) { state.sheetOpen = open; }

  /* ------------------------------------------------------------------ *
   * PWA plumbing
   * ------------------------------------------------------------------ */

  function registerServiceWorker() {
    // Only register on real deployments (HTTPS). Local dev over http://localhost
    // deliberately skips the service worker so every reload picks up fresh files
    // instead of cache-first copies from a previous session.
    if (!('serviceWorker' in navigator)) return;
    if (location.protocol !== 'https:') return;
    navigator.serviceWorker
      .register('./sw.js', { scope: './' })
      .catch(function (e) { console.warn('[BinWise] service worker registration failed:', e); });
  }

  // Scripts are loaded with `defer`, so the DOM is ready.
  init();
})();
