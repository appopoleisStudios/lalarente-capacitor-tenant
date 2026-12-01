/**
 * CT7-077: the signature pad (a WebView canvas) sizes its bitmap once, when its
 * page loads. On a phone where the pop-up is still opening at that moment the
 * bitmap is 0 px, the strokes are kept but the export is "data:," — which then
 * failed upload with "Invalid base64 signature data".
 */

/** Pad margins inside the WebView take 40 px across and 80 px down. */
export const MIN_PAD_WIDTH = 60;
export const MIN_PAD_HEIGHT = 100;

/** True once the pad's container is big enough for a non-empty canvas. */
export function isPadLaidOut(width: number, height: number): boolean {
  return width >= MIN_PAD_WIDTH && height >= MIN_PAD_HEIGHT;
}

/** The base64 payload of a signature image, without prefix or whitespace. */
export function signatureBase64(data: string): string {
  return (data || '').replace(/\s+/g, '').replace(/^data:[^,]*,/, '');
}

/** True for an image data URL (or bare base64) with a real picture in it. */
export function isUsableSignatureImage(data: string): boolean {
  const compact = (data || '').replace(/\s+/g, '');
  if (compact.startsWith('data:') && !/^data:image\/[\w.+-]+;base64,/.test(compact)) return false;
  const b64 = signatureBase64(compact);
  return b64.length >= 100 && /^[A-Za-z0-9+/]+={0,2}$/.test(b64);
}

/** Safe to log: the shape of the data, never the image itself. */
export function describeSignatureData(data: string): string {
  const s = data || '';
  return `length=${s.length} start=${JSON.stringify(s.slice(0, 30))}`;
}

export const SIGNATURE_UNREADABLE_MESSAGE = "We couldn't read your signature. Please sign again.";
