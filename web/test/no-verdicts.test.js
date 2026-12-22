import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

// The /lab page draws numbers and says what they are. It never says what they mean: that is for whoever reads them.
// This reads the page's code (comments removed) for words that state a result, so that a sentence like that cannot be
// added without a test failing and somebody deciding that it should be.
const src = fileURLToPath(new URL('../src/', import.meta.url));
const lab = join(src, 'lab');
const files = [...readdirSync(lab).map((f) => join(lab, f)), join(src, 'pages', 'LabPage.jsx')].filter((f) => /\.jsx?$/.test(f));

const withoutComments = (code) => code.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:"'`])\/\/.*$/gm, '$1');

const VERDICT = new RegExp(
  `\\b(${[
    'survives?',
    'survived',
    'surviving',
    'wins?',
    'won',
    'winner',
    'loses',
    'proves?',
    'proved',
    'proven',
    'confirms?',
    'confirmed',
    'demonstrates?',
    'demonstrated',
    'shows? that',
    'therefore',
    'thus',
    'hence',
    'dominates?',
    'dominated',
    'collaps\\w+',
    'emerges?',
    'emerged',
    'takes? over',
    'outcompetes?',
    'betraying pays',
    'cooperation (is|will|wins)',
    'reciprocity (is|will|wins|fails|survives|collapses)',
  ].join('|')})\\b`,
  'i',
);

test('the guard does catch a sentence that states a result', () => {
  for (const sentence of ['TFT wins in this corner', 'Reciprocity survives here', 'Betraying pays when the gain is high', 'This proves that giving is stable', 'ALLD takes over', 'cooperation will collapse']) {
    assert.match(sentence, VERDICT, sentence);
  }
  for (const sentence of ['TFT share 0.103', 'Hatched squares have seeds that are not finished.', 'Dashed line: w − threshold = 0.', 'connection lost, retrying']) {
    assert.doesNotMatch(sentence, VERDICT, sentence);
  }
});

test('and it reads the whole of the page', () => {
  assert.ok(files.length >= 12, `only ${files.length} files`);
  assert.ok(files.some((f) => f.endsWith('LabPage.jsx')));
  assert.ok(files.some((f) => f.endsWith('Heatmap.jsx')));
});

test('nothing the /lab page can say states a result', () => {
  const found = [];
  for (const file of files) {
    withoutComments(readFileSync(file, 'utf8'))
      .split('\n')
      .forEach((line, i) => {
        const hit = line.match(VERDICT);
        if (hit) found.push(`${file.slice(src.length)}:${i + 1} [${hit[0]}] ${line.trim().slice(0, 120)}`);
      });
  }
  assert.deepEqual(found, []);
});
