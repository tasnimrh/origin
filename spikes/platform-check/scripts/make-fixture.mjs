#!/usr/bin/env node
// Generates a deterministic, synthetic git-history snapshot as JSON.
// Same seed and byte target always produce the same file, so the fixture can be
// regenerated instead of trusted.
//
//   node scripts/make-fixture.mjs --bytes 5242880 --out combined/fixtures/history-5mb.json
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

function parseArgs(argv) {
  const args = { bytes: 5 * 1024 * 1024, seed: 20261117, out: null };
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    const value = argv[i + 1];
    if (flag === '--bytes') args.bytes = Number(value);
    else if (flag === '--seed') args.seed = Number(value);
    else if (flag === '--out') args.out = value;
    else continue;
    i += 1;
  }
  if (!args.out) throw new Error('--out <path> is required');
  if (!Number.isInteger(args.bytes) || args.bytes <= 0) throw new Error('--bytes must be a positive integer');
  return args;
}

// mulberry32: small, fast, and good enough for shaping test data.
function prng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const WORDS = [
  'parse', 'token', 'buffer', 'index', 'offset', 'cache', 'retry', 'limit', 'cursor', 'batch',
  'queue', 'merge', 'branch', 'commit', 'window', 'filter', 'score', 'rank', 'trace', 'origin',
  'value', 'result', 'error', 'state', 'config', 'handler', 'request', 'response', 'total', 'count',
];

function build({ bytes, seed }) {
  const rand = prng(seed);
  const int = (n) => Math.floor(rand() * n);
  const pick = (list) => list[int(list.length)];
  const sha = (text) => createHash('sha1').update(text).digest('hex');
  const codeLine = () => {
    const a = pick(WORDS);
    const b = pick(WORDS);
    const forms = [
      `const ${a}${int(90)} = ${b}(${pick(WORDS)}, ${int(500)});`,
      `if (${a} > ${int(64)}) { return ${b}.${pick(WORDS)}; }`,
      `// ${a} ${b} ${pick(WORDS)} ${pick(WORDS)}`,
      `${a}.${b} = ${pick(WORDS)}[${int(32)}] ?? ${int(9)};`,
      `for (const ${a} of ${b}) ${pick(WORDS)}.push(${a});`,
    ];
    return `${' '.repeat(2 * int(4))}${pick(forms)}`;
  };

  const paths = [];
  for (let m = 0; m < 12; m += 1) for (let f = 0; f < 10; f += 1) paths.push(`src/mod${m}/file${f}.ts`);
  const fileLength = new Map(paths.map((p) => [p, 40 + int(400)]));

  const commits = [];
  const tags = [];
  const branches = [{ name: 'main', head: '' }];
  const startMs = Date.UTC(2023, 0, 2, 9, 0, 0);
  let size = 0;
  let mainHead = null;
  let releaseHead = null;

  while (size < bytes) {
    const n = commits.length;
    const onRelease = releaseHead !== null && n % 17 === 0;
    const parent = onRelease ? releaseHead : mainHead;
    const fileCount = 1 + int(4);
    const files = [];
    for (let f = 0; f < fileCount; f += 1) {
      const path = pick(paths);
      const length = fileLength.get(path);
      const hunks = [];
      for (let h = 0; h < 1 + int(3); h += 1) {
        const oldStart = 1 + int(Math.max(1, length - 12));
        const removed = int(6);
        const added = int(8);
        const lines = [' ' + codeLine()];
        for (let k = 0; k < removed; k += 1) lines.push('-' + codeLine());
        for (let k = 0; k < added; k += 1) lines.push('+' + codeLine());
        lines.push(' ' + codeLine());
        hunks.push({ oldStart, oldLines: removed + 2, newStart: oldStart, newLines: added + 2, lines });
        fileLength.set(path, Math.max(20, length + added - removed));
      }
      files.push({ path, status: 'modified', hunks });
    }
    const message = `${pick(['Fix', 'Add', 'Refactor', 'Tidy', 'Guard'])} ${pick(WORDS)} ${pick(WORDS)} (#${1000 + n})`;
    const date = new Date(startMs + n * 5_400_000).toISOString();
    const parents = parent ? [parent] : [];
    const hash = sha(`${n}|${parents.join(',')}|${date}|${message}`);
    const commit = { hash, parents, author: `dev${int(14)}`, date, message, pullRequest: 1000 + n, files };
    commits.push(commit);
    size += JSON.stringify(commit).length + 1;

    if (onRelease) releaseHead = hash;
    else mainHead = hash;

    if (!onRelease && n > 0 && n % 250 === 0) {
      const version = `v1.${tags.length}.0`;
      tags.push({ name: version, target: hash });
      if (releaseHead === null) {
        releaseHead = hash;
        branches.push({ name: 'release/1.x', head: hash });
      }
    }
  }

  branches[0].head = mainHead;
  const release = branches.find((b) => b.name === 'release/1.x');
  if (release && releaseHead) release.head = releaseHead;

  return {
    schema: 'origin.spike.history-snapshot/1',
    generator: { script: 'scripts/make-fixture.mjs', seed, targetBytes: bytes, synthetic: true },
    repo: { name: 'synthetic/widgets', defaultBranch: 'main' },
    branches,
    tags,
    commits,
  };
}

const args = parseArgs(process.argv.slice(2));
const snapshot = build(args);
const json = JSON.stringify(snapshot);
const out = resolve(process.cwd(), args.out);
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, json);
console.log(
  JSON.stringify({
    out: args.out,
    bytes: Buffer.byteLength(json),
    commits: snapshot.commits.length,
    tags: snapshot.tags.length,
    branches: snapshot.branches.length,
    sha256: createHash('sha256').update(json).digest('hex'),
  }),
);
