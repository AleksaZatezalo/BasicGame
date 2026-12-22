import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { api } from './api.js';
import { arena } from './arenaSocket.js';

export function useArena() {
  return useSyncExternalStore(arena.subscribe, arena.getUi);
}

// Runs `fn` whenever `deps` change. Keeps the previous data while reloading (reload()) but drops
// it when the deps change, and ignores responses from superseded requests.
export function useAsync(fn, deps) {
  const [state, setState] = useState({ data: null, error: null, loading: true });
  const [nonce, setNonce] = useState(0);
  const previousDeps = useRef(deps);

  useEffect(() => {
    let cancelled = false;
    const changed =
      previousDeps.current.length !== deps.length || deps.some((d, i) => !Object.is(d, previousDeps.current[i]));
    previousDeps.current = deps;
    setState((s) => ({ data: changed ? null : s.data, error: null, loading: true }));
    Promise.resolve()
      .then(() => fn())
      .then(
        (data) => {
          if (!cancelled) setState({ data, error: null, loading: false });
        },
        (error) => {
          if (!cancelled) setState({ data: null, error, loading: false });
        },
      );
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, nonce]);

  const reload = useCallback(() => setNonce((n) => n + 1), []);
  return { ...state, reload };
}

export function useNow(intervalMs = 1000, enabled = true) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!enabled) return undefined;
    setNow(Date.now());
    const id = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(id);
  }, [intervalMs, enabled]);
  return now;
}

export function useDocumentTitle(title) {
  useEffect(() => {
    document.title = title ? `${title} · Blob Arena` : 'Blob Arena';
  }, [title]);
}

// Live leaderboard rows: the socket's once-a-second board while it is up, otherwise a poll of
// GET /api/leaderboard/live every 2 s.
export function useLiveLeaderboard() {
  const { status, leaderboard } = useArena();
  const fromSocket = status === 'open' && leaderboard !== null;
  const [polled, setPolled] = useState(null);
  const [error, setError] = useState(null);

  useEffect(() => {
    if (fromSocket) return undefined;
    let cancelled = false;
    const load = () =>
      api.leaderboardLive().then(
        (res) => {
          if (cancelled) return;
          setPolled(res.rows || []);
          setError(null);
        },
        (err) => {
          if (!cancelled) setError(err);
        },
      );
    load();
    const id = setInterval(load, 2000);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, [fromSocket]);

  const rows = fromSocket ? leaderboard : (polled ?? leaderboard);
  return {
    rows,
    source: fromSocket ? 'socket' : 'poll',
    error: fromSocket ? null : error,
    loading: rows === null && !error,
  };
}

// The admin dashboard, kept current: each answer is followed by the next request, a second after
// the last one started, and nothing is asked while the tab is hidden. The last good answer stays on
// screen if a request fails, with the error beside it. refresh() asks again right away.
export function useLiveDashboard(window, enabled = true) {
  const [state, setState] = useState({ data: null, error: null, updatedAt: 0 });
  const [nonce, setNonce] = useState(0);

  useEffect(() => {
    if (!enabled) return undefined;
    let stopped = false;
    let timer = null;
    let controller = null;
    const loop = async () => {
      if (stopped) return;
      if (document.hidden) {
        timer = setTimeout(loop, 1000);
        return;
      }
      const started = Date.now();
      controller = new AbortController();
      try {
        const data = await api.adminDashboard({ window }, { signal: controller.signal });
        if (stopped) return;
        setState({ data, error: null, updatedAt: Date.now() });
      } catch (error) {
        if (stopped || (error && error.name === 'AbortError')) return;
        setState((s) => ({ ...s, error }));
      }
      timer = setTimeout(loop, Math.max(250, 1000 - (Date.now() - started)));
    };
    loop();
    return () => {
      stopped = true;
      clearTimeout(timer);
      controller?.abort();
    };
  }, [window, enabled, nonce]);

  const refresh = useCallback(() => setNonce((n) => n + 1), []);
  return { ...state, refresh };
}

// Remaining milliseconds until `endsAt` (epoch ms); re-renders four times a second while it runs.
export function useCountdown(endsAt) {
  const [, setTick] = useState(0);
  const remaining = Math.max(0, endsAt - Date.now());
  const running = remaining > 0;
  useEffect(() => {
    if (!running) return undefined;
    const id = setInterval(() => setTick((n) => n + 1), 250);
    return () => clearInterval(id);
  }, [running]);
  return remaining;
}

// Total mass of the player's own cells, re-read a few times a second while alive.
export function useOwnMass(active) {
  const [mass, setMass] = useState(null);
  useEffect(() => {
    if (!active) {
      setMass(null);
      return undefined;
    }
    const read = () => setMass(arena.getOwnMass());
    read();
    const id = setInterval(read, 400);
    return () => clearInterval(id);
  }, [active]);
  return mass;
}

// One player's total mass and number of cells, re-read a few times a second while it is in the arena.
// Null when it isn't there.
export function useBlob(playerId) {
  const [blob, setBlob] = useState(null);
  useEffect(() => {
    if (playerId == null) {
      setBlob(null);
      return undefined;
    }
    const read = () =>
      setBlob((old) => {
        const next = arena.getBlob(playerId);
        return old && next && old.mass === next.mass && old.cells === next.cells ? old : next;
      });
    read();
    const id = setInterval(read, 400);
    return () => clearInterval(id);
  }, [playerId]);
  return blob;
}

// Milliseconds left on the respawn cooldown. The server reports the remaining time when it sends
// the state, so the end is counted from the moment we received it. `extraEndsAt` lets a page add
// a cooldown it learned from a 429 response.
export function useRespawnCooldown(extraEndsAt = 0) {
  const { playerState, playerStateAt } = useArena();
  const fromState = playerState ? playerStateAt + (playerState.cooldownMs || 0) : 0;
  return useCountdown(Math.max(fromState, extraEndsAt));
}
