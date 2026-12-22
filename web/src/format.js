const massFormat = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });

export function formatMass(mass) {
  return Number.isFinite(mass) ? massFormat.format(Math.round(mass)) : '–';
}

export function formatInt(n) {
  return Number.isFinite(n) ? massFormat.format(n) : '–';
}

// Ages and durations are shown as m:ss (minutes keep counting past 59).
export function formatAge(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return '–';
  const total = Math.floor(seconds);
  const minutes = Math.floor(total / 60);
  return `${minutes}:${String(total % 60).padStart(2, '0')}`;
}

// Timestamps are epoch milliseconds; a value this small can only be epoch seconds.
export function toMs(time) {
  return Number.isFinite(time) && Math.abs(time) < 1e11 ? time * 1000 : time;
}

export function formatDateTime(time) {
  if (!Number.isFinite(time)) return '–';
  return new Date(toMs(time)).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

export function formatSeconds(ms) {
  return `${Math.max(0, Math.ceil(ms / 1000))} s`;
}

export function formatMs(ms) {
  if (!Number.isFinite(ms)) return '–';
  return ms < 10 ? `${ms.toFixed(2)} ms` : `${ms.toFixed(1)} ms`;
}

const CAUSES = {
  eaten: 'Eaten',
  fault: 'Strategy removed after repeated faults',
  terminated: 'Terminated by you',
  restart: 'Server restart',
};

export function causeLabel(life) {
  if (life.cause) return CAUSES[life.cause] || life.cause;
  return life.diedAt == null ? 'Still alive' : '–';
}

export function ownerLabel(owner) {
  return owner ? `@${owner}` : '–';
}

export function slugify(text) {
  return String(text)
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

export function byteLength(text) {
  return new TextEncoder().encode(text).length;
}

export async function copyText(text) {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // fall through to the textarea fallback
  }
  const area = document.createElement('textarea');
  area.value = text;
  area.setAttribute('readonly', '');
  area.style.position = 'fixed';
  area.style.opacity = '0';
  document.body.appendChild(area);
  area.select();
  let ok = false;
  try {
    ok = document.execCommand('copy');
  } catch {
    ok = false;
  }
  document.body.removeChild(area);
  return ok;
}
