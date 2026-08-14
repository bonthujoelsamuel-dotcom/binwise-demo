/**
 * BinWise.camera — camera lifecycle module.
 *
 * Responsibilities:
 *  - Request the rear-facing camera via navigator.mediaDevices.getUserMedia.
 *  - Attach the resulting MediaStream to a <video> element (object-fit: cover
 *    is handled by Tailwind classes on the element itself).
 *  - Classify every failure mode (permission denied, no camera, busy, insecure
 *    context, …) into a friendly, human-readable error object.
 *  - Capture a still frame from the live video as a JPEG data URL.
 *
 * Public API (attached to window.BinWise.camera):
 *   startCamera(videoElement)  -> Promise<{ stream, stop }>
 *   captureFrame(video)        -> String (JPEG data URL)
 *
 * This module has no UI; callers decide what to render from the error objects.
 */
(function (root) {
  'use strict';

  var NS = (root.BinWise = root.BinWise || {});

  /** Preferred capture settings. Only `facingMode: 'environment'` matters for UX. */
  var VIDEO_CONSTRAINTS = {
    audio: false,
    video: {
      facingMode: { ideal: 'environment' }, // rear camera when available
      width: { ideal: 1280 },
      height: { ideal: 720 },
    },
  };

  /** Relaxed fallback used when the ideal constraints cannot be satisfied. */
  var FALLBACK_CONSTRAINTS = {
    audio: false,
    video: { width: { ideal: 640 }, height: { ideal: 480 } },
  };

  /**
   * Map a raw getUserMedia error into a display-friendly object.
   * The object is intentionally plain data so the UI layer owns presentation.
   */
  function classifyError(err) {
    var name = err && err.name;
    switch (name) {
      case 'NotAllowedError':
      case 'PermissionDeniedError':
        return {
          code: 'permission-denied',
          title: 'Camera access denied',
          message:
            'Allow camera access in your browser settings, then tap retry. ' +
            'Scanning happens on your device — nothing is uploaded.',
        };
      case 'NotFoundError':
      case 'DevicesNotFoundError':
        return {
          code: 'no-camera',
          title: 'No camera found',
          message:
            'We could not find a camera on this device. ' +
            'Try a phone or laptop with a built-in camera.',
        };
      case 'NotReadableError':
      case 'TrackStartError':
        return {
          code: 'camera-busy',
          title: 'Camera is in use',
          message:
            'Another app may be using the camera right now. ' +
            'Close it and tap retry.',
        };
      case 'OverconstrainedError':
        return {
          code: 'overconstrained',
          title: 'Camera unavailable',
          message:
            'Your camera could not satisfy the requested settings. ' +
            'Tap retry to fall back to a basic camera mode.',
        };
      case 'SecurityError':
        return {
          code: 'insecure-context',
          title: 'Secure connection required',
          message:
            'Camera access needs HTTPS (or localhost). Deploy BinWise to a ' +
            'live HTTPS URL, or run it from localhost.',
        };
      case 'AbortError':
        return {
          code: 'cancelled',
          title: 'Camera cancelled',
          message: 'Tap retry when you are ready to scan.',
        };
      default:
        return {
          code: 'unknown',
          title: 'Camera unavailable',
          message: (err && err.message) || 'An unknown error prevented the camera from starting.',
        };
    }
  }

  /** Attach a stream to the video element and wait until it is playable. */
  function attachStream(videoElement, stream) {
    videoElement.srcObject = stream;
    // The <video> has the autoplay attribute, so a new stream starts on its
    // own; only call .play() when actually paused (avoids console noise, and
    // .play() can reject when the page is hidden — swallowed here).
    if (videoElement.paused) {
      return videoElement.play().catch(function () {});
    }
    return Promise.resolve();
  }

  /** Build the public handle returned by startCamera(). */
  function makeHandle(stream) {
    return {
      stream: stream,
      /** Stop every track so the camera indicator light turns off. */
      stop: function stop() {
        stream.getTracks().forEach(function (track) { track.stop(); });
      },
    };
  }

  /**
   * Start the camera and bind it to `videoElement`.
   * Resolves with { stream, stop }; rejects with a classified error object.
   */
  async function startCamera(videoElement) {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      throw {
        code: 'unsupported',
        title: 'Camera not supported',
        message:
          'This browser does not support camera access. Try a recent version ' +
          'of Chrome, Edge, or Safari on mobile.',
      };
    }

    try {
      var stream = await navigator.mediaDevices.getUserMedia(VIDEO_CONSTRAINTS);
      await attachStream(videoElement, stream);
      return makeHandle(stream);
    } catch (err) {
      // If the requested settings are impossible, retry once with defaults.
      if (err.name === 'OverconstrainedError' || err.name === 'NotFoundError') {
        try {
          var fallback = await navigator.mediaDevices.getUserMedia(FALLBACK_CONSTRAINTS);
          await attachStream(videoElement, fallback);
          return makeHandle(fallback);
        } catch (err2) {
          throw classifyError(err2);
        }
      }
      throw classifyError(err);
    }
  }

  /**
   * Capture the current video frame as a JPEG data URL.
   * The frame is downscaled so mock-Vision calls stay cheap and snappy.
   */
  function captureFrame(videoElement, maxWidth) {
    var width = videoElement.videoWidth || 640;
    var height = videoElement.videoHeight || 480;
    var scale = Math.min(1, (maxWidth || 640) / width);

    var canvas = document.createElement('canvas');
    canvas.width = Math.round(width * scale);
    canvas.height = Math.round(height * scale);
    var ctx = canvas.getContext('2d');
    ctx.drawImage(videoElement, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/jpeg', 0.8);
  }

  NS.camera = {
    startCamera: startCamera,
    captureFrame: captureFrame,
    classifyError: classifyError,
  };
})(window);
