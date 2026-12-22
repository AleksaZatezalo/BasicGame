// How the lab page keeps its data current: a list of sweeps polled while one runs, and answers fetched again when
// something they depend on changes, with the last answer left on screen while the next is on its way.

import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../../api.js';
import { pollDelayMs, refreshDue } from '../../lab/model.js';

const aborted = (error) => error && error.name === 'AbortError';

/**
 * `load(signal)` is called when `key` changes, and again when `refreshKey` changes (or on reload()). A new key drops the
 * old answer; a new refreshKey keeps it until the next one arrives, and if that fails the old one stays with the error beside it.
 * Returns { data, error, busy }: `busy` is true while a request is out, including a refresh that has data to show meanwhile.
 */
export function useRemote(load, key, refreshKey = 0) {
  const [state, setState] = useState({ key, data: null, error: null, busy: true });
  const [nonce, setNonce] = useState(0);
  const latest = useRef(load);
  latest.current = load;

  useEffect(() => {
    const controller = new AbortController();
    let cancelled = false;
    setState((s) => ({ key, data: s.key === key ? s.data : null, error: null, busy: true }));
    Promise.resolve()
      .then(() => latest.current(controller.signal))
      .then(
        (data) => {
          if (!cancelled) setState({ key, data, error: null, busy: false });
        },
        (error) => {
          if (cancelled || aborted(error)) return;
          setState((s) => ({ key, data: s.key === key ? s.data : null, error, busy: false }));
        },
      );
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [key, refreshKey, nonce]);

  const reload = useCallback(() => setNonce((n) => n + 1), []);
  const current = state.key === key;
  return { data: current ? state.data : null, error: current ? state.error : null, busy: current ? state.busy : true, reload };
}

/**
 * The list of sweeps in the results file, each with how far it has got, asked again every `pollSeconds` while one is running and
 * less often while none is (the config says how often: it comes with the list). Nothing is asked while the tab is hidden. The last
 * good list stays on screen if a request fails.
 */
export function useSweepList() {
  const [state, setState] = useState({ data: null, error: null, updatedAt: 0 });
  const [nonce, setNonce] = useState(0);

  useEffect(() => {
    let stopped = false;
    let timer = null;
    let controller = null;
    let delay = 0;
    const loop = async () => {
      if (stopped) return;
      if (document.hidden) {
        timer = setTimeout(loop, 1000);
        return;
      }
      controller = new AbortController();
      try {
        const data = await api.lab.sweeps({ signal: controller.signal });
        if (stopped) return;
        delay = pollDelayMs(data);
        setState({ data, error: null, updatedAt: Date.now() });
      } catch (error) {
        if (stopped || aborted(error)) return;
        setState((s) => ({ ...s, error }));
        delay = delay || pollDelayMs(null); // as often as before, or slowly if there never was an answer to say how often
      }
      timer = setTimeout(loop, delay);
    };
    loop();
    return () => {
      stopped = true;
      clearTimeout(timer);
      controller?.abort();
    };
  }, [nonce]);

  const reload = useCallback(() => setNonce((n) => n + 1), []);
  return { ...state, reload };
}

/**
 * A number that goes up when what is on show is due to be fetched again (see refreshDue): when the sweep's progress shows a run
 * has finished, or generations have come in and `detailRefreshSeconds` have passed since the last time. `progress` is the sweep's.
 * It starts again from nothing when `sweepKey` changes.
 */
export function useRefreshToken(sweepKey, progress, live) {
  const [token, setToken] = useState(0);
  const seen = useRef(null);
  const forKey = useRef(sweepKey);

  useEffect(() => {
    if (forKey.current !== sweepKey) {
      forKey.current = sweepKey;
      seen.current = null;
    }
    if (!progress || !live) return;
    const now = Date.now();
    if (!seen.current) {
      seen.current = { runsDone: progress.runsDone, generationsDone: progress.generationsDone, at: now };
      return;
    }
    if (refreshDue(seen.current, progress, now, live)) {
      seen.current = { runsDone: progress.runsDone, generationsDone: progress.generationsDone, at: now };
      setToken((t) => t + 1);
    }
  }, [sweepKey, progress, live]);

  return token;
}
