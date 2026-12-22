import { useEffect, useRef, useState } from 'react';
import { arena } from '../arenaSocket.js';
import { createArenaRenderer } from '../arenaRenderer.js';
import { useConfig } from '../config.jsx';
import { useArena, useLiveLeaderboard } from '../hooks.js';
import ConnectionBadge from './ConnectionBadge.jsx';
import { MiniLeaderboard } from './LeaderboardTables.jsx';
import PinnedCard from './PinnedCard.jsx';
import PlayerStatus from './PlayerStatus.jsx';

// The live canvas with its HUD: connection indicator, own status, the pinned blob, top-10 board,
// view buttons. Anyone can watch; a click on a blob, or on a row of the board, pins it.
export default function ArenaView() {
  const canvasRef = useRef(null);
  const rendererRef = useRef(null);
  const [mode, setMode] = useState('fit');
  const [showVision, setShowVision] = useState(false);
  const { config } = useConfig();
  const { playerState, pinnedId, pinNotice } = useArena();
  const { rows } = useLiveLeaderboard();

  const alive = playerState?.status === 'alive';
  const meId = alive ? playerState.playerId : null;
  const strategyLabel = alive ? arena.field.roster.get(meId)?.name || null : null;
  const pinned = pinnedId !== null;
  const pinnedRow = pinned && rows ? rows.find((row) => row.playerId === pinnedId) : null;

  useEffect(() => {
    const renderer = createArenaRenderer(canvasRef.current, { onModeChange: setMode });
    rendererRef.current = renderer;
    setMode(renderer.getMode());
    return () => {
      renderer.destroy();
      rendererRef.current = null;
    };
  }, []);

  useEffect(() => {
    rendererRef.current?.setVision(config.vision);
  }, [config.vision]);

  useEffect(() => {
    rendererRef.current?.setShowVision(showVision);
  }, [showVision]);

  // Back to your own blob: letting go of the pinned one does that by itself.
  function followMe() {
    if (pinned) arena.unpin();
    else rendererRef.current?.follow();
  }

  return (
    <div className="arena">
      <canvas ref={canvasRef} className="arena-canvas" aria-label="Live arena" />

      <div className="hud hud-tl">
        <ConnectionBadge />
        <PlayerStatus variant="hud" strategyLabel={strategyLabel} />
        {pinned ? (
          <PinnedCard
            playerId={pinnedId}
            row={pinnedRow}
            following={mode === 'follow'}
            onFollow={() => rendererRef.current?.follow()}
          />
        ) : null}
        {pinNotice ? (
          <div className="hud-note" role="status">
            {pinNotice.text}
          </div>
        ) : null}
      </div>

      <div className="hud hud-tr">
        <MiniLeaderboard rows={rows || []} meId={meId} pinnedId={pinnedId} onPick={(id) => arena.pin(id)} />
      </div>

      <div className="hud hud-bl">
        {alive && (pinned || mode !== 'follow') ? (
          <button type="button" className="btn btn-primary btn-small" onClick={followMe}>
            Follow me
          </button>
        ) : null}
        {alive || pinned ? (
          <button
            type="button"
            className="btn btn-small"
            aria-pressed={showVision}
            onClick={() => setShowVision((on) => !on)}
          >
            {showVision ? 'Hide vision' : 'Show vision'}
          </button>
        ) : null}
        {mode !== 'fit' ? (
          <button type="button" className="btn btn-small" onClick={() => rendererRef.current?.fit()}>
            Fit arena
          </button>
        ) : null}
        <span className="hud-hint">Click a blob or a name on the board to follow it · scroll to zoom · drag to pan</span>
      </div>
    </div>
  );
}
