import { arena } from '../arenaSocket.js';
import { playerStyle } from '../colors.js';
import { formatInt, formatMass } from '../format.js';
import { useBlob } from '../hooks.js';
import { BotTag, Owner } from './Tags.jsx';

// The blob the viewer pinned: whose it is, how it is doing, and how to follow it again or let go.
// `row` is its line on the live board, which only lists the top 50 and so may be missing.
export default function PinnedCard({ playerId, row, following, onFollow }) {
  const blob = useBlob(playerId);
  const player = arena.field.roster.get(playerId);
  const name = player?.name || row?.name || 'A blob';
  const bot = player ? Boolean(player.bot) : Boolean(row?.bot);
  const owner = player ? player.owner : row?.owner;

  return (
    <div className="hud-panel pinned-card" role="group" aria-label="Pinned blob">
      <div className="hud-title">Pinned blob</div>
      <div className="pinned-name">
        <span className="swatch" style={{ background: playerStyle(playerId).fill }} aria-hidden="true" />
        <strong>{name}</strong>
        {bot ? <BotTag /> : null}
      </div>
      <div className="pinned-facts">
        <span>Mass {blob ? formatMass(blob.mass) : '…'}</span>
        {blob && blob.cells > 1 ? <span>{blob.cells} cells</span> : null}
        {row ? <span>Rank {row.rank}</span> : null}
        {row ? <span>{formatInt(row.kills)} kills</span> : null}
      </div>
      <div className="muted small">{bot ? 'A house bot' : <>Owner <Owner owner={owner} /></>}</div>
      <div className="status-actions">
        {!following ? (
          <button type="button" className="btn btn-primary btn-small" onClick={onFollow}>
            Follow
          </button>
        ) : null}
        <button type="button" className="btn btn-small" onClick={() => arena.unpin()}>
          Unpin
        </button>
      </div>
    </div>
  );
}
