// Saving what is on the page: text as a file, and a chart as an SVG file or a PNG. A chart is a scene (see lab/svg.js), so the
// file is made from the same drawing as the screen, with its heading above it.

import { toSvgString, withHeading } from '../../lab/svg.js';

const PNG_PIXEL_RATIO = 2; // a PNG has this many pixels for each one of the drawing, so that its text stays sharp

export function download(content, name, type) {
  const blob = content instanceof Blob ? content : new Blob([content], { type });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.rel = 'noopener';
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

export const downloadCsv = (csv, base) => download(csv, `${base}.csv`, 'text/csv;charset=utf-8');

export const downloadSvg = (scene, base) => download(toSvgString(withHeading(scene)), `${base}.svg`, 'image/svg+xml;charset=utf-8');

/**
 * A PNG of an SVG file's text. The page's security policy lets images come from data: addresses, so the file is
 * loaded from one rather than from a blob, and drawn on a canvas.
 */
export function svgToPngBlob(svgText, width, height, pixelRatio = PNG_PIXEL_RATIO) {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => {
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(width * pixelRatio);
      canvas.height = Math.round(height * pixelRatio);
      const context = canvas.getContext('2d');
      if (!context) {
        reject(new Error('This browser cannot draw the image.'));
        return;
      }
      context.drawImage(image, 0, 0, canvas.width, canvas.height);
      canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('The image could not be saved.'))), 'image/png');
    };
    image.onerror = () => reject(new Error('The chart could not be turned into an image.'));
    image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svgText)}`;
  });
}

export async function downloadPng(scene, base) {
  const titled = withHeading(scene);
  download(await svgToPngBlob(toSvgString(titled), titled.width, titled.height), `${base}.png`, 'image/png');
}
