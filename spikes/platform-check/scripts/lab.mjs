#!/usr/bin/env node
// Calls a spike app's lab web trigger and optionally saves the answer as evidence.
//
//   node scripts/lab.mjs <target> <op> [name=value ...] [--save <evidence name>] [--wait <seconds>]
//
// <target> picks the web trigger URL from .env: LAB_URL_<TARGET>, upper-cased,
// with dashes turned into underscores (for example `combined-jira` reads
// LAB_URL_COMBINED_JIRA). LAB_KEY is sent as the lab key header.
//
// With --wait, a `run` or `chain` call is followed by polling `op=get` on the
// returned key until the evidence is complete or the time runs out.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

function loadEnv() {
  const file = join(root, '.env');
  const env = {};
  if (!existsSync(file)) return env;
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    const match = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim());
    if (match) env[match[1]] = match[2];
  }
  return env;
}

function parseArgs(argv) {
  const [target, op, ...rest] = argv;
  if (!target || !op) {
    console.error('usage: lab.mjs <target> <op> [name=value ...] [--save <name>] [--wait <seconds>]');
    process.exit(2);
  }
  const params = {};
  let save = null;
  let wait = 0;
  for (let i = 0; i < rest.length; i += 1) {
    if (rest[i] === '--save') save = rest[(i += 1)];
    else if (rest[i] === '--wait') wait = Number(rest[(i += 1)]);
    else {
      const eq = rest[i].indexOf('=');
      if (eq > 0) params[rest[i].slice(0, eq)] = rest[i].slice(eq + 1);
    }
  }
  return { target, op, params, save, wait };
}

async function call(url, key, op, params) {
  const target = new URL(url);
  target.searchParams.set('op', op);
  for (const [name, value] of Object.entries(params)) target.searchParams.set(name, value);
  const started = performance.now();
  const response = await fetch(target, { method: 'POST', headers: { 'x-origin-lab-key': key } });
  const text = await response.text();
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    body = { raw: text.slice(0, 2000) };
  }
  return { status: response.status, ms: Math.round(performance.now() - started), body };
}

/** Evidence written by a queued job is complete once it says so, or has no such flag. */
function complete(value) {
  if (value === null || value === undefined) return false;
  if (typeof value === 'object' && 'finished' in value) return value.finished === true;
  return true;
}

const args = parseArgs(process.argv.slice(2));
const env = loadEnv();
const urlName = `LAB_URL_${args.target.toUpperCase().replace(/-/g, '_')}`;
const url = env[urlName];
const key = env.LAB_KEY;
if (!url || !key) {
  console.error(`missing ${!url ? urlName : 'LAB_KEY'} in ${join(root, '.env')}`);
  process.exit(2);
}

let result = await call(url, key, args.op, args.params);
let waitedMs = 0;
const resultKey = result.body?.key;
if (args.wait > 0 && result.status === 202 && typeof resultKey === 'string') {
  const deadline = Date.now() + args.wait * 1000;
  const submitted = result;
  for (;;) {
    await new Promise((resolve) => setTimeout(resolve, 3000));
    const poll = await call(url, key, 'get', { key: resultKey });
    waitedMs = args.wait * 1000 - (deadline - Date.now());
    const fresh = poll.status === 200 && complete(poll.body?.value);
    // A stored result from an earlier run must not be mistaken for this one.
    const ranAt = poll.body?.value?.ranAt ?? poll.body?.value?.startedAt;
    const stale = typeof ranAt === 'string' && Date.parse(ranAt) < Date.now() - waitedMs - 5000;
    if (fresh && !stale) {
      result = { ...poll, submitted: submitted.body };
      break;
    }
    if (Date.now() > deadline) {
      result = { ...poll, submitted: submitted.body, timedOut: true };
      break;
    }
  }
}

const record = {
  capturedAt: new Date().toISOString(),
  target: args.target,
  op: args.op,
  params: args.params,
  httpStatus: result.status,
  roundTripMs: result.ms,
  ...(waitedMs ? { waitedMs: Math.round(waitedMs) } : {}),
  ...(result.timedOut ? { timedOut: true } : {}),
  response: result.body,
};

if (args.save) {
  const out = join(root, 'evidence', `${args.save}.json`);
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, `${JSON.stringify(record, null, 2)}\n`);
  console.log(`saved evidence/${args.save}.json (HTTP ${result.status}${result.timedOut ? ', timed out' : ''})`);
} else {
  console.log(JSON.stringify(record, null, 2));
}
process.exit(result.status >= 200 && result.status < 300 && !result.timedOut ? 0 : 1);
