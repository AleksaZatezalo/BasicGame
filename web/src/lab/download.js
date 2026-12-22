// Saving what is on the page. These use the browser (the SVG that is drawn, a canvas, a link), so they are called
// from a click and not at load.

const FILE_TYPES = { csv: 'text/csv;charset=utf-8', svg: 'image/svg+xml;charset=utf-8', png: 'image/png' };

export function save(blob, name) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export const saveCsv = (text, name) => save(new Blob([text], { type: FILE_TYPES.csv }), `${name}.csv`);

/** The SVG element as a stand-alone file: sized, and with the namespace that a file needs. */
export function svgText(svg) {
  const clone = svg.cloneNode(true);
  for (const part of clone.querySelectorAll('[data-export="skip"]')) part.remove(); // a tooltip, a hover line
  const box = svg.viewBox.baseVal;
  clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
  clone.setAttribute('width', String(box.width));
  clone.setAttribute('height', String(box.height));
  return `<?xml version="1.0" encoding="UTF-8"?>\n${new XMLSerializer().serializeToString(clone)}`;
}

export const saveSvg = (svg, name) => save(new Blob([svgText(svg)], { type: FILE_TYPES.svg }), `${name}.svg`);

/**
 * The SVG drawn on a canvas, `scale` times its size, as a PNG. The picture is loaded from a data: URL, which the
 * page's content security policy allows for images (a blob: URL it does not).
 */
export async function savePng(svg, name, scale = 2) {
  const box = svg.viewBox.baseVal;
  const image = new Image();
  image.decoding = 'sync';
  await new Promise((resolve, reject) => {
    image.onload = resolve;
    image.onerror = () => reject(new Error('The picture could not be made.'));
    image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svgText(svg))}`;
  });
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(box.width * scale);
  canvas.height = Math.round(box.height * scale);
  const context = canvas.getContext('2d');
  context.scale(scale, scale);
  context.drawImage(image, 0, 0, box.width, box.height);
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, FILE_TYPES.png));
  if (!blob) throw new Error('The picture could not be made.');
  save(blob, `${name}.png`);
}

/** A name that is safe to use for a file. */
export const fileName = (...parts) => parts.join('-').toLowerCase().replace(/[^a-z0-9.]+/g, '-').replace(/^-+|-+$/g, '');
