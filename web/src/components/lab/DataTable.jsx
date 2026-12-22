import { useMemo, useState } from 'react';
import { formatCell } from '../../lab/model.js';

// The numbers a chart is drawn from, as a table, for anyone who would rather read them (or cannot see the chart). `build` makes
// the table ({ columns, rows }), and is called only once it is opened: the shares of a long sweep have thousands of rows.
export default function DataTable({ build, label = 'Data table' }) {
  const [open, setOpen] = useState(false);
  return (
    <details className="data-table" onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>{label}</summary>
      {open ? <Rows build={build} label={label} /> : null}
    </details>
  );
}

function Rows({ build, label }) {
  const table = useMemo(build, [build]);
  return (
    <>
      <p className="muted small">{table.rows.length.toLocaleString('en-US')} rows</p>
      <div className="table-wrap data-table-wrap">
        <table className="table">
          <caption className="sr-only">{label}</caption>
          <thead>
            <tr>
              {table.columns.map((c) => (
                <th key={c.key} scope="col" className={c.digits === undefined ? undefined : 'num'}>
                  {c.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {table.rows.map((row, i) => (
              <tr key={i}>
                {table.columns.map((c) => (
                  <td key={c.key} className={c.digits === undefined ? undefined : 'num'}>
                    {formatCell(row[c.key], c)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
