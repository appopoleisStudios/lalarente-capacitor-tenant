/**
 * CT7-077 (Navin, Samsung): the pad's canvas bitmap stayed 0 px — his strokes
 * didn't show and the saved signature was empty. The page script must size the
 * bitmap when it doesn't match the canvas on screen (resize, first touch,
 * before reading) without wiping a correctly sized pad.
 */
import { PAD_FIT_SCRIPT, signaturePadHtml } from '../components/signaturePadPage';

jest.mock('react-native-signature-canvas/h5/html', () => ({
  __esModule: true,
  default: (s: string) => `<html><script>${s}</script></html>`,
}));

function page(opts: { clientW: number; clientH: number; width: number; height: number }) {
  const dpr = 2;
  const listeners: Record<string, ((e?: unknown) => void)[]> = {};
  const on = (k: string) => (t: string, f: (e?: unknown) => void) => {
    (listeners[`${k}:${t}`] ||= []).push(f);
  };
  const canvas = {
    clientWidth: opts.clientW,
    clientHeight: opts.clientH,
    width: opts.width,
    height: opts.height,
  };
  const resizeCanvas = jest.fn(() => {
    canvas.width = canvas.clientWidth * dpr;
    canvas.height = canvas.clientHeight * dpr;
  });
  const posted: string[] = [];
  const win = {
    devicePixelRatio: dpr,
    innerWidth: 0,
    innerHeight: 0,
    addEventListener: on('window'),
    ReactNativeWebView: { postMessage: (m: string) => posted.push(m) },
  };
  const libraryRead = jest.fn();
  const run = new Function(
    'window',
    'document',
    'navigator',
    'setTimeout',
    'canvas',
    'resizeCanvas',
    'readSignature',
    'signaturePad',
    `${PAD_FIT_SCRIPT}\n;return readSignature;`
  );
  const read = run(
    win,
    { addEventListener: on('document') },
    { userAgent: 'test' },
    () => 0,
    canvas,
    resizeCanvas,
    libraryRead,
    { isEmpty: () => false }
  ) as () => void;
  const fire = (key: string) => (listeners[key] || []).forEach((f) => f());
  return { canvas, resizeCanvas, read, libraryRead, posted, fire };
}

describe('signature pad page fit script (CT7-077)', () => {
  it('sizes a 0 px bitmap at the first touch, before the stroke is drawn', () => {
    const p = page({ clientW: 320, clientH: 300, width: 0, height: 0 });
    p.fire('document:touchstart');
    expect(p.resizeCanvas).toHaveBeenCalled();
    expect(p.canvas.width).toBe(640);
    expect(p.canvas.height).toBe(600);
  });

  it('sizes the bitmap when the page is resized', () => {
    const p = page({ clientW: 320, clientH: 300, width: 0, height: 0 });
    p.fire('window:resize');
    expect(p.canvas.height).toBe(600);
  });

  it('sizes the bitmap before reading the signature, then reads it', () => {
    const p = page({ clientW: 320, clientH: 300, width: 0, height: 0 });
    p.read();
    expect(p.resizeCanvas).toHaveBeenCalled();
    expect(p.libraryRead).toHaveBeenCalled();
    expect(p.posted).toHaveLength(0);
  });

  it('leaves a correctly sized pad alone (would wipe nothing, but no needless redraw)', () => {
    const p = page({ clientW: 320, clientH: 300, width: 640, height: 600 });
    p.fire('document:pointerdown');
    p.fire('window:resize');
    p.read();
    expect(p.resizeCanvas).not.toHaveBeenCalled();
  });

  it('reports the sizes when the canvas still has no size at read time', () => {
    const p = page({ clientW: 0, clientH: 0, width: 0, height: 0 });
    p.read();
    expect(p.libraryRead).toHaveBeenCalled();
    expect(JSON.parse(p.posted[0]).padDiag).toMatchObject({ canvasW: 0, clientH: 0, dpr: 2 });
  });

  it('runs after the library script on the pad page', () => {
    const html = signaturePadHtml('LIBRARY_SCRIPT();');
    expect(html.indexOf('LIBRARY_SCRIPT();')).toBeLessThan(html.indexOf('window.__padFit'));
  });
});
