// Picture pages and cut-out images: part of a PDF page drawn to a canvas and encoded (browser only).
import { pictureSize, figureSize } from './build.js';

// WebP where this browser can encode it (Safari can't), else JPEG; decided once
// so buildBook (given pictureExt) names files as renderPage encodes them.
export const pictureExt = (() => {
  const c = document.createElement('canvas');
  c.width = c.height = 1;
  return c.toDataURL('image/webp').startsWith('data:image/webp') ? 'webp' : 'jpg';
})();

// Draws page n: area(viewport at scale 1) -> { width, height, x0, y0 } (x0, y0: its top-left corner in PDF points).
async function draw(pdfDoc, n, area) {
  const page = await pdfDoc.getPage(n);
  try {
    const vp1 = page.getViewport({ scale: 1 });
    const { width, height, x0 = 0, y0 = 0, w = vp1.width } = area(vp1), scale = width / w;
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const viewport = page.getViewport({ scale, offsetX: -x0 * scale, offsetY: -y0 * scale });
    await page.render({ canvasContext: canvas.getContext('2d'), viewport }).promise;
    return await new Promise((ok, fail) => canvas.toBlob(
      b => (b ? ok(b) : fail(new Error(`page ${n} could not be saved as a picture`))),
      pictureExt === 'webp' ? 'image/webp' : 'image/jpeg', 0.85));
  } finally {
    page.cleanup();
  }
}

export function renderPage(pdfDoc, n, { maxWidth = 1600 } = {}) {
  return draw(pdfDoc, n, vp => pictureSize(vp.width, vp.height, maxWidth));
}

// One of buildBook's images: that part of its page as printed, so it includes
// anything drawn over the image (and under it, where the image is transparent).
export function cutImage(pdfDoc, image, { maxWidth = 1600 } = {}) {
  const [x0, y0, x1] = image.box;
  return draw(pdfDoc, image.page, () => ({ ...figureSize(image.box, maxWidth), x0, y0, w: x1 - x0 }));
}
