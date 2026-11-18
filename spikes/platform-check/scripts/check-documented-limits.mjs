#!/usr/bin/env node
// Guards evidence/documented-limits.json against typing mistakes.
//
// 1. Every numeric `value` must literally appear in its own `quote`
//    (so a number can never drift away from the sentence it came from).
// 2. If the local research notes are present, every `quote` must appear in
//    them word for word. The notes hold bulk copies of documentation pages and
//    are deliberately not committed; without them this half is skipped.
//
//   node scripts/check-documented-limits.mjs
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const file = JSON.parse(readFileSync(join(root, 'evidence', 'documented-limits.json'), 'utf8'));
const notesPath = join(root, 'research', 'forge-docs-notes.md');
const squash = (text) => text.replace(/\s+/g, ' ').trim();
const notes = existsSync(notesPath) ? squash(readFileSync(notesPath, 'utf8')) : null;

const WORDS = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };

/** All numbers a sentence states, with thousands separators removed and small number words included. */
function numbersIn(quote) {
  const found = new Set();
  for (const match of quote.replace(/(\d),(?=\d{3})/g, '$1').matchAll(/\d+(?:\.\d+)?/g)) found.add(Number(match[0]));
  for (const word of quote.toLowerCase().match(/[a-z]+/g) ?? []) if (word in WORDS) found.add(WORDS[word]);
  return found;
}

const problems = [];
const entries = Object.entries(file.limits);
for (const [id, limit] of entries) {
  if (typeof limit.quote !== 'string' || limit.quote.length < 8) problems.push(`${id}: missing quote`);
  if (!/^https:\/\//.test(limit.url ?? '')) problems.push(`${id}: missing source url`);
  if (!('value' in limit) && !('text' in limit)) problems.push(`${id}: needs a value or a text`);
  if ('value' in limit && !numbersIn(limit.quote).has(limit.value)) {
    problems.push(`${id}: value ${limit.value} does not appear in its quote`);
  }
  if (notes !== null && !notes.includes(squash(limit.quote))) problems.push(`${id}: quote not found in research notes`);
}

if (problems.length > 0) {
  console.error(`documented-limits.json has ${problems.length} problem(s):\n  ${problems.join('\n  ')}`);
  process.exit(1);
}
console.log(
  `${entries.length} documented limits checked: values match their quotes` +
    (notes === null ? '; research notes not present, quote check skipped' : '; every quote found in the research notes'),
);
