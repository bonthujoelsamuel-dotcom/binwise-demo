/**
 * BinWise.barcode — continuous barcode scanning via ZXing.
 *
 * Wraps ZXing's BrowserMultiFormatReader around the *already-open* camera
 * stream (see BinWise.camera) so we never request the camera twice.
 *
 * Public API (attached to window.BinWise.barcode):
 *   startBarcodeScan({ stream, video, onDetected, onError }) -> { stop }
 *
 * - onDetected(text, format) fires at most once per unique code, with a short
 *   cooldown after each hit so one barcode doesn't re-trigger the modal.
 * - The returned handle's stop() tears the reader down cleanly.
 */
(function (root) {
  'use strict';

  var NS = (root.BinWise = root.BinWise || {});

  /** Milliseconds between ZXing decode attempts (frame sampling rate). */
  var SCAN_INTERVAL_MS = 180;
  /** Ignore re-reads of the same code within this window. */
  var COOLDOWN_MS = 3000;

  var reader = null;
  var activeHandle = null;

  /**
   * Reset module state (e.g. after a hard error).
   *
   * NOTE: we deliberately do NOT call reader.reset() here. In ZXing,
   * reset() → stopStreams() stops every track on the reader's stream — which
   * is OUR camera stream (BinWise.camera shares it with the scanner). Doing
   * that on every stop would kill the live preview when switching modes.
   * Instead we stop the decode loop and detach the two listeners ZXing
   * attaches to the shared <video> element (ended → stopStreams, canplay →
   * tryPlayVideo); its 'playing' callback is only a promise resolver, so it
   * is safe to leave behind.
   */
  function disposeReader() {
    if (!reader) return;
    try { reader.stopContinuousDecode(); } catch (e) { /* already stopped */ }
    try {
      var videoEl = reader.videoElement;
      if (videoEl) {
        if (reader.videoEndedListener) videoEl.removeEventListener('ended', reader.videoEndedListener);
        if (reader.videoCanPlayListener) videoEl.removeEventListener('canplay', reader.videoCanPlayListener);
      }
    } catch (e) { /* element may be gone */ }
    reader = null;
  }

  /**
   * Begin scanning `stream` with the video preview in `video`.
   * Returns { stop } — call stop() to end the scan loop.
   */
  function startBarcodeScan(opts) {
    var stream = opts.stream;
    var video = opts.video;
    var onDetected = opts.onDetected;
    var onError = opts.onError || function () {};

    // The ZXing UMD bundle is vendored at vendor/zxing.min.js.
    if (!root.ZXing || !root.ZXing.BrowserMultiFormatReader) {
      onError(new Error('Barcode scanner library failed to load.'));
      return { stop: function () {} };
    }

    // Tear down any previous session first.
    disposeReader();
    reader = new root.ZXing.BrowserMultiFormatReader(undefined, SCAN_INTERVAL_MS);

    var stopped = false;
    var handling = false; // true while a hit is being processed by the caller
    var lastText = null;
    var lastHitAt = 0;

    activeHandle = {
      stop: function stop() {
        stopped = true;
        disposeReader();
        activeHandle = null;
      },
    };

    reader
      .decodeFromStream(stream, video, function (result, err) {
        if (stopped || handling) return;
        if (!result) return; // NotFoundException per frame — normal, keep scanning

        var text = String(result.getText() || '').trim();
        if (!text) return;

        var now = Date.now();
        var isRepeat = text === lastText && now - lastHitAt < COOLDOWN_MS;
        if (isRepeat) return;

        handling = true;
        lastText = text;
        lastHitAt = now;

        var format = '';
        try {
          // ZXing returns a numeric enum; BarcodeFormat[11] === 'QR_CODE', etc.
          var f = result.getBarcodeFormat();
          format = (root.ZXing.BarcodeFormat && typeof f === 'number' && root.ZXing.BarcodeFormat[f]) || String(f);
        } catch (e) { /* older ZXing builds expose format differently */ }

        onDetected(text, format);

        // Re-arm the guard shortly after; the caller is expected to stop()
        // the scan while it processes the hit.
        setTimeout(function () { handling = false; }, 900);
      })
      .catch(function (e) {
        if (stopped) return;
        onError(e);
      });

    return activeHandle;
  }

  NS.barcode = {
    startBarcodeScan: startBarcodeScan,
    _dispose: disposeReader,
  };
})(window);
