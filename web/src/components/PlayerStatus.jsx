import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api.js';
import { arena } from '../arenaSocket.js';
import { useAuth } from '../auth.jsx';
import { formatMass, formatSeconds } from '../format.js';
import { useArena, useOwnMass, useRespawnCooldown } from '../hooks.js';

// The player's own state (idle / queued / alive), shared by the Play page and the arena HUD.
// While alive it also offers to end the blob (after a confirmation); while queued, to leave the queue.
export default function PlayerStatus({ variant = 'card', strategyLabel = null, extraCooldownEndsAt = 0, showLinks = true }) {
  const { playerState: state } = useArena();
  const { account } = useAuth();
  const cooldown = useRespawnCooldown(extraCooldownEndsAt);
  const alive = state?.status === 'alive';
  const mass = useOwnMass(alive);
  const [confirming, setConfirming] = useState(false);
  const [ending, setEnding] = useState(false);
  const [problem, setProblem] = useState(null);

  // A confirmation or an error message belongs to the state it was shown in.
  useEffect(() => {
    setConfirming(false);
    setProblem(null);
  }, [state?.status]);

  async function end() {
    setEnding(true);
    setProblem(null);
    try {
      const res = await api.terminate();
      if (res && res.state) arena.setPlayerState(res.state);
    } catch (err) {
      setProblem(err.message);
      // the blob may have died in the meantime: show what is true now
      api.me().then((res) => res.state && arena.setPlayerState(res.state), () => {});
    } finally {
      setEnding(false);
      setConfirming(false);
    }
  }

  let kind = 'unknown';
  let label = 'Unknown';
  let detail = 'Waiting for the server…';
  if (!state && !account) {
    label = 'Spectating';
    detail = 'Log in and spawn a blob to play';
  } else if (state) {
    kind = state.status;
    if (state.status === 'alive') {
      label = 'Alive';
      detail = mass !== null ? `Mass ${formatMass(mass)}` : 'Your blob is in the arena';
      if (strategyLabel) detail += ` · ${strategyLabel}`;
    } else if (state.status === 'queued') {
      label = 'Queued';
      detail = state.queuePosition != null ? `Queue position ${state.queuePosition}` : 'Waiting for a free slot';
    } else {
      label = 'Idle';
      detail = cooldown > 0 ? `Respawn available in ${formatSeconds(cooldown)}` : 'Ready to spawn';
    }
  }

  const postMortem = showLinks && state && state.status === 'idle' && state.lastLifeId != null;

  return (
    <div className={`status status-${variant}`} aria-live="polite">
      <div className="status-head">
        <span className={`dot dot-${kind}`} aria-hidden="true" />
        <strong>{label}</strong>
      </div>
      <div className="status-detail">{detail}</div>
      {postMortem ? (
        <Link className="status-link" to={`/lives/${state.lastLifeId}`}>
          Read the post-mortem
        </Link>
      ) : null}

      {state?.status === 'queued' ? (
        <div className="status-actions">
          <button type="button" className="btn btn-small" onClick={end} disabled={ending}>
            {ending ? 'Leaving…' : 'Leave the queue'}
          </button>
        </div>
      ) : null}
      {alive && !confirming ? (
        <div className="status-actions">
          <button type="button" className="btn btn-small" onClick={() => setConfirming(true)}>
            Terminate blob
          </button>
        </div>
      ) : null}
      {alive && confirming ? (
        <div className="status-actions" role="group" aria-label="Confirm terminating your blob">
          <span className="status-ask">End this life? Your mass is lost.</span>
          <button type="button" className="btn btn-danger btn-small" onClick={end} disabled={ending}>
            {ending ? 'Terminating…' : 'Yes, terminate'}
          </button>
          <button type="button" className="btn btn-small" onClick={() => setConfirming(false)} disabled={ending}>
            Keep playing
          </button>
        </div>
      ) : null}
      {problem ? (
        <div className="status-problem" role="alert">
          {problem}
        </div>
      ) : null}
    </div>
  );
}
