// The k items with the smallest (key, id), in that order. A strategy's view is the nearest few of
// everything in sight; sorting all of it with a comparator to throw most away is what made building
// views the most expensive thing in the engine. (key, id) is a strict total order because ids are
// unique, so the result is exactly the first k of a full sort by key, then id.
//
// Usage: reset(), add() every candidate, finish(), then read the first `count` entries of `order`:
// items[order[0]] is the nearest. Keys must be finite and not negative (squared distances are).
//
// finish() is a counting sort on the key: the keys are spread over buckets in proportion to their
// size, which is monotone, so items in a lower bucket never have a larger key than items in a higher
// one, and each bucket (a couple of items each, as squared distances of uniformly placed points are
// uniform) is put in order with an insertion sort. Buckets beyond the first k items are never sorted.

const SMALL = 16; // this few candidates are just insertion-sorted
const MIN_KEY = 1e-6; // below this the largest key is too small to spread over buckets

export class Nearest {
  constructor(k, capacity = 256) {
    this.k = k;
    this.n = 0; // candidates added
    this.count = 0; // after finish(): how many of them are the result
    this._resize(capacity);
  }

  _resize(capacity) {
    const grow = (Old, old) => {
      const a = new Old(capacity);
      if (old) a.set(old.subarray(0, this.n));
      return a;
    };
    this.keys = grow(Float64Array, this.keys);
    this.ids = grow(Float64Array, this.ids);
    this.order = grow(Int32Array, this.order);
    this.bucketOf = grow(Int32Array, this.bucketOf);
    this.items ??= [];
    this.capacity = capacity;
  }

  reset() {
    this.n = 0;
    this.count = 0;
  }

  add(key, id, item) {
    const n = this.n;
    if (n === this.capacity) this._resize(n * 2);
    this.keys[n] = key;
    this.ids[n] = id;
    this.items[n] = item;
    this.n = n + 1;
  }

  finish() {
    const { n, k, keys, ids, order } = this;
    const m = n < k ? n : k;
    this.count = m;
    if (m === 0) return;

    let hi = 0;
    for (let i = 0; i < n; i++) if (keys[i] > hi) hi = keys[i];
    if (n <= SMALL || !(hi > MIN_KEY)) {
      for (let i = 0; i < n; i++) order[i] = i;
      this._sortRun(0, n);
      return;
    }

    const buckets = Math.max(8, n >> 1);
    if (this.starts === undefined || this.starts.length < buckets + 2) {
      this.starts = new Int32Array(buckets + 2);
      this.cursor = new Int32Array(buckets + 2);
    }
    const { starts, cursor, bucketOf } = this;
    const scale = (buckets - 1) / hi;
    starts.fill(0, 0, buckets + 1);
    for (let i = 0; i < n; i++) {
      let b = (keys[i] * scale) | 0;
      if (b >= buckets) b = buckets - 1;
      bucketOf[i] = b;
      starts[b + 1]++;
    }
    for (let b = 0; b < buckets; b++) starts[b + 1] += starts[b];
    for (let b = 0; b < buckets; b++) cursor[b] = starts[b];
    for (let i = 0; i < n; i++) order[cursor[bucketOf[i]]++] = i;

    for (let b = 0; b < buckets && starts[b] < m; b++) this._sortRun(starts[b], starts[b + 1]);
  }

  // Insertion sort of order[from, to) by (key, id).
  _sortRun(from, to) {
    const { keys, ids, order } = this;
    for (let i = from + 1; i < to; i++) {
      const cur = order[i];
      const ck = keys[cur];
      const cid = ids[cur];
      let j = i - 1;
      while (j >= from) {
        const o = order[j];
        const ok = keys[o];
        if (ok < ck || (ok === ck && ids[o] < cid)) break;
        order[j + 1] = o;
        j--;
      }
      order[j + 1] = cur;
    }
  }
}
