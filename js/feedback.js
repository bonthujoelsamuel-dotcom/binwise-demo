/**
 * BinWise.feedback — haptics, shutter sound, and success flash.
 *
 * Tiny sensory layer fired the moment a barcode is read or a photo is
 * captured. Every channel degrades gracefully on its own:
 *
 *   - Haptics:  navigator.vibrate() — a short double pulse. Works on Android /
 *               Chrome; iOS Safari has no vibration API and silently skips it.
 *   - Sound:    Web Audio API shutter click synthesized from bandpass-filtered
 *               noise bursts. Zero audio assets, so the PWA stays fully
 *               offline and no file has to be downloaded.
 *   - Flash:    brief green pulse on the viewfinder, animated with inline
 *               opacity (the same robust primitive the result sheet uses —
 *               see js/ui.js for why inline styles beat utility classes here).
 *
 * Audio policy: browsers block audio until the first user gesture, so we
 * eagerly resume the AudioContext on any pointer/touch/key event. From the
 * second interaction onward the shutter sound always plays; if audio is still
 * blocked on the very first detection, haptics and the flash still fire.
 *
 * Public API (attached to window.BinWise.feedback):
 *   success()   — haptic pulse + shutter click + green viewfinder flash
 *   unlockAudio — resume the AudioContext (also wired to gestures below)
 */
(function (root) {
  'use strict';

  var NS = (root.BinWise = root.BinWise || {});

  /* ------------------------------------------------------------------ *
   * Haptics
   * ------------------------------------------------------------------ */

  /** Pattern in ms (vibrate / pause / vibrate) — a quick "da-da" tap. */
  var VIBRATE_PATTERN = [25, 35, 25];

  function vibrate() {
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      try { navigator.vibrate(VIBRATE_PATTERN); } catch (e) { /* not supported */ }
    }
  }

  /* ------------------------------------------------------------------ *
   * Shutter sound (Web Audio — synthesized, zero assets)
   * ------------------------------------------------------------------ */

  var audioCtx = null;

  function ensureAudioContext() {
    if (audioCtx) return audioCtx;
    var Ctor = root.AudioContext || root.webkitAudioContext;
    if (!Ctor) return null;
    try { audioCtx = new Ctor(); } catch (e) { audioCtx = null; }
    return audioCtx;
  }

  /** Unlock the context once the user has interacted (browser requirement). */
  function unlockAudio() {
    if (!audioCtx) return;
    if (audioCtx.state === 'running') return;
    try { audioCtx.resume(); } catch (e) { /* still blocked — keep listening */ }
  }

  /**
   * Schedule one filtered noise burst — the mechanical "click" of a shutter.
   * White noise shaped by a bandpass filter makes a clean transient; the
   * exponential gain ramp gives it a fast, natural decay.
   */
  function scheduleClick(at, durationMs, frequency, peakGain) {
    var ctx = audioCtx;
    var dur = durationMs / 1000;
    var length = Math.max(1, Math.ceil(ctx.sampleRate * dur));
    var buffer = ctx.createBuffer(1, length, ctx.sampleRate);
    var data = buffer.getChannelData(0);
    for (var i = 0; i < data.length; i++) {
      data[i] = (Math.random() * 2 - 1) * (1 - i / data.length); // decaying noise
    }

    var source = ctx.createBufferSource();
    source.buffer = buffer;

    var bandpass = ctx.createBiquadFilter();
    bandpass.type = 'bandpass';
    bandpass.frequency.value = frequency;
    bandpass.Q.value = 1.4;

    var gain = ctx.createGain();
    gain.gain.setValueAtTime(peakGain, at);
    gain.gain.exponentialRampToValueAtTime(0.0001, at + dur);

    source.connect(bandpass);
    bandpass.connect(gain);
    gain.connect(ctx.destination);
    source.start(at);
  }

  /** A two-stage "ka-click": a crisp high transient, then a lower body. */
  function playShutter() {
    var ctx = ensureAudioContext();
    if (!ctx) return;
    try {
      if (ctx.state === 'suspended') ctx.resume(); // may reject pre-gesture — swallowed
      var now = ctx.currentTime;
      scheduleClick(now, 40, 3200, 0.35);         // "ka"
      scheduleClick(now + 0.045, 70, 1600, 0.25); // "click"
    } catch (e) { /* audio unavailable — haptics/flash still fire */ }
  }

  /* ------------------------------------------------------------------ *
   * Green viewfinder flash
   * ------------------------------------------------------------------ */

  var FLASH_DURATION_MS = 300;
  var FLASH_PEAK_OPACITY = 0.55;
  var flashEl = null;
  var flashFrame = null;

  /**
   * Pulse the viewfinder green, then fade it out with a rAF loop. Every frame
   * writes the opacity inline, so no CSS transition is involved — the same
   * robust primitive the result sheet animates with (some webviews never
   * re-resolve transitions on initial-DOM nodes, freezing computed styles). A
   * fresh call mid-fade restarts cleanly from peak opacity.
   */
  function flashViewfinder() {
    if (!flashEl) flashEl = document.getElementById('viewfinder-flash');
    if (!flashEl) return;

    if (flashFrame) cancelAnimationFrame(flashFrame);
    var start = null;
    function fade(ts) {
      if (start === null) start = ts;
      var t = Math.min(1, (ts - start) / FLASH_DURATION_MS);
      flashEl.style.opacity = String(FLASH_PEAK_OPACITY * (1 - t));
      flashFrame = t < 1 ? requestAnimationFrame(fade) : null;
    }
    flashEl.style.opacity = String(FLASH_PEAK_OPACITY);
    flashFrame = requestAnimationFrame(fade);
  }

  /* ------------------------------------------------------------------ *
   * Public API
   * ------------------------------------------------------------------ */

  /** Full success feedback: haptic pulse + shutter click + green flash. */
  function success() {
    vibrate();
    playShutter();
    flashViewfinder();
  }

  // Resume audio on the first interaction so every detection after that can
  // play sound (pointerdown covers taps/clicks; touchstart for older iOS).
  ['pointerdown', 'touchstart', 'keydown'].forEach(function (eventName) {
    document.addEventListener(eventName, unlockAudio, { passive: true });
  });

  NS.feedback = {
    success: success,
    unlockAudio: unlockAudio,
  };
})(window);
