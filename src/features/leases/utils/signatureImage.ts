/**
 * CT7-077: the signature pad (a WebView canvas) sizes its bitmap once, when its
 * page loads. On a phone where the pop-up is still opening at that moment the
 * bitmap is 0 px, the strokes are kept but the export is "data:," — which then
 * failed upload with "Invalid base64 signature data".
 */

/** True once the pad's container has a size (a 0 px pad gives a 0 px canvas). */
export function isPadLaidOut(width: number, height: number): boolean {
  return width > 0 && height > 0;
}

/** The base64 payload of a signature image, without prefix or whitespace. */
export function signatureBase64(data: string): string {
  return (data || '').replace(/\s+/g, '').replace(/^data:[^,]*,/, '');
}

/**
 * True for a well-formed image data URL (or bare base64) of plausible size.
 * Checks the format only — not that the image decodes or shows a signature.
 */
export function isUsableSignatureImage(data: string): boolean {
  const compact = (data || '').replace(/\s+/g, '');
  if (compact.startsWith('data:') && !/^data:image\/[\w.+-]+;base64,/.test(compact)) return false;
  const b64 = signatureBase64(compact);
  return b64.length >= 100 && /^[A-Za-z0-9+/]+={0,2}$/.test(b64);
}

export const SIGNATURE_UNREADABLE_MESSAGE = "We couldn't read your signature. Please sign again.";
