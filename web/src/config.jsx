import { createContext, useContext, useEffect, useState } from 'react';
import { api } from './api.js';
import { arena } from './arenaSocket.js';
import { DASHBOARD_DEFAULTS } from './lab/live.js';

// Used until GET /api/config answers (and whenever a field is missing from it).
export const DEFAULT_CONFIG = {
  tickRate: 20,
  snapshotHz: 10,
  capacity: 200,
  world: { width: 3000, height: 3000, patches: 10 },
  cell: { radiusFactor: 2 },
  vision: { base: 400, perRadius: 5 },
  spawn: { mass: 100, respawnSeconds: 5 },
  strategy: {
    maxSourceBytes: 20480,
    maxMemBytes: 8192,
    maxCallMs: 10,
    maxNameLength: 32,
    maxPrintLines: 50,
  },
  lab: { dashboard: DASHBOARD_DEFAULTS },
};

function merge(base, extra) {
  if (!extra || typeof extra !== 'object' || Array.isArray(extra)) return base;
  const out = { ...base };
  for (const [key, value] of Object.entries(extra)) {
    const isObject = value && typeof value === 'object' && !Array.isArray(value);
    out[key] = isObject && base[key] && typeof base[key] === 'object' ? merge(base[key], value) : value;
  }
  return out;
}

const ConfigContext = createContext({
  loaded: false,
  error: null,
  configVersion: null,
  config: DEFAULT_CONFIG,
});

export function ConfigProvider({ children }) {
  const [state, setState] = useState({
    loaded: false,
    error: null,
    configVersion: null,
    config: DEFAULT_CONFIG,
  });

  useEffect(() => {
    let cancelled = false;
    let timer = null;

    const load = (attempt) => {
      api.config().then(
        (res) => {
          if (cancelled) return;
          const config = merge(DEFAULT_CONFIG, res.config);
          arena.setTickRate(config.tickRate);
          setState({
            loaded: true,
            error: null,
            configVersion: res.configVersion ?? null,
            config,
          });
        },
        (error) => {
          if (cancelled) return;
          setState((s) => ({ ...s, error }));
          timer = setTimeout(() => load(attempt + 1), Math.min(10000, 1000 * 2 ** attempt));
        },
      );
    };

    load(0);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, []);

  return <ConfigContext.Provider value={state}>{children}</ConfigContext.Provider>;
}

export function useConfig() {
  return useContext(ConfigContext);
}
