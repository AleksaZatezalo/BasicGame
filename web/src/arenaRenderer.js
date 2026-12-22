// Imperative canvas renderer for the live arena. One canvas, one requestAnimationFrame loop.
// It reads the shared socket store directly each frame, so snapshots never go through React.
//
// Camera modes: 'follow' (track the centroid of one player's cells: your own while you are alive,
// or the blob that was pinned by clicking it or its row on the leaderboard), 'fit' (whole arena
// fitted to the window) and 'free' (the user panned or zoomed). Wheel zooms, dragging pans and
// turns follow off. Positions are in world units; zoom is CSS pixels per world unit.

import { arena, DEFAULT_WORLD } from './arenaSocket.js';
import { playerStyle } from './colors.js';

const TAU = Math.PI * 2;
const FONT_FAMILY = 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
const MAX_ZOOM = 4;
const FIT_PADDING = 60; // world units of void kept around the wall when fitting
const MIN_NAME_FONT = 7; // px; smaller names are hidden
const READABLE_RADIUS_PX = 22; // follow zoom keeps your blob at least this big on screen
const FOOD_COLORS = ['#7fd48c', '#6fc3df', '#c9a0ff', '#f2d07a', '#ff9f9f', '#9fb4ff'];
const EJECTED_MASS = 5; // static pellets at least this heavy are ejected mass, not food
const PIN_COLOR = '#ffd166'; // the halo and minimap dot of the pinned blob
const PIN_GLOW = 'rgba(255,209,102,0.25)';

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const pelletRadius = (mass) => 1.6 + 0.9 * Math.sqrt(mass);

