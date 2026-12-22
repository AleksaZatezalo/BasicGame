// One WebSocket connection shared by the whole app.
//
// Low-frequency data (connection status, hello, player state, leaderboard, the pinned blob) lives in an
// immutable `ui` object exposed to React through useSyncExternalStore. High-frequency field data
// (roster, pellets, snapshots) lives in the mutable `field` object, which the canvas renderer reads
// every frame without going through React.

import { SnapshotBuffer } from './snapshots.js';

export const DEFAULT_WORLD = { width: 3000, height: 3000, patches: 10 };

const MIN_BACKOFF_MS = 250;
const MAX_BACKOFF_MS = 5000;
const STABLE_MS = 3000; // a connection that lived this long resets the backoff

function wsUrl() {
  const scheme = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${scheme}//${window.location.host}/ws`;
}

function createArena() {
  let ui = {
    status: 'connecting', // 'connecting' | 'open' | 'reconnecting'
    everConnected: false,
    hello: null, // { world, radiusFactor, snapshotHz }
    pinnedId: null, // the player the viewer chose to follow, or null
    pinSeq: 0, // counts pin() and unpin() calls: the camera takes the hint each time, even for the same blob
    pinNotice: null, // { text, at } for a few seconds after the pinned blob disappears
    playerState: null,
    playerStateAt: 0, // Date.now() when playerState was received (cooldownMs counts from here)
    leaderboard: null, // null until the first board arrives
  };

  const field = {
    roster: new Map(), // playerId -> { id, name, owner, bot }
    pellets: new Map(), // pelletId -> [id, x, y, mass]
    buffer: new SnapshotBuffer(),
    pendingReset: false,
  };

  const listeners = new Set();
  let socket = null;
  let timer = null;
  let attempts = 0;
  let openedAt = 0;
  let running = false;
  let noticeTimer = null;
  let pinnedName = null;

  function emit() {
    for (const listener of listeners) listener();
  }

  function setUi(patch) {
    let changed = false;
    for (const key of Object.keys(patch)) {
      if (ui[key] !== patch[key]) {
        changed = true;
        break;
      }
    }
    if (!changed) return;
    ui = { ...ui, ...patch };
    emit();
  }

  function clearField() {
    field.roster.clear();
    field.pellets.clear();
    field.buffer.reset();
    field.pendingReset = false;
  }

  // After a reconnect the old picture stays on screen until the first message of the new session.
  function applyPendingReset() {
    if (field.pendingReset) clearField();
  }

  function setPlayerState(state) {
    setUi({ playerState: state || null, playerStateAt: Date.now() });
  }

  const ownId = () => {
    const state = ui.playerState;
    return state && state.status === 'alive' && state.playerId != null ? state.playerId : null;
  };

  function nameOf(playerId) {
    const known = field.roster.get(playerId)?.name;
    if (known) return known;
    const row = Array.isArray(ui.leaderboard) ? ui.leaderboard.find((r) => r.playerId === playerId) : null;
    return row?.name ?? null;
  }

  // Follow a blob with the camera and keep it highlighted. Pinning your own blob is following yourself.
  function pin(playerId) {
    clearTimeout(noticeTimer);
    pinnedName = playerId === ownId() ? null : nameOf(playerId);
    setUi({ pinnedId: playerId === ownId() ? null : playerId, pinSeq: ui.pinSeq + 1, pinNotice: null });
  }

  function unpin() {
    clearTimeout(noticeTimer);
    pinnedName = null;
    setUi({ pinnedId: null, pinSeq: ui.pinSeq + 1, pinNotice: null });
  }

  // The pinned blob was eaten, or ended, or the arena restarted: let go of it and say so for a moment.
  function losePinned() {
    const notice = { text: `${pinnedName || 'The blob you pinned'} is gone`, at: Date.now() };
    pinnedName = null;
    setUi({ pinnedId: null, pinNotice: notice });
    clearTimeout(noticeTimer);
    noticeTimer = setTimeout(() => {
      if (ui.pinNotice === notice) setUi({ pinNotice: null });
    }, 6000);
  }

  function onHello(msg) {
    field.pendingReset = true;
    const snapshotHz = Number.isFinite(msg.snapshotHz) && msg.snapshotHz > 0 ? msg.snapshotHz : 10;
    field.buffer.setSnapshotRate(snapshotHz);
    setUi({
      hello: {
        world: msg.world && msg.world.width ? msg.world : DEFAULT_WORLD,
        radiusFactor: Number.isFinite(msg.radiusFactor) ? msg.radiusFactor : 2,
        snapshotHz,
      },
    });
  }

  function onRoster(msg) {
    applyPendingReset();
    if (msg.full) field.roster.clear();
    for (const player of Array.isArray(msg.players) ? msg.players : []) {
      if (player && player.id != null) field.roster.set(player.id, player);
    }
    if (!msg.full) {
      for (const id of Array.isArray(msg.removed) ? msg.removed : []) field.roster.delete(id);
    }
  }

  function onSnapshot(msg) {
    applyPendingReset();
    if (msg.full) field.pellets.clear();
    for (const pellet of Array.isArray(msg.pAdd) ? msg.pAdd : []) field.pellets.set(pellet[0], pellet);
    for (const id of Array.isArray(msg.pDel) ? msg.pDel : []) field.pellets.delete(id);
    const cells = Array.isArray(msg.cells) ? msg.cells : [];
    field.buffer.push(typeof msg.tick === 'number' ? msg.tick : NaN, cells, Array.isArray(msg.moving) ? msg.moving : [], performance.now());
    if (ui.pinnedId !== null && !cells.some((cell) => cell[1] === ui.pinnedId)) losePinned();
  }

  function handleMessage(raw) {
    let msg;
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }
    if (!msg || typeof msg.type !== 'string') return;
    switch (msg.type) {
      case 'hello':
        onHello(msg);
        break;
      case 'state':
        setPlayerState(msg.state);
        break;
      case 'roster':
        onRoster(msg);
        break;
      case 'snapshot':
        onSnapshot(msg);
        break;
      case 'leaderboard':
        setUi({ leaderboard: Array.isArray(msg.rows) ? msg.rows : [] });
        break;
      default:
        break;
    }
  }

  function scheduleReconnect() {
    if (!running || timer) return;
    const delay = Math.min(MAX_BACKOFF_MS, MIN_BACKOFF_MS * 2 ** attempts);
    attempts = Math.min(attempts + 1, 12);
    timer = setTimeout(() => {
      timer = null;
      connect();
    }, delay);
  }

  function connect() {
    if (!running || socket) return;
    setUi({ status: ui.everConnected ? 'reconnecting' : 'connecting' });
    let sock;
    try {
      sock = new WebSocket(wsUrl());
    } catch {
      scheduleReconnect();
      return;
    }
    socket = sock;
    sock.onopen = () => {
      if (socket !== sock) return;
      openedAt = Date.now();
      setUi({ status: 'open', everConnected: true });
    };
    sock.onmessage = (event) => {
      if (socket === sock && typeof event.data === 'string') handleMessage(event.data);
    };
    sock.onclose = () => {
      if (socket !== sock) return;
      socket = null;
      if (openedAt && Date.now() - openedAt >= STABLE_MS) attempts = 0;
      openedAt = 0;
      setUi({ status: 'reconnecting' });
      scheduleReconnect();
    };
    sock.onerror = () => {
      // an error is always followed by close, which schedules the reconnect
    };
  }

  function dropSocket() {
    clearTimeout(timer);
    timer = null;
    if (socket) {
      const old = socket;
      socket = null;
      old.onopen = old.onmessage = old.onclose = old.onerror = null;
      try {
        old.close();
      } catch {
        // already closed
      }
    }
  }

  function getBlob(playerId) {
    const snap = playerId == null ? null : field.buffer.latest();
    if (!snap) return null;
    let mass = 0;
    let cells = 0;
    for (const cell of snap.cells) {
      if (cell[1] === playerId) {
        mass += cell[4];
        cells++;
      }
    }
    return cells > 0 ? { mass, cells } : null;
  }

  return {
    field,

    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },

    getUi: () => ui,

    start() {
      if (running) return;
      running = true;
      connect();
    },

    stop() {
      running = false;
      dropSocket();
    },

    // Reconnect right away (after login or logout the session cookie changed, and the server
    // binds a socket to a session when it connects).
    reconnect() {
      if (!running) return;
      attempts = 0;
      dropSocket();
      connect();
    },

    // Used for state the REST API hands back (me, login, spawn); the socket keeps it current after.
    setPlayerState,

    setTickRate(ticksPerSecond) {
      field.buffer.setTickRate(ticksPerSecond);
    },

    sample: (now) => field.buffer.sample(now),

    pin,
    unpin,

    // One player's total mass and number of cells in the newest snapshot, or null if it isn't there.
    getBlob,

    getOwnMass() {
      const id = ownId();
      return id === null ? null : (getBlob(id)?.mass ?? null);
    },
  };
}

export const arena = createArena();

if (typeof window !== 'undefined' && typeof WebSocket !== 'undefined') {
  const onOnline = () => {
    if (arena.getUi().status !== 'open') arena.reconnect();
  };
  arena.start();
  window.addEventListener('online', onOnline);
  if (import.meta.hot) {
    import.meta.hot.dispose(() => {
      window.removeEventListener('online', onOnline);
      arena.stop();
    });
  }
}
