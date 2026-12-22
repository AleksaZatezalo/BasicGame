import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { CONCLUSION_WORDS } from "./xml.js";

// The page shows numbers and says what they are; it never says what they mean. The scenes' texts are checked where they are made
// (with the data they are made from); this reads the words the components and the logic have written in their source.

const src = path.join(path.dirname(fileURLToPath(import.meta.url)), "../src");
const files = [
  ...fs.readdirSync(path.join(src, "lab")).filter((f) => f.endsWith(".js")).map((f) => `lab/${f}`),
  ...fs.readdirSync(path.join(src, "components/lab")).filter((f) => /\.(js|jsx)$/.test(f)).map((f) => `components/lab/${f}`),
  "pages/LabPage.jsx",
];

// What a reader of the page can see is in strings and in the text between tags; comments are for the people who read the code.
const withoutComments = (text) => text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:'"`\\])\/\/.*$/gm, "$1");

test("the lab page's own words state no conclusion", () => {
  assert.ok(files.length >= 14, `found ${files.length} files`);
  for (const file of files) {
    const text = withoutComments(fs.readFileSync(path.join(src, file), "utf8"));
    text.split("\n").forEach((line, i) => assert.ok(!CONCLUSION_WORDS.test(line), `${file}:${i + 1}: ${line.trim()}`));
  }
});

test("the check finds a conclusion where there is one", () => {
  for (const line of ["<p>Reciprocity wins here.</p>", "const t = 'This proves it';", "<p>Therefore, cooperation survives.</p>", "label: 'the better strategy'"]) assert.ok(CONCLUSION_WORDS.test(line), line);
  for (const line of ["<p>Reciprocity survival is the mean TFT share.</p>", "predicted boundary", "the headline number is their mean"]) assert.ok(!CONCLUSION_WORDS.test(line), line);
  assert.equal(withoutComments("a // better\nb /* wins */ c"), "a \nb  c");
});
