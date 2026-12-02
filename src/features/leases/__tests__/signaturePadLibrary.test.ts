/**
 * CT7-077: the pad fix (signaturePadPage.ts) runs after the signature library's
 * own script on the same page and relies on its globals. This runs the
 * INSTALLED library's page script, then ours, in one sandbox (a stand-in for
 * the WebView page), so an upgrade that renames, wraps or changes them fails
 * here instead of silently disabling the fix on phones.
 */
import fs from 'fs';
import path from 'path';
import vm from 'vm';
import { PAD_FIT_SCRIPT } from '../components/signaturePadPage';

const lib = path.join(process.cwd(), 'node_modules', 'react-native-signature-canvas');
const read = (f: string) => fs.readFileSync(path.join(lib, f), 'utf8');

/** The library's page script as index.js injects it (template filled in). */
function libraryPageScript(): string {
  const src = read('h5/js/app.js');
  const body = src.slice(src.indexOf('`') + 1, src.lastIndexOf('`'));
  return body
    .replace(/<%autoClear%>/g, 'false')
    .replace(/<%trimWhitespace%>/g, 'false')
    .replace(/<%imageType%>/g, 'image/png')
    .replace(/<%dataURL%>/g, '')
    .replace(/<%penColor%>/g, 'black')
    .replace(/<%backgroundColor%>/g, 'rgba(255,255,255,0)')
    .replace(/<%dotSize%>/g, 'null')
    .replace(/<%minWidth%>/g, '0.5')
    .replace(/<%maxWidth%>/g, '2.5')
    .replace(/<%minDistance%>/g, '5')
    .replace(/<%orientation%>/g, 'false');
}

/** A page whose canvas element measured `loadW`×`loadH` CSS px when it loaded. */
function loadPage(loadW: number, loadH: number) {
  let bitmapW = 0;
  let bitmapH = 0;
  const canvas: any = {
    clientWidth: loadW,
    clientHeight: loadH,
    get width() {
      return bitmapW;
    },
    set width(v: number) {
      bitmapW = Math.trunc(v); // as a real canvas does
    },
    get height() {
      return bitmapH;
    },
    set height(v: number) {
      bitmapH = Math.trunc(v);
    },
    getContext: () => ({ scale: () => {} }),
  };
  const posted: string[] = [];
  const docListeners: Record<string, (() => void)[]> = {};
  const winListeners: Record<string, (() => void)[]> = {};
  let points: unknown[] = [];
  const pad = {
    toData: () => points,
    fromData: (d: unknown[]) => {
      points = d;
    },
    isEmpty: () => points.length === 0,
    clear: () => {
      points = [];
    },
    toDataURL: () => (bitmapW > 0 && bitmapH > 0 ? 'data:image/png;base64,AAAA' : 'data:,'),
  };
  const sandbox: any = {
    document: {
      getElementById: () => ({ querySelector: (q: string) => (q === 'canvas' ? canvas : null) }),
      addEventListener: (t: string, f: () => void) => (docListeners[t] ||= []).push(f),
    },
    navigator: { userAgent: 'test' },
    setTimeout: () => 0,
    SignaturePad: function SignaturePad() {
      return pad;
    },
  };
  sandbox.window = {
    devicePixelRatio: 2.625,
    innerWidth: 0,
    innerHeight: 0,
    ReactNativeWebView: { postMessage: (m: string) => posted.push(m) },
    addEventListener: (t: string, f: () => void) => (winListeners[t] ||= []).push(f),
  };
  vm.createContext(sandbox);
  // two runs on one page, as the <script> holds them: library first, then ours
  vm.runInContext(libraryPageScript(), sandbox);
  vm.runInContext(PAD_FIT_SCRIPT, sandbox);
  return {
    sandbox,
    canvas,
    posted,
    pad,
    draw: () => {
      points = [{ points: [{ x: 1, y: 1 }] }];
    },
    fire: (t: string) =>
      [...(docListeners[t] || []), ...(winListeners[t] || [])].forEach((f) => f()),
    read: () => vm.runInContext('readSignature();true;', sandbox), // as index.js calls it
    bitmap: () => [bitmapW, bitmapH],
  };
}

describe('CT7-077 fix against the installed react-native-signature-canvas', () => {
  it('is the version the fix was checked against', () => {
    expect(JSON.parse(read('package.json')).version).toBe('5.0.2');
  });

  it('runs both scripts in one <script> scope, as the page does', () => {
    expect(read('h5/html.js')).toMatch(/<script>\s*\$\{script\}\s*<\/script>/);
  });

  it('library globals the fix uses exist on the page', () => {
    const p = loadPage(320, 300);
    for (const name of ['canvas', 'signaturePad', 'resizeCanvas', 'readSignature']) {
      expect(p.sandbox[name]).toBeDefined();
    }
  });

  it('a pad that loaded at 0 px gets a real bitmap at the first touch', () => {
    const p = loadPage(0, 0);
    expect(p.bitmap()).toEqual([0, 0]); // the CT7-077 state
    p.canvas.clientWidth = 320;
    p.canvas.clientHeight = 300;
    p.fire('touchstart');
    expect(p.bitmap()).toEqual([840, 787]);
  });

  it("the library's own read path (readSignature by name) goes through the fix", () => {
    const p = loadPage(0, 0);
    p.canvas.clientWidth = 320;
    p.canvas.clientHeight = 300;
    p.read(); // nothing drawn: sized, then the library reports EMPTY
    expect(p.bitmap()).toEqual([840, 787]);
    expect(p.posted).toEqual(['EMPTY']);
  });

  it('strokes recorded on the 0 px pad: cleared and padReset, never an empty image', () => {
    const p = loadPage(0, 0);
    p.draw();
    p.canvas.clientWidth = 320;
    p.canvas.clientHeight = 300;
    p.read();
    expect(p.posted.map((m) => JSON.parse(m))).toEqual([{ padReset: true }]);
    expect(p.pad.isEmpty()).toBe(true);
  });

  it('a normal pad signs through the library unchanged', () => {
    const p = loadPage(320, 300);
    p.draw();
    p.read();
    expect(p.posted).toEqual(['data:image/png;base64,AAAA']);
  });
});
