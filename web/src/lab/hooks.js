import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../api.js';
import { versionOf } from './live.js';

const isAbort = (error) => Boolean(error) && error.name === 'AbortError';

// The intervals are read when the next look is scheduled, so that the numbers arriving from the server (which may
// differ from the ones used until then) change how often the page looks without starting everything again.
function useLatest(value) {
  const ref = useRef(value);
  ref.current = value;
  return ref;
}

/** The sweeps in the results database, asked for again every `everyMs` (a new one may have been started). */
export function useLabSweeps(everyMs) {
  const [state, setState] = useState({ data: null, error: null, loading: true });
  const [nonce, setNonce] = useState(0);
  const every = useLatest(everyMs);

  useEffect(() => {
    let stopped = false;
    let timer = null;
    const controller = new AbortController();
    const load = async () => {
      if (!document.hidden) {
        try {
          const data = await api.labSweeps({ signal: controller.signal });
          if (!stopped) setState({ data, error: null, loading: false });
        } catch (error) {
          if (stopped || isAbort(error)) return;
          setState((s) => ({ data: s.data, error, loading: false }));
        }
      }
      if (!stopped) timer = setTimeout(load, every.current);
    };
    setState((s) => ({ data: s.data, error: null, loading: s.data === null }));
    load();
    return () => {
      stopped = true;
      clearTimeout(timer);
      controller.abort();
    };
  }, [every, nonce]);

  return { ...state, reload: useCallback(() => setNonce((n) => n + 1), []) };
}

/**
 * One sweep, kept current: the whole map once, then a look at how far the sweep has got every `busyMs` while it is
 * being worked on (every `idleMs` otherwise, and not while the tab is hidden), and the map again whenever it has
 * stored something new or has stopped being worked on. The last good answer stays on screen while a request fails.
 */
export function useLiveSweep(sweepId, { busyMs, idleMs }) {
  const [state, setState] = useState({ map: null, progress: null, error: null, loading: sweepId !== null && sweepId !== undefined });
  const [nonce, setNonce] = useState(0);
  const every = useLatest({ busyMs, idleMs });

  useEffect(() => {
    if (sweepId === null || sweepId === undefined) {
      setState({ map: null, progress: null, error: null, loading: false });
      return undefined;
    }
    let stopped = false;
    let inFlight = false;
    let timer = null;
    let shown = ''; // the version of the map on screen
    let running = false; // whether the sweep was being worked on at the last look
    const controller = new AbortController();
    const { signal } = controller;
    setState({ map: null, progress: null, error: null, loading: true });

    const loadMap = async () => {
      const map = await api.labSweep(sweepId, { signal });
      if (stopped) return;
      shown = versionOf(map.sweep.progress);
      running = map.sweep.progress.running;
      setState({ map, progress: map.sweep.progress, error: null, loading: false });
    };

    const loop = async () => {
      inFlight = true;
      if (!document.hidden) {
        try {
          if (shown === '') await loadMap();
          else {
            const { sweep } = await api.labProgress(sweepId, { signal });
            if (stopped) return;
            running = sweep.progress.running;
            if (versionOf(sweep.progress) !== shown) await loadMap();
            else setState((s) => ({ ...s, progress: sweep.progress, error: null }));
          }
        } catch (error) {
          if (stopped || isAbort(error)) return;
          setState((s) => ({ ...s, error, loading: false }));
        }
      }
      inFlight = false;
      if (!stopped) timer = setTimeout(loop, running ? every.current.busyMs : every.current.idleMs);
    };

    // coming back to the tab: look straight away
    const wake = () => {
      if (stopped || document.hidden || inFlight) return;
      clearTimeout(timer);
      loop();
    };
    document.addEventListener('visibilitychange', wake);
    loop();
    return () => {
      stopped = true;
      clearTimeout(timer);
      controller.abort();
      document.removeEventListener('visibilitychange', wake);
    };
  }, [sweepId, every, nonce]);

  return { ...state, version: versionOf(state.progress), reload: useCallback(() => setNonce((n) => n + 1), []) };
}

/** One cell in detail. The numbers stay on screen while they are fetched again because the sweep has moved on. */
export function useLabCell(sweepId, cell, version) {
  const [state, setState] = useState({ key: null, data: null, error: null, loading: false });
  const [nonce, setNonce] = useState(0);

  useEffect(() => {
    if (sweepId === null || sweepId === undefined || cell === null || cell === undefined) {
      setState({ key: null, data: null, error: null, loading: false });
      return undefined;
    }
    const key = `${sweepId}:${cell}`;
    let stopped = false;
    const controller = new AbortController();
    setState((s) => ({ key, data: s.key === key ? s.data : null, error: null, loading: true }));
    api.labCell(sweepId, cell, { signal: controller.signal }).then(
      (res) => {
        if (!stopped) setState({ key, data: res.detail, error: null, loading: false });
      },
      (error) => {
        if (!stopped && !isAbort(error)) setState((s) => ({ key, data: s.key === key ? s.data : null, error, loading: false }));
      },
    );
    return () => {
      stopped = true;
      controller.abort();
    };
  }, [sweepId, cell, version, nonce]);

  return { ...state, reload: useCallback(() => setNonce((n) => n + 1), []) };
}
