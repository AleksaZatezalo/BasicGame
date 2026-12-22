import { useArena } from '../hooks.js';

const LABELS = {
  open: 'Live',
  connecting: 'Connecting…',
  reconnecting: 'Reconnecting…',
};

export default function ConnectionBadge({ compact = false }) {
  const { status } = useArena();
  const label = LABELS[status] || status;
  return (
    <span
      className={`conn conn-${status}${compact ? ' conn-compact' : ''}`}
      title={status === 'open' ? 'Connected to the live arena' : label}
      role="status"
    >
      <span className="conn-dot" aria-hidden="true" />
      {compact ? <span className="sr-only">{label}</span> : <span>{label}</span>}
    </span>
  );
}
