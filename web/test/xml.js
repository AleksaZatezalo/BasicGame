import assert from "node:assert/strict";

// A small well-formedness check for the SVG the exports make: every tag closes, attributes are quoted, nothing stray is left.
export function wellFormed(xml) {
  const stack = [];
  const re = /<(\/?)([a-zA-Z][\w:-]*)((?:\s+[\w:-]+="[^"<]*")*)\s*(\/?)>|([^<]+)/g;
  let m;
  let consumed = 0;
  while ((m = re.exec(xml))) {
    consumed += m[0].length;
    if (m[5] !== undefined) {
      assert.ok(!/[<>]/.test(m[5]) && !/&(?!amp;|lt;|gt;|quot;|apos;)/.test(m[5]), `bad text: ${m[5]}`);
      continue;
    }
    const [, closing, name, , selfClosing] = m;
    if (closing) assert.equal(stack.pop(), name, `closed ${name} out of order`);
    else if (!selfClosing) stack.push(name);
  }
  assert.equal(consumed, xml.length, "something in the file is not a tag or text");
  assert.deepEqual(stack, [], "tags left open");
}

/** The points of a path made of M and L commands. */
export function pathPoints(d) {
  return [...d.matchAll(/[ML]\s*(-?[\d.]+)\s+(-?[\d.]+)/g)].map((m) => [Number(m[1]), Number(m[2])]);
}

// Words that would state a finding. The page shows numbers and says what they are; it never says what they mean.
export const CONCLUSION_WORDS = /\b(wins?|won|winner|survives?|survived|dominates?|dominant|proves?|proved|therefore|conclusion|conclude[sd]?|better|worse|best|worst|evidence|confirms?|refutes?|supports?)\b/i;
