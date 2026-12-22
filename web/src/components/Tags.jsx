import { ownerLabel } from '../format.js';

export function BotTag() {
  return (
    <span className="tag tag-bot" title="House bot">
      bot
    </span>
  );
}

export function Owner({ owner }) {
  return owner ? <span className="owner">{ownerLabel(owner)}</span> : <span className="muted">–</span>;
}

export function Chip({ children }) {
  return <span className="chip">{children}</span>;
}

export function LevelBadge({ level }) {
  if (!level) return null;
  const key = String(level).toLowerCase().replace(/[^a-z0-9]+/g, '-');
  return <span className={`badge badge-${key}`}>{level}</span>;
}
