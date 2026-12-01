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

function page(opts: {
  clientW: number;
  clientH: number;
  width: number;
  height: number;
  dpr?: number;
  drawn?: boolean;
}) {
  const dpr = opts.dpr ?? 2;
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
  // as the library and the browser do: canvas.width = clientWidth * ratio, truncated
  const resizeCanvas = jest.fn(() => {
    canvas.width = Math.trunc(canvas.clientWidth * dpr);
    canvas.height = Math.trunc(canvas.clientHeight * dpr);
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
  const pad = { isEmpty: () => !opts.drawn, clear: jest.fn() };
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
    pad
  ) as () => void;
  const fire = (key: string) => (listeners[key] || []).forEach((f) => f());
  return { canvas, resizeCanvas, read, libraryRead, posted, fire, pad };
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

  it('strokes recorded on a 0 px pad: sizes it, clears it and asks to sign again', () => {
    const p = page({ clientW: 320, clientH: 300, width: 0, height: 0, drawn: true });
    p.fire('document:pointerdown');
    expect(p.canvas.height).toBe(600);
    expect(p.pad.clear).toHaveBeenCalled();
    expect(JSON.parse(p.posted[0])).toEqual({ padReset: true });
  });

  it('reading a 0 px pad with strokes resets it instead of sending an empty image', () => {
    const p = page({ clientW: 320, clientH: 300, width: 0, height: 0, drawn: true });
    p.read();
    expect(p.pad.clear).toHaveBeenCalled();
    expect(p.libraryRead).not.toHaveBeenCalled();
    expect(JSON.parse(p.posted[0])).toEqual({ padReset: true });
  });

  it('never re-sizes a sized pad that has been drawn on (a redraw can drop strokes)', () => {
    // the library made it 842 px for 321 px at DPR 2.625 (truncated)
    const p = page({
      clientW: 321,
      clientH: 300,
      width: 842,
      height: 787,
      dpr: 2.625,
      drawn: true,
    });
    p.fire('document:pointerdown');
    p.fire('window:resize');
    p.read();
    expect(p.resizeCanvas).not.toHaveBeenCalled();
    expect(p.libraryRead).toHaveBeenCalled();
  });

  it('a pad resized after drawing is cleared and asks to sign again (never stretched)', () => {
    const p = page({ clientW: 320, clientH: 300, width: 640, height: 400, drawn: true });
    p.fire('window:resize');
    expect(p.canvas.height).toBe(600);
    expect(p.pad.clear).toHaveBeenCalled();
    expect(JSON.parse(p.posted[0])).toEqual({ padReset: true });
  });

  it('matches the library at fractional pixel ratios (no needless re-size)', () => {
    const p = page({ clientW: 321, clientH: 300, width: 842, height: 787, dpr: 2.625 });
    p.fire('window:resize');
    expect(p.resizeCanvas).not.toHaveBeenCalled();
  });

  it('re-sizes a mismatched pad while nothing is drawn yet', () => {
    const p = page({ clientW: 320, clientH: 300, width: 300, height: 150 });
    p.fire('window:resize');
    expect(p.canvas.height).toBe(600);
  });

  it('leaves a correctly sized pad alone (would wipe nothing, but no needless redraw)', () => {
    const p = page({ clientW: 320, clientH: 300, width: 640, height: 600 });
    p.fire('document:pointerdown');
    p.fire('window:resize');
    p.read();
    expect(p.resizeCanvas).not.toHaveBeenCalled();
  });

  it('reports the sizes when the canvas still has no size at read time', () => {
    const p = page({ clientW: 0, clientH: 0, width: 0, height: 0, drawn: true });
    p.read();
    expect(p.libraryRead).toHaveBeenCalled();
    expect(JSON.parse(p.posted[0]).padDiag).toMatchObject({ canvasW: 0, clientH: 0, dpr: 2 });
  });

  it('runs after the library script on the pad page', () => {
    const html = signaturePadHtml('LIBRARY_SCRIPT();');
    expect(html.indexOf('LIBRARY_SCRIPT();')).toBeLessThan(html.indexOf('window.__padFit'));
  });
});
