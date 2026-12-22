import { DIM } from './theme.js';

/** What the colours (and, for lines, the dash patterns) stand for. Each item is {key, label, color, dash?}. */
export default function Legend({ items }) {
  return (
    <ul className="lab-legend" aria-label="Legend">
      {items.map((item) => (
        <li key={item.key}>
          <svg width={item.dash === undefined ? 12 : 28} height="10" aria-hidden="true" focusable="false">
            {item.dash === undefined ? (
              <rect width="12" height="10" y="0" rx="2" fill={item.color} />
            ) : (
              <line x1="1" x2="27" y1="5" y2="5" stroke={item.color} strokeWidth="3" strokeDasharray={item.dash || undefined} />
            )}
          </svg>
          <span style={{ color: DIM }}>{item.label}</span>
        </li>
      ))}
    </ul>
  );
}
