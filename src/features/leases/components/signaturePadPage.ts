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
 * signature is read. resizeCanvas() keeps the strokes already drawn. If the
 * export would still be empty, it reports the sizes so the next failure
 * explains itself.
 */
export const PAD_FIT_SCRIPT = `
(function () {
  if (typeof canvas === 'undefined' || !canvas || typeof resizeCanvas !== 'function') return;
  function fit() {
    try {
      var r = Math.max(window.devicePixelRatio || 1, 1);
      var w = Math.round(canvas.clientWidth * r);
      var h = Math.round(canvas.clientHeight * r);
      if (w > 0 && h > 0 && (canvas.width !== w || canvas.height !== h)) resizeCanvas();
    } catch (e) {}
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
    fit();
    try {
      if (signaturePad && !signaturePad.isEmpty() && !(canvas.width > 0 && canvas.height > 0)) {
        window.ReactNativeWebView && window.ReactNativeWebView.postMessage(JSON.stringify({
          padDiag: {
            canvasW: canvas.width, canvasH: canvas.height,
            clientW: canvas.clientWidth, clientH: canvas.clientHeight,
            innerW: window.innerWidth, innerH: window.innerHeight,
            dpr: window.devicePixelRatio, ua: navigator.userAgent
          }
        }));
      }
    } catch (e) {}
    libraryRead();
  };
})();
`;

/** The library's page with the CT7-077 fit script after its own. */
export const signaturePadHtml = (script: string): string =>
  libraryHtml(script + '\n' + PAD_FIT_SCRIPT);
