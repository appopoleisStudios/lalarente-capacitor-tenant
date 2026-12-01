/**
 * CT7-077: the pad fix (signaturePadPage.ts) runs after the signature library's
 * own script on the same page and relies on that script's globals. These read
 * the INSTALLED library, so an upgrade that renames or wraps them fails here
 * instead of silently disabling the fix on phones.
 */
import fs from 'fs';
import path from 'path';

const lib = path.join(process.cwd(), 'node_modules', 'react-native-signature-canvas');
const read = (f: string) => fs.readFileSync(path.join(lib, f), 'utf8');

describe('react-native-signature-canvas internals the CT7-077 fix relies on', () => {
  const app = read('h5/js/app.js');
  const html = read('h5/html.js');
  const index = read('index.js');

  it('is the version the fix was checked against', () => {
    expect(JSON.parse(read('package.json')).version).toBe('5.0.2');
  });

  it('declares canvas, signaturePad, resizeCanvas and readSignature at the top level', () => {
    expect(app).toMatch(
      /^\s*var wrapper = document\.getElementById\("signature-pad"\),[\s\S]*?\bcanvas = wrapper/m
    );
    expect(app).toMatch(/^\s{4}function resizeCanvas\(\)/m);
    expect(app).toMatch(/^\s{4}function readSignature\(\)/m);
    expect(app).toMatch(/^\s{4}signaturePad = new SignaturePad\(canvas/m);
    // not wrapped in a function, so they are page globals
    expect(app.trimStart().startsWith('export default `')).toBe(true);
    expect(app).not.toMatch(/^\s*\(function\s*\(/m);
  });

  it('sizes the canvas only in resizeCanvas, from the canvas client size, truncating', () => {
    expect(app).toMatch(/canvas\.width = width \* ratio;/);
    expect(app).toMatch(/var width = canvas\.clientWidth;/);
    expect(app).not.toMatch(/addEventListener\(\s*["']resize/);
  });

  it('puts the script in a plain <script> (same global scope as ours)', () => {
    expect(html).toMatch(/<script>\s*\$\{script\}\s*<\/script>/);
  });

  it('calls readSignature by its global name and passes JSON messages to onGetData', () => {
    expect(index).toMatch(/executeWebViewMethod\('readSignature'\)/);
    expect(index).toContain('`${method}();true;`');
    expect(index).toMatch(/isJson\(data\)\)\s*{\s*onGetData\(data\)/);
    expect(index).toMatch(/customHtml \|\| htmlContent/);
  });
});
