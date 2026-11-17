import { createHash } from 'crypto';
import { existsSync, readdirSync, readFileSync, statSync } from 'fs';
import { join } from 'path';
import { describeError, round } from './measure';

export interface FixtureSources {
  /** Lazily requires the JSON so webpack bundles it but load time is measurable. */
  bundled?: () => unknown;
  /** Path of a file shipped through `app.package.extraFiles`, relative to the app root. */
  extraFile?: string;
}

interface Shape {
  commits: number | null;
  tags: number | null;
  branches: number | null;
}

export interface FixtureEvidence {
  schema: 'origin.spike.fixture/1';
  ranAt: string;
  runtime: { cwd: string; dirname: string; cwdEntries: string[] };
  bundled: (Shape & { loadMs: number; reloadMs: number; heapDeltaMb: number }) | null;
  bundledError?: ReturnType<typeof describeError>;
  extraFile:
    | (Shape & {
        resolvedPath: string;
        bytes: number;
        sha256: string;
        readMs: number;
        parseMs: number;
        heapDeltaMb: number;
      })
    | null;
  extraFileTried: string[];
  extraFileError?: ReturnType<typeof describeError>;
}

const heapMb = (): number => process.memoryUsage().heapUsed / 1024 / 1024;

function shape(value: unknown): Shape {
  const snapshot = value as { commits?: unknown[]; tags?: unknown[]; branches?: unknown[] } | null;
  return {
    commits: Array.isArray(snapshot?.commits) ? snapshot.commits.length : null,
    tags: Array.isArray(snapshot?.tags) ? snapshot.tags.length : null,
    branches: Array.isArray(snapshot?.branches) ? snapshot.branches.length : null,
  };
}

export function runFixtureExperiment(sources: FixtureSources): FixtureEvidence {
  let cwdEntries: string[] = [];
  try {
    cwdEntries = readdirSync(process.cwd()).sort().slice(0, 40);
  } catch {
    cwdEntries = [];
  }
  const evidence: FixtureEvidence = {
    schema: 'origin.spike.fixture/1',
    ranAt: new Date().toISOString(),
    runtime: { cwd: process.cwd(), dirname: __dirname, cwdEntries },
    bundled: null,
    extraFile: null,
    extraFileTried: [],
  };

  if (sources.bundled) {
    try {
      const before = heapMb();
      const start = performance.now();
      const value = sources.bundled();
      const loadMs = round(performance.now() - start);
      const again = performance.now();
      sources.bundled();
      evidence.bundled = {
        ...shape(value),
        loadMs,
        reloadMs: round(performance.now() - again, 3),
        heapDeltaMb: round(heapMb() - before),
      };
    } catch (error) {
      evidence.bundledError = describeError(error);
    }
  }

  if (sources.extraFile) {
    const candidates = [
      join(process.cwd(), sources.extraFile),
      join(__dirname, sources.extraFile),
      join(__dirname, '..', sources.extraFile),
      join('/var/task', sources.extraFile),
    ];
    evidence.extraFileTried = candidates;
    try {
      const resolvedPath = candidates.find((candidate) => existsSync(candidate));
      if (!resolvedPath) throw new Error('fixture file not found at any candidate path');
      const before = heapMb();
      const readStart = performance.now();
      const text = readFileSync(resolvedPath, 'utf8');
      const readMs = round(performance.now() - readStart);
      const parseStart = performance.now();
      const value: unknown = JSON.parse(text);
      const parseMs = round(performance.now() - parseStart);
      evidence.extraFile = {
        ...shape(value),
        resolvedPath,
        bytes: statSync(resolvedPath).size,
        sha256: createHash('sha256').update(text).digest('hex'),
        readMs,
        parseMs,
        heapDeltaMb: round(heapMb() - before),
      };
    } catch (error) {
      evidence.extraFileError = describeError(error);
    }
  }
  return evidence;
}
