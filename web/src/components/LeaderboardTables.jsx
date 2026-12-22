import { playerStyle } from '../colors.js';
import { formatAge, formatInt, formatMass } from '../format.js';
import { EmptyState } from './Feedback.jsx';
import { BotTag, Owner } from './Tags.jsx';

// `onWatch(playerId)`, when given, adds a button to every row that takes you to that blob in the arena.
export function LiveTable({ rows, meId = null, onWatch = null }) {
  if (!rows.length) return <EmptyState>Nobody is alive in the arena right now.</EmptyState>;
  return (
    <div className="table-wrap">
      <table className="table">
        <thead>
          <tr>
            <th className="num">#</th>
            <th>Strategy</th>
            <th>Owner</th>
            <th className="num">Mass</th>
            <th className="num">Age</th>
            <th className="num">Kills</th>
            {onWatch ? (
              <th>
                <span className="sr-only">Watch</span>
              </th>
            ) : null}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.playerId} className={meId != null && row.playerId === meId ? 'row-me' : undefined}>
              <td className="num">{row.rank}</td>
              <td>
                <span className="swatch" style={{ background: playerStyle(row.playerId).fill }} aria-hidden="true" />
                <span className="strategy-name">{row.name}</span>
                {row.bot ? <BotTag /> : null}
              </td>
              <td>
                <Owner owner={row.owner} />
              </td>
              <td className="num">{formatMass(row.mass)}</td>
              <td className="num">{formatAge(row.age)}</td>
              <td className="num">{formatInt(row.kills)}</td>
              {onWatch ? (
                <td className="num">
                  <button type="button" className="btn btn-small" onClick={() => onWatch(row.playerId)} title={`Follow ${row.name} in the arena`}>
                    Watch
                  </button>
                </td>
              ) : null}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function HistoryTable({ rows }) {
  if (!rows.length) return <EmptyState>No finished lives in this window yet.</EmptyState>;
  return (
    <div className="table-wrap">
      <table className="table">
        <thead>
          <tr>
            <th className="num">#</th>
            <th>Strategy</th>
            <th>Owner</th>
            <th className="num">Peak mass</th>
            <th className="num">Longest life</th>
            <th className="num">Kills</th>
            <th className="num">Lives</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.strategyId}>
              <td className="num">{row.rank}</td>
              <td>
                <span className="strategy-name">{row.name}</span> <span className="muted">v{row.version}</span>
              </td>
              <td>
                <Owner owner={row.owner} />
              </td>
              <td className="num">{formatMass(row.peakMass)}</td>
              <td className="num">{formatAge(row.longestLife)}</td>
              <td className="num">{formatInt(row.kills)}</td>
              <td className="num">{formatInt(row.lives)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

// Top 10 of the live board for the arena HUD. The player's own row is highlighted, and shown
// below the list when they are outside the top 10. With `onPick`, a row is a button that follows
// that blob; the one that is pinned is highlighted too.
export function MiniLeaderboard({ rows, meId = null, pinnedId = null, onPick = null }) {
  const top = rows.slice(0, 10);
  const mine = meId != null ? rows.find((row) => row.playerId === meId) : null;
  const extra = mine && !top.includes(mine) ? mine : null;

  const renderRow = (row) => {
    const classes = [];
    if (meId != null && row.playerId === meId) classes.push('me');
    if (pinnedId != null && row.playerId === pinnedId) classes.push('pinned');
    if (onPick) classes.push('pick');
    const cells = (
      <>
        <span className="rank">{row.rank}</span>
        <span className="swatch" style={{ background: playerStyle(row.playerId).fill }} aria-hidden="true" />
        <span className="lb-name">{row.name}</span>
        {row.bot ? <BotTag /> : null}
        <span className="lb-mass">{formatMass(row.mass)}</span>
      </>
    );
    return (
      <li key={row.playerId} className={classes.join(' ') || undefined}>
        {onPick ? (
          <button
            type="button"
            className="lb-btn"
            onClick={() => onPick(row.playerId)}
            aria-pressed={pinnedId != null && row.playerId === pinnedId}
            title={row.playerId === meId ? 'Follow your blob' : `Follow ${row.name}`}
          >
            {cells}
          </button>
        ) : (
          cells
        )}
      </li>
    );
  };

  return (
    <div className="hud-panel hud-board">
      <div className="hud-title">Leaderboard</div>
      {top.length === 0 ? (
        <div className="muted small">Nobody alive</div>
      ) : (
        <ol>
          {top.map(renderRow)}
          {extra ? (
            <>
              <li className="gap" aria-hidden="true">
                …
              </li>
              {renderRow(extra)}
            </>
          ) : null}
        </ol>
      )}
    </div>
  );
}
