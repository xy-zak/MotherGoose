// Picture pages: a whole PDF page drawn to a canvas and encoded (browser only).
import { pictureSize } from './build.js';

// WebP where this browser can encode it (Safari can't), else JPEG; decided once
// so buildBook (given pictureExt) names files as renderPage encodes them.
export const pictureExt = (() => {
  const c = document.createElement('canvas');
  c.width = c.height = 1;
  return c.toDataURL('image/webp').startsWith('data:image/webp') ? 'webp' : 'jpg';
})();

export async function renderPage(pdfDoc, n, { maxWidth = 1600 } = {}) {
  const page = await pdfDoc.getPage(n);
  try {
    const vp1 = page.getViewport({ scale: 1 });
    const { width, height } = pictureSize(vp1.width, vp1.height, maxWidth);
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const viewport = page.getViewport({ scale: width / vp1.width });
    await page.render({ canvasContext: canvas.getContext('2d'), viewport }).promise;
    return await new Promise((ok, fail) => canvas.toBlob(
      b => (b ? ok(b) : fail(new Error(`page ${n} could not be saved as a picture`))),
      pictureExt === 'webp' ? 'image/webp' : 'image/jpeg', 0.85));
  } finally {
    page.cleanup();
  }
}
