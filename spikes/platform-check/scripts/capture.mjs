#!/usr/bin/env node
// Runs a command and keeps what it printed as evidence, so a deploy that is
// refused is recorded exactly as the platform refused it.
//
//   node scripts/capture.mjs <evidence name> <working dir> -- <command> [args...]
//
// Writes evidence/cli/<name>.json with the exit code, duration and output.
// Colour codes are stripped; e-mail addresses, site and workspace names and
// web trigger URLs are replaced with placeholders before anything is written.
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const separator = process.argv.indexOf('--');
const [name, cwdArg] = process.argv.slice(2, separator === -1 ? undefined : separator);
const command = separator === -1 ? [] : process.argv.slice(separator + 1);
if (!name || !cwdArg || command.length === 0) {
  console.error('usage: capture.mjs <evidence name> <working dir> -- <command> [args...]');
  process.exit(2);
}

export function scrub(text) {
  return text
    .replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, '')
    .replace(/\r/g, '')
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '<email>')
    .replace(/https:\/\/[a-z0-9-]+\.(?:hello\.atlassian-dev\.net|webtrigger\.atlassian\.app)\/\S*/gi, '<web-trigger-url>')
    .replace(/\b[a-z0-9-]+\.atlassian\.net\b/gi, '<site>.atlassian.net')
    .replace(/bitbucket\.org\/[A-Za-z0-9_.-]+/g, 'bitbucket.org/<workspace>');
}

const cwd = resolve(root, cwdArg);
const started = Date.now();
const child = spawn(command[0], command.slice(1), { cwd, env: process.env, stdio: ['ignore', 'pipe', 'pipe'] });
let output = '';
for (const stream of [child.stdout, child.stderr]) {
  stream.on('data', (chunk) => {
    output += chunk;
    process.stdout.write(chunk);
  });
}
child.on('error', (error) => {
  output += `\n${error.message}\n`;
});
child.on('close', (exitCode) => {
  const record = {
    capturedAt: new Date(started).toISOString(),
    command: scrub(command.join(' ')),
    cwd: relative(root, cwd) || '.',
    exitCode,
    ok: exitCode === 0,
    durationMs: Date.now() - started,
    output: scrub(output)
      .split('\n')
      .map((line) => line.trimEnd())
      .filter((line, index, lines) => line !== '' || (index > 0 && lines[index - 1] !== '')),
  };
  const out = join(root, 'evidence', 'cli', `${name}.json`);
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, `${JSON.stringify(record, null, 2)}\n`);
  console.log(`\nsaved evidence/cli/${name}.json (exit ${exitCode}, ${record.durationMs} ms)`);
  process.exit(exitCode ?? 1);
});
