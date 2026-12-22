// Stable per-player colour: the hue comes from an integer hash of the playerId.

const cache = new Map();

function hashHue(id) {
  let x = (Number(id) | 0) >>> 0;
  x = Math.imul(x ^ (x >>> 16), 0x45d9f3b);
  x = Math.imul(x ^ (x >>> 16), 0x45d9f3b);
  x ^= x >>> 16;
  return (x >>> 0) % 360;
}

export function playerStyle(id) {
  let style = cache.get(id);
  if (!style) {
    if (cache.size > 5000) cache.clear();
    const hue = hashHue(id);
    style = {
      hue,
      fill: `hsl(${hue} 68% 56%)`,
      stroke: `hsl(${hue} 70% 36%)`,
    };
    cache.set(id, style);
  }
  return style;
}
