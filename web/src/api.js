// All REST calls. Errors are `{ error, ...extra }` with a real HTTP status; they surface as ApiError.

export class ApiError extends Error {
  constructor(status, message, body) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.body = body && typeof body === 'object' ? body : {};
  }
}

let unauthorizedHandler = null;

// The auth context registers here so that a 401 from any call drops the client-side session
// and every protected page falls back to its login prompt.
export function setUnauthorizedHandler(handler) {
  unauthorizedHandler = handler;
}

async function request(method, url, body, options = {}) {
  let res;
  try {
    res = await fetch(url, {
      method,
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: options.signal,
    });
  } catch (err) {
    if (err && err.name === 'AbortError') throw err;
    throw new ApiError(0, 'Cannot reach the server. Check your connection and try again.', null);
  }

  let data = null;
  if (res.status !== 204) {
    const text = await res.text();
    if (text) {
      try {
        data = JSON.parse(text);
      } catch {
        data = null;
      }
    }
  }

  if (!res.ok) {
    const fallback = res.status >= 500 ? `Server error (${res.status})` : `Request failed (${res.status})`;
    const message = data && typeof data.error === 'string' && data.error ? data.error : fallback;
    const error = new ApiError(res.status, message, data);
    if (res.status === 401 && !options.keepSession && unauthorizedHandler) unauthorizedHandler(error);
    throw error;
  }
  return data;
}

const get = (url, options) => request('GET', url, undefined, options);

export const api = {
  config: () => get('/api/config'),
  me: () => get('/api/me'),
  register: (handle, password) => request('POST', '/api/register', { handle, password }, { keepSession: true }),
  login: (handle, password) => request('POST', '/api/login', { handle, password }, { keepSession: true }),
  logout: () => request('POST', '/api/logout', undefined, { keepSession: true }),
  rotateToken: () => request('POST', '/api/token/rotate'),

  strategies: () => get('/api/strategies'),
  strategy: (id) => get(`/api/strategies/${encodeURIComponent(id)}`),
  validate: (source) => request('POST', '/api/strategies/validate', { source }),
  saveStrategy: (source) => request('POST', '/api/strategies', { source }),
  spawn: (strategyId) => request('POST', '/api/spawn', { strategyId }),
  terminate: () => request('POST', '/api/terminate'),

  leaderboardLive: () => get('/api/leaderboard/live'),
  leaderboardHistory: ({ window = '24h', sort = 'peak' } = {}) =>
    get(`/api/leaderboard/history?window=${encodeURIComponent(window)}&sort=${encodeURIComponent(sort)}`),

  lives: () => get('/api/lives'),
  life: (id) => get(`/api/lives/${encodeURIComponent(id)}`),

  // The arena's admin only.
  adminDashboard: ({ window = '15m' } = {}, options) => get(`/api/admin/dashboard?window=${encodeURIComponent(window)}`, options),
  setBotCount: (slug, count) => request('PUT', `/api/admin/bots/${encodeURIComponent(slug)}`, { count }),
  setBotMix: (mix) => request('PUT', '/api/admin/bots', { mix }),

  docs: () => get('/api/docs'),
  examples: () => get('/api/examples'),

  // The experiment's results, read-only. `ref` is a sweep's name or number; a partnership length that never ends is "never".
  lab: {
    sweeps: (options) => get('/api/lab/sweeps', options),
    sweep: (ref, options) => get(`/api/lab/sweeps/${encodeURIComponent(ref)}`, options),
    cell: (ref, killerGain, meanPartnership, options) =>
      get(
        `/api/lab/sweeps/${encodeURIComponent(ref)}/cell?killerGain=${encodeURIComponent(killerGain)}&meanPartnership=${encodeURIComponent(meanPartnership)}`,
        options,
      ),
    // The arena's admin only: what the runner is doing, and starting or stopping a sweep (the body is a request as the server describes it).
    runner: (options) => get('/api/admin/lab/runner', options),
    start: (body) => request('POST', '/api/admin/lab/start', body),
    stop: () => request('POST', '/api/admin/lab/stop', {}),
  },
};

// Docs and examples are static for the lifetime of the server: fetch once per page load.
// A failed fetch is not cached, so the next visit retries.
const cache = new Map();

function cached(key, load) {
  if (!cache.has(key)) {
    const promise = load().catch((err) => {
      cache.delete(key);
      throw err;
    });
    cache.set(key, promise);
  }
  return cache.get(key);
}

export const loadDocs = () => cached('docs', api.docs).then((res) => res.pages || []);
export const loadExamples = () => cached('examples', api.examples).then((res) => res.examples || []);
