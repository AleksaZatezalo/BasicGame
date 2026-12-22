import { useRef, useState } from 'react';
import { fileName, saveCsv, savePng, saveSvg } from './download.js';
import { toCsv } from './model.js';

/**
 * A chart with its heading, what it shows in words, and buttons to save it. `children` is a function that gets the ref to
 * put on the chart's <svg>. `rows()` gives the numbers behind the chart (an array of rows, the first the header).
 */
export default function ChartFrame({ title, caption, name, rows, children, legend = null, wide = false }) {
  const svgRef = useRef(null);
  const [error, setError] = useState(null);

  async function run(action) {
    setError(null);
    try {
      await action();
    } catch (e) {
      setError(e.message || 'That could not be saved.');
    }
  }

  const file = fileName(...name);
  return (
    <figure className={wide ? 'lab-figure lab-figure-wide' : 'lab-figure'}>
      <figcaption className="lab-figure-head">
        <h4>{title}</h4>
        <span className="lab-exports" role="group" aria-label={`Save ${title}`}>
          <button type="button" className="btn btn-small" onClick={() => run(() => saveCsv(toCsv(rows()), file))}>
            CSV
          </button>
          <button type="button" className="btn btn-small" onClick={() => run(() => saveSvg(svgRef.current, file))}>
            SVG
          </button>
          <button type="button" className="btn btn-small" onClick={() => run(() => savePng(svgRef.current, file))}>
            PNG
          </button>
        </span>
      </figcaption>
      {caption ? <p className="lab-caption">{caption}</p> : null}
      {children(svgRef)}
      {legend}
      {error ? (
        <p className="lab-export-error" role="alert">
          {error}
        </p>
      ) : null}
    </figure>
  );
}
