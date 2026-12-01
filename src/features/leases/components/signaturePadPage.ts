import libraryHtml from 'react-native-signature-canvas/h5/html';

/**
 * CT7-077 (Navin, Samsung): strokes didn't show and the saved signature was
 * empty ("data:,"). The library sizes the canvas bitmap once, when its page
 * loads, from the WebView's size, and never again. When the page loads before
 * the WebView has its size the bitmap stays 0 px: nothing can be drawn and the
 * export is empty.
 *
 * This runs after the library's own script (same page, its globals: canvas,
 * signaturePad, resizeCanvas, readSignature) and re-sizes the bitmap whenever
 * it doesn't match the canvas on screen: when the page is resized, at the
 * first touch of a stroke (before the pad sees it) and right before the
 * signature is read — only when it is 0 px or nothing is drawn yet (a redraw
 * can drop short strokes). Strokes recorded on a 0 px pad were never visible
 * and may not survive the redraw, so then the pad is cleared and the app asks
 * to sign again (padReset). If the
 * export would still be empty, it reports the sizes so the next failure
 * explains itself.
 */
export const PAD_FIT_SCRIPT = `
(function () {
  if (typeof canvas === 'undefined' || !canvas || typeof resizeCanvas !== 'function') return;
  function fit() {
    try {
      var r = Math.max(window.devicePixelRatio || 1, 1);
      // the library's own conversion: canvas.width = clientWidth * ratio (truncated)
      var w = Math.floor(canvas.clientWidth * r);
      var h = Math.floor(canvas.clientHeight * r);
      if (w <= 0 || h <= 0) return;
      var blank = canvas.width === 0 || canvas.height === 0;
      var mismatch = canvas.width !== w || canvas.height !== h;
      var drawn = signaturePad && !signaturePad.isEmpty();
      if (blank && drawn) {
        // Strokes drawn on a 0 px pad were never shown, and the library's
        // redraw can drop short ones: start clean and ask to sign again.
        resizeCanvas();
        signaturePad.clear();
        post({ padReset: true });
        return true;
      }
      // Never re-size a pad that has a size and has been drawn on: the redraw
      // can drop short strokes.
      if (blank || (mismatch && !drawn)) resizeCanvas();
    } catch (e) {}
    return false;
  }
  function post(msg) {
    window.ReactNativeWebView && window.ReactNativeWebView.postMessage(JSON.stringify(msg));
  }
  window.__padFit = fit;
  window.addEventListener('resize', fit);
  ['pointerdown', 'touchstart', 'mousedown'].forEach(function (t) {
    document.addEventListener(t, fit, true);
  });
  setTimeout(fit, 250);
  setTimeout(fit, 1000);
  var libraryRead = readSignature;
  readSignature = function () {
    if (fit()) return; // pad was reset: nothing to read
    try {
      if (signaturePad && !signaturePad.isEmpty() && !(canvas.width > 0 && canvas.height > 0)) {
        post({
          padDiag: {
            canvasW: canvas.width, canvasH: canvas.height,
            clientW: canvas.clientWidth, clientH: canvas.clientHeight,
            innerW: window.innerWidth, innerH: window.innerHeight,
            dpr: window.devicePixelRatio, ua: navigator.userAgent
          }
        });
      }
    } catch (e) {}
    libraryRead();
  };
})();
`;

/** The library's page with the CT7-077 fit script after its own. */
export const signaturePadHtml = (script: string): string =>
  libraryHtml(script + '\n' + PAD_FIT_SCRIPT);