export function createArenaRenderer(canvas, { onModeChange } = {}) {
  const ctx = canvas.getContext('2d');
  const cam = { x: DEFAULT_WORLD.width / 2, y: DEFAULT_WORLD.height / 2, zoom: 0.25 };
  const nameWidths = new Map();

  let w = 0;
  let h = 0;
  let world = DEFAULT_WORLD;
  let vision = { base: 400, perRadius: 5 }; // per cell: base + perRadius * radius (from /api/config)
  let showVision = false;
  let mode = 'fit';
  let userZoom = null; // manual zoom while following; null = automatic
  let lastFocusId; // who the camera was following on the previous frame (undefined before the first)
  let seenPinSeq = arena.getUi().pinSeq;
  let cellsNow = []; // the cells of the frame on screen, for finding the one that was clicked
  let radiusNow = 2;
  let snapCamera = true;
  let fitZoom = 0.25;
  let lastTime = performance.now();
  let raf = 0;
  let drag = null;
  let minimap = { x: 0, y: 0, w: 0, h: 0 };

  function setMode(next) {
    if (mode === next) return;
    mode = next;
    if (onModeChange) onModeChange(next);
  }

  // ---- sizing -------------------------------------------------------------------------------

  function resize() {
    const cw = canvas.clientWidth;
    const ch = canvas.clientHeight;
    if (!cw || !ch) return false;
    const dpr = window.devicePixelRatio || 1;
    const bw = Math.max(1, Math.round(cw * dpr));
    const bh = Math.max(1, Math.round(ch * dpr));
    if (canvas.width !== bw || canvas.height !== bh) {
      canvas.width = bw;
      canvas.height = bh;
    }
    w = cw;
    h = ch;
    ctx.setTransform(bw / cw, 0, 0, bh / ch, 0, 0);
    return true;
  }

  // ---- camera -------------------------------------------------------------------------------

  function clampCamera() {
    cam.x = clamp(cam.x, 0, world.width);
    cam.y = clamp(cam.y, 0, world.height);
  }

  function autoZoom(followed, radiusFactor) {
    let maxRadius = 0;
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const c of followed) {
      const r = radiusFactor * Math.sqrt(c.mass);
      maxRadius = Math.max(maxRadius, r);
      minX = Math.min(minX, c.x - r);
      maxX = Math.max(maxX, c.x + r);
      minY = Math.min(minY, c.y - r);
      maxY = Math.max(maxY, c.y + r);
    }
    // Show roughly the blob's vision, but keep a small blob big enough on screen to read its
    // name, and never zoom in so far that a split blob's cells fall off screen.
    const short = Math.min(w, h);
    const visionZoom = short / ((vision.base + vision.perRadius * maxRadius) * 1.7);
    const readableZoom = READABLE_RADIUS_PX / Math.max(1, maxRadius);
    const spreadZoom = short / Math.max(1, (maxX - minX) * 1.4, (maxY - minY) * 1.4);
    return Math.min(Math.max(visionZoom, readableZoom), spreadZoom, MAX_ZOOM);
  }

  // `focusId` is who the camera follows when it follows anyone: the pinned blob, else your own.
  function updateCamera(dt, followed, focusId, radiusFactor) {
    fitZoom = Math.min(w / (world.width + 2 * FIT_PADDING), h / (world.height + 2 * FIT_PADDING));
    const { pinSeq } = arena.getUi();
    if (pinSeq !== seenPinSeq || focusId !== lastFocusId) {
      // Somebody asked to follow a blob, or let go of one; or what we follow changed by itself
      // (you spawned, you died, the pinned blob was eaten): follow what there is, or show it all.
      seenPinSeq = pinSeq;
      userZoom = null;
      setMode(focusId !== null ? 'follow' : 'fit');
    }
    lastFocusId = focusId;
    if (mode === 'follow' && focusId === null) setMode('fit');

    let target = null;
    if (mode === 'fit') {
      target = { x: world.width / 2, y: world.height / 2, zoom: fitZoom };
    } else if (mode === 'follow' && followed.length) {
      let mass = 0;
      let sx = 0;
      let sy = 0;
      for (const c of followed) {
        mass += c.mass;
        sx += c.x * c.mass;
        sy += c.y * c.mass;
      }
      target = {
        x: mass > 0 ? sx / mass : followed[0].x,
        y: mass > 0 ? sy / mass : followed[0].y,
        zoom: userZoom !== null ? userZoom : autoZoom(followed, radiusFactor),
      };
    }
    if (target) {
      const k = snapCamera ? 1 : 1 - Math.exp(-dt * 7);
      cam.x += (target.x - cam.x) * k;
      cam.y += (target.y - cam.y) * k;
      cam.zoom += (target.zoom - cam.zoom) * k;
      snapCamera = false;
    }
    cam.zoom = clamp(cam.zoom, fitZoom * 0.8, MAX_ZOOM);
    clampCamera();
  }

  // ---- drawing ------------------------------------------------------------------------------

  function gridLines(stepX, stepY, x0, y0, x1, y1) {
    ctx.beginPath();
    for (let x = Math.ceil(x0 / stepX) * stepX; x <= x1; x += stepX) {
      ctx.moveTo(x, y0);
      ctx.lineTo(x, y1);
    }
    for (let y = Math.ceil(y0 / stepY) * stepY; y <= y1; y += stepY) {
      ctx.moveTo(x0, y);
      ctx.lineTo(x1, y);
    }
    ctx.stroke();
  }

  function drawArena(vx0, vy0, vx1, vy1) {
    const W = world.width;
    const H = world.height;
    const zoom = cam.zoom;
    ctx.fillStyle = '#0d121b';
    ctx.fillRect(0, 0, W, H);

    const x0 = Math.max(0, vx0);
    const y0 = Math.max(0, vy0);
    const x1 = Math.min(W, vx1);
    const y1 = Math.min(H, vy1);
    const patches = Math.max(1, world.patches || 10);
    const patchW = W / patches;
    const patchH = H / patches;

    if (patchW / 3 * zoom >= 16) {
      ctx.strokeStyle = 'rgba(255,255,255,0.035)';
      ctx.lineWidth = 1 / zoom;
      gridLines(patchW / 3, patchH / 3, x0, y0, x1, y1);
    }
    ctx.strokeStyle = 'rgba(140,170,255,0.11)';
    ctx.lineWidth = 1.2 / zoom;
    gridLines(patchW, patchH, x0, y0, x1, y1);

    const wall = Math.max(6, 4 / zoom);
    ctx.lineWidth = wall;
    ctx.strokeStyle = 'rgba(255,93,115,0.85)';
    ctx.strokeRect(-wall / 2, -wall / 2, W + wall, H + wall);
  }

  function drawPellets(vx0, vy0, vx1, vy1) {
    const zoom = cam.zoom;
    const margin = 12;
    const paths = FOOD_COLORS.map(() => new Path2D());
    const heavy = [];
    for (const p of arena.field.pellets.values()) {
      const x = p[1];
      const y = p[2];
      if (x < vx0 - margin || x > vx1 + margin || y < vy0 - margin || y > vy1 + margin) continue;
      if (p[3] >= EJECTED_MASS) {
        heavy.push(p);
        continue;
      }
      const r = Math.max(pelletRadius(p[3]), 1.4 / zoom);
      const path = paths[Math.abs(p[0] | 0) % FOOD_COLORS.length];
      path.moveTo(x + r, y);
      path.arc(x, y, r, 0, TAU);
    }
    ctx.globalAlpha = 0.9;
    for (let i = 0; i < paths.length; i++) {
      ctx.fillStyle = FOOD_COLORS[i];
      ctx.fill(paths[i]);
    }
    ctx.globalAlpha = 1;
    for (const p of heavy) drawMass(p[1], p[2], p[3], '#e6ebff', '#5b9dff');
  }

  // Ejected mass: bigger than food, with a bright rim.
  function drawMass(x, y, mass, fill, rim) {
    const zoom = cam.zoom;
    const r = Math.max(pelletRadius(mass), 2.4 / zoom);
    ctx.beginPath();
    ctx.arc(x, y, r, 0, TAU);
    ctx.fillStyle = fill;
    ctx.fill();
    ctx.lineWidth = 1.6 / zoom;
    ctx.strokeStyle = rim;
    ctx.stroke();
  }

  function drawMoving(moving, vx0, vy0, vx1, vy1) {
    for (const m of moving) {
      if (m[0] < vx0 - 20 || m[0] > vx1 + 20 || m[1] < vy0 - 20 || m[1] > vy1 + 20) continue;
      drawMass(m[0], m[1], m[2], '#ffe9a8', '#ffb454');
    }
  }

  // Dashed ring per cell of the followed blob: how far this cell sees.
  function drawVision(followed, radiusFactor) {
    if (!showVision || !followed.length) return;
    const zoom = cam.zoom;
    ctx.save();
    ctx.setLineDash([10 / zoom, 8 / zoom]);
    ctx.lineWidth = 1.5 / zoom;
    ctx.strokeStyle = 'rgba(255,255,255,0.4)';
    for (const c of followed) {
      ctx.beginPath();
      ctx.arc(c.x, c.y, vision.base + vision.perRadius * radiusFactor * Math.sqrt(c.mass), 0, TAU);
      ctx.stroke();
    }
    ctx.restore();
  }

  function drawCells(cells, ownId, pinnedId, radiusFactor, vx0, vy0, vx1, vy1) {
    const zoom = cam.zoom;
    const sorted = cells.slice().sort((a, b) => a.mass - b.mass);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.lineJoin = 'round';
    for (const c of sorted) {
      const r = radiusFactor * Math.sqrt(c.mass);
      if (c.x + r < vx0 || c.x - r > vx1 || c.y + r < vy0 || c.y - r > vy1) continue;
      const style = playerStyle(c.pid);
      ctx.globalAlpha = c.a;
      ctx.beginPath();
      ctx.arc(c.x, c.y, r, 0, TAU);
      ctx.fillStyle = style.fill;
      ctx.fill();
      ctx.lineWidth = Math.max(1.5 / zoom, r * 0.07);
      ctx.strokeStyle = style.stroke;
      ctx.stroke();
      if (c.pid === ownId) drawRing(c, r, 'rgba(255,255,255,0.2)', '#ffffff');
      else if (c.pid === pinnedId) drawRing(c, r, PIN_GLOW, PIN_COLOR);
      drawName(c, r);
    }
    ctx.globalAlpha = 1;
  }

  // A halo around a cell: white for your own blob, gold for the one that was pinned.
  function drawRing(c, r, glow, color) {
    const zoom = cam.zoom;
    ctx.beginPath();
    ctx.arc(c.x, c.y, r + 6 / zoom, 0, TAU);
    ctx.lineWidth = 6 / zoom;
    ctx.strokeStyle = glow;
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(c.x, c.y, r + 2.5 / zoom, 0, TAU);
    ctx.lineWidth = 3 / zoom;
    ctx.strokeStyle = color;
    ctx.stroke();
  }

  function nameWidthAt100(name) {
    let width = nameWidths.get(name);
    if (width === undefined) {
      if (nameWidths.size > 2000) nameWidths.clear();
      ctx.font = `600 100px ${FONT_FAMILY}`;
      width = Math.max(1, ctx.measureText(name).width);
      nameWidths.set(name, width);
    }
    return width;
  }

  // The strategy name inside a blob, drawn right after the blob so bigger blobs cover smaller
  // names. The size is chosen to fit the blob; if that is too small to read, no name is drawn.
  function drawName(c, radius) {
    const zoom = cam.zoom;
    const screenRadius = radius * zoom;
    if (screenRadius < 9) return;
    const player = arena.field.roster.get(c.pid);
    if (!player || !player.name) return;
    const fit = (screenRadius * 1.75 * 100) / nameWidthAt100(player.name);
    const size = Math.min(screenRadius * 0.6, fit, 48); // screen px
    if (size < MIN_NAME_FONT) return;
    ctx.font = `600 ${(size / zoom).toFixed(2)}px ${FONT_FAMILY}`;
    ctx.lineWidth = Math.max(2, size * 0.16) / zoom;
    ctx.strokeStyle = 'rgba(0,0,0,0.55)';
    ctx.strokeText(player.name, c.x, c.y);
    ctx.fillStyle = '#ffffff';
    ctx.fillText(player.name, c.x, c.y);
  }

  // The pinned blob's name above it, in screen space so that it stays readable when the blob is a dot.
  function drawPinLabel(cells, pinnedId, radiusFactor) {
    if (pinnedId === null) return;
    let mass = 0;
    let sx = 0;
    let top = Infinity;
    for (const c of cells) {
      if (c.pid !== pinnedId || c.a !== 1) continue;
      mass += c.mass;
      sx += c.x * c.mass;
      top = Math.min(top, c.y - radiusFactor * Math.sqrt(c.mass));
    }
    if (mass <= 0) return;
    const name = arena.field.roster.get(pinnedId)?.name;
    if (!name) return;
    const x = w / 2 + (sx / mass - cam.x) * cam.zoom;
    const y = h / 2 + (top - cam.y) * cam.zoom - 14;
    if (x < 0 || x > w || y < -20 || y > h) return;

    ctx.font = `600 12px ${FONT_FAMILY}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const width = ctx.measureText(name).width + 16;
    const left = clamp(x - width / 2, 4, Math.max(4, w - width - 4));
    const mid = Math.max(14, y);
    ctx.beginPath();
    if (ctx.roundRect) ctx.roundRect(left, mid - 10, width, 20, 10);
    else ctx.rect(left, mid - 10, width, 20);
    ctx.fillStyle = 'rgba(14,18,27,0.88)';
    ctx.fill();
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = PIN_COLOR;
    ctx.stroke();
    ctx.fillStyle = '#ffffff';
    ctx.fillText(name, left + width / 2, mid + 0.5);
  }

  function drawMinimap(cells, ownId, pinnedId) {
    const size = clamp(Math.min(w, h) * 0.24, 110, 190);
    const aspect = world.width / world.height;
    const mw = aspect >= 1 ? size : size * aspect;
    const mh = aspect >= 1 ? size / aspect : size;
    const mx = w - mw - 12;
    const my = h - mh - 12;
    minimap = { x: mx, y: my, w: mw, h: mh };
    const sx = mw / world.width;
    const sy = mh / world.height;

    ctx.save();
    ctx.fillStyle = 'rgba(8,11,17,0.96)';
    ctx.fillRect(mx, my, mw, mh);
    ctx.beginPath();
    ctx.rect(mx, my, mw, mh);
    ctx.clip();

    for (const c of cells) {
      if (c.pid === ownId || c.pid === pinnedId) continue;
      ctx.globalAlpha = 0.9 * c.a;
      ctx.fillStyle = playerStyle(c.pid).fill;
      ctx.beginPath();
      ctx.arc(mx + c.x * sx, my + c.y * sy, 1.2 + Math.min(2.5, Math.sqrt(c.mass) * 0.05), 0, TAU);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
    for (const c of cells) {
      if (c.pid !== ownId && c.pid !== pinnedId) continue;
      ctx.beginPath();
      ctx.arc(mx + c.x * sx, my + c.y * sy, 3.4, 0, TAU);
      ctx.fillStyle = c.pid === ownId ? '#ffffff' : PIN_COLOR;
      ctx.fill();
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = playerStyle(c.pid).fill;
      ctx.stroke();
    }

    const vw = w / cam.zoom;
    const vh = h / cam.zoom;
    ctx.lineWidth = 1;
    ctx.strokeStyle = 'rgba(255,255,255,0.9)';
    ctx.strokeRect(mx + (cam.x - vw / 2) * sx, my + (cam.y - vh / 2) * sy, vw * sx, vh * sy);
    ctx.restore();

    ctx.lineWidth = 1;
    ctx.strokeStyle = 'rgba(255,255,255,0.3)';
    ctx.strokeRect(mx + 0.5, my + 0.5, mw - 1, mh - 1);
  }

  function frame() {
    raf = requestAnimationFrame(frame);
    const now = performance.now();
    const dt = Math.min(0.1, (now - lastTime) / 1000);
    lastTime = now;
    if (!resize()) return;

    const ui = arena.getUi();
    world = ui.hello ? ui.hello.world : DEFAULT_WORLD;
    const radiusFactor = ui.hello ? ui.hello.radiusFactor : 2;
    const sample = arena.sample(now);
    const cells = sample ? sample.cells : [];
    const moving = sample ? sample.moving : [];
    const state = ui.playerState;
    const ownId = state && state.status === 'alive' && state.playerId != null ? state.playerId : null;
    const pinnedId = ui.pinnedId;
    const focusId = pinnedId !== null ? pinnedId : ownId;
    const focus = focusId === null ? [] : cells.filter((c) => c.pid === focusId && c.a === 1);
    cellsNow = cells;
    radiusNow = radiusFactor;

    updateCamera(dt, focus, focusId, radiusFactor);

    const zoom = cam.zoom;
    const vx0 = cam.x - w / 2 / zoom;
    const vx1 = cam.x + w / 2 / zoom;
    const vy0 = cam.y - h / 2 / zoom;
    const vy1 = cam.y + h / 2 / zoom;

    ctx.fillStyle = '#05070b';
    ctx.fillRect(0, 0, w, h);
    ctx.save();
    ctx.translate(w / 2, h / 2);
    ctx.scale(zoom, zoom);
    ctx.translate(-cam.x, -cam.y);
    drawArena(vx0, vy0, vx1, vy1);
    drawPellets(vx0, vy0, vx1, vy1);
    drawMoving(moving, vx0, vy0, vx1, vy1);
    drawVision(focus, radiusFactor);
    drawCells(cells, ownId, pinnedId, radiusFactor, vx0, vy0, vx1, vy1);
    ctx.restore();
    drawPinLabel(cells, pinnedId, radiusFactor);
    drawMinimap(cells, ownId, pinnedId);
  }

  // ---- input --------------------------------------------------------------------------------

  function localPoint(event) {
    const rect = canvas.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  }

  function inMinimap(p) {
    return p.x >= minimap.x && p.x <= minimap.x + minimap.w && p.y >= minimap.y && p.y <= minimap.y + minimap.h;
  }

  function centreOnMinimap(p) {
    cam.x = clamp(((p.x - minimap.x) / minimap.w) * world.width, 0, world.width);
    cam.y = clamp(((p.y - minimap.y) / minimap.h) * world.height, 0, world.height);
  }

  function onPointerDown(event) {
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    const p = localPoint(event);
    drag = { id: event.pointerId, x: p.x, y: p.y, moved: false, minimap: inMinimap(p) };
    try {
      canvas.setPointerCapture(event.pointerId);
    } catch {
      // the pointer is already gone; dragging still works while it stays over the canvas
    }
    canvas.style.cursor = 'grabbing';
    if (drag.minimap) {
      setMode('free');
      centreOnMinimap(p);
    }
  }

  // The cell under a point on the canvas: the one drawn on top if the point is inside a cell,
  // otherwise the nearest one within a fingertip of it, so that a dot at the full-arena zoom can be hit.
  function cellAt(p) {
    const wx = cam.x + (p.x - w / 2) / cam.zoom;
    const wy = cam.y + (p.y - h / 2) / cam.zoom;
    const slack = 10 / cam.zoom;
    let inside = null;
    let near = null;
    let nearGap = Infinity;
    for (const c of cellsNow) {
      if (c.a !== 1) continue;
      const d = Math.hypot(c.x - wx, c.y - wy);
      const r = radiusNow * Math.sqrt(c.mass);
      if (d <= r) {
        if (!inside || c.mass > inside.mass) inside = c; // bigger cells are drawn later, so they are on top
      } else if (d - r <= slack && d - r < nearGap) {
        near = c;
        nearGap = d - r;
      }
    }
    return inside || near;
  }

  function onPointerMove(event) {
    if (!drag) {
      canvas.style.cursor = cellAt(localPoint(event)) ? 'pointer' : 'grab';
      return;
    }
    if (event.pointerId !== drag.id) return;
    const p = localPoint(event);
    if (drag.minimap) {
      centreOnMinimap(p);
      return;
    }
    const dx = p.x - drag.x;
    const dy = p.y - drag.y;
    if (!drag.moved && Math.hypot(dx, dy) < 3) return;
    drag.moved = true;
    setMode('free');
    cam.x -= dx / cam.zoom;
    cam.y -= dy / cam.zoom;
    clampCamera();
    drag.x = p.x;
    drag.y = p.y;
  }

  function onPointerEnd(event) {
    if (!drag || event.pointerId !== drag.id) return;
    drag = null;
    canvas.style.cursor = 'grab';
  }

  // A click that was not a drag, on a blob: follow it.
  function onPointerUp(event) {
    if (drag && event.pointerId === drag.id && !drag.moved && !drag.minimap) {
      const hit = cellAt(localPoint(event));
      if (hit) arena.pin(hit.pid);
    }
    onPointerEnd(event);
  }

  function onWheel(event) {
    event.preventDefault();
    let delta = event.deltaY;
    if (event.deltaMode === 1) delta *= 33;
    else if (event.deltaMode === 2) delta *= 400;
    const zoom = clamp(cam.zoom * Math.exp(-delta * 0.0015), fitZoom * 0.8, MAX_ZOOM);
    if (mode === 'follow') {
      cam.zoom = zoom;
      userZoom = zoom;
      return;
    }
    if (mode === 'fit') setMode('free');
    // zoom about the cursor: the world point under it stays put
    const p = localPoint(event);
    const wx = cam.x + (p.x - w / 2) / cam.zoom;
    const wy = cam.y + (p.y - h / 2) / cam.zoom;
    cam.zoom = zoom;
    cam.x = wx - (p.x - w / 2) / zoom;
    cam.y = wy - (p.y - h / 2) / zoom;
    clampCamera();
  }

  canvas.style.cursor = 'grab';
  canvas.addEventListener('pointerdown', onPointerDown);
  canvas.addEventListener('pointermove', onPointerMove);
  canvas.addEventListener('pointerup', onPointerUp);
  canvas.addEventListener('pointercancel', onPointerEnd);
  canvas.addEventListener('wheel', onWheel, { passive: false });
  raf = requestAnimationFrame(frame);

  return {
    getMode: () => mode,
    follow() {
      userZoom = null;
      setMode('follow');
    },
    fit() {
      setMode('fit');
    },
    setVision(next) {
      if (next && Number.isFinite(next.base) && Number.isFinite(next.perRadius)) {
        vision = { base: next.base, perRadius: next.perRadius };
      }
    },
    setShowVision(on) {
      showVision = Boolean(on);
    },
    destroy() {
      cancelAnimationFrame(raf);
      canvas.removeEventListener('pointerdown', onPointerDown);
      canvas.removeEventListener('pointermove', onPointerMove);
      canvas.removeEventListener('pointerup', onPointerUp);
      canvas.removeEventListener('pointercancel', onPointerEnd);
      canvas.removeEventListener('wheel', onWheel);
    },
  };
}
