import { createHash } from 'crypto';
import { sql } from '@forge/sql';
import { describeError, round, summarize, timed, type Summary } from './measure';

const TABLE = 'spike_line_history';
const TOTAL_ROWS = 10_000;
const COMMITS = 400;
const PATHS = 50;
const AUTHORS = 20;

/** Batch plan that adds up to TOTAL_ROWS and exercises three statement sizes. */
const PLAN: Array<{ batch: number; statements: number }> = [
  { batch: 100, statements: 10 },
  { batch: 500, statements: 6 },
  { batch: 1000, statements: 6 },
];

const commitHash = (n: number): string => createHash('sha1').update(`commit-${n}`).digest('hex');
const pathOf = (n: number): string => `src/mod${n % 10}/file${n}.ts`;

/** Row i is fully determined by i, so query results can be predicted. */
function row(i: number): [number, string, string, number, string, number] {
  return [i, commitHash(i % COMMITS), pathOf(i % PATHS), Math.floor(i / PATHS) + 1, `dev${i % AUTHORS}`, 1_700_000_000 + i * 60];
}

export interface SqlEvidence {
  schema: 'origin.spike.sql/1';
  ranAt: string;
  table: string;
  ddl: Array<{ statement: string; ms: number | null; error?: ReturnType<typeof describeError> }>;
  inserts: Array<{ batch: number; statements: number; rows: number; perStatement: Summary; rowsPerSecond: number }>;
  insertErrors: Array<{ batch: number; error: ReturnType<typeof describeError> }>;
  rowsInserted: number;
  rowCount: number | null;
  insertTotalMs: number;
  queries: Array<{
    name: string;
    sql: string;
    indexed: boolean;
    rowsReturned: number | null;
    expectedRows: number | null;
    timing: Summary | null;
    error?: ReturnType<typeof describeError>;
  }>;
  explain: Array<{ name: string; plan: unknown; error?: ReturnType<typeof describeError> }>;
  fullScan: { rowsReturned: number | null; responseBytes: number | null; ms: number | null; error?: ReturnType<typeof describeError> };
  totalMs: number;
}

export async function runSqlExperiment(): Promise<SqlEvidence> {
  const started = performance.now();
  const evidence: SqlEvidence = {
    schema: 'origin.spike.sql/1',
    ranAt: new Date().toISOString(),
    table: TABLE,
    ddl: [],
    inserts: [],
    insertErrors: [],
    rowsInserted: 0,
    rowCount: null,
    insertTotalMs: 0,
    queries: [],
    explain: [],
    fullScan: { rowsReturned: null, responseBytes: null, ms: null },
    totalMs: 0,
  };

  const ddl = async (statement: string): Promise<boolean> => {
    try {
      const { ms } = await timed(() => sql.executeDDL(statement));
      evidence.ddl.push({ statement, ms });
      return true;
    } catch (error) {
      evidence.ddl.push({ statement, ms: null, error: describeError(error) });
      return false;
    }
  };

  await ddl(`DROP TABLE IF EXISTS ${TABLE}`);
  const created = await ddl(
    `CREATE TABLE ${TABLE} (` +
      'id INT NOT NULL PRIMARY KEY, ' +
      'commit_hash CHAR(40) NOT NULL, ' +
      'path VARCHAR(255) NOT NULL, ' +
      'line_no INT NOT NULL, ' +
      'author VARCHAR(64) NOT NULL, ' +
      'committed_at BIGINT NOT NULL, ' +
      'INDEX idx_commit (commit_hash), ' +
      'INDEX idx_path_line (path, line_no))',
  );
  if (!created) {
    evidence.totalMs = round(performance.now() - started);
    return evidence;
  }

  // Insert 10k rows with multi-row statements of three sizes.
  let next = 0;
  const insertStarted = performance.now();
  for (const { batch, statements } of PLAN) {
    const samples: number[] = [];
    let rows = 0;
    for (let s = 0; s < statements; s += 1) {
      const params: Array<string | number> = [];
      for (let i = next; i < next + batch; i += 1) params.push(...row(i));
      const placeholders = Array.from({ length: batch }, () => '(?,?,?,?,?,?)').join(',');
      const statement = `INSERT INTO ${TABLE} (id, commit_hash, path, line_no, author, committed_at) VALUES ${placeholders}`;
      try {
        const { ms } = await timed(() => sql.prepare(statement).bindParams(...params).execute());
        samples.push(ms);
        rows += batch;
        next += batch;
      } catch (error) {
        evidence.insertErrors.push({ batch, error: describeError(error) });
        break;
      }
    }
    if (samples.length > 0) {
      const totalMs = samples.reduce((a, b) => a + b, 0);
      evidence.inserts.push({
        batch,
        statements: samples.length,
        rows,
        perStatement: summarize(samples),
        rowsPerSecond: Math.round((rows / totalMs) * 1000),
      });
    }
  }
  // If a large batch size was refused, finish the remainder with small batches.
  while (next < TOTAL_ROWS && evidence.insertErrors.length > 0) {
    const batch = Math.min(100, TOTAL_ROWS - next);
    const params: Array<string | number> = [];
    for (let i = next; i < next + batch; i += 1) params.push(...row(i));
    const placeholders = Array.from({ length: batch }, () => '(?,?,?,?,?,?)').join(',');
    try {
      await sql
        .prepare(`INSERT INTO ${TABLE} (id, commit_hash, path, line_no, author, committed_at) VALUES ${placeholders}`)
        .bindParams(...params)
        .execute();
      next += batch;
    } catch (error) {
      evidence.insertErrors.push({ batch, error: describeError(error) });
      break;
    }
  }
  evidence.rowsInserted = next;
  evidence.insertTotalMs = round(performance.now() - insertStarted);

  try {
    const count = await sql.prepare<{ n: number }>(`SELECT COUNT(*) AS n FROM ${TABLE}`).execute();
    evidence.rowCount = Number(count.rows[0]?.n ?? NaN);
  } catch {
    evidence.rowCount = null;
  }

  const probes: Array<{ name: string; sql: string; params: Array<string | number>; indexed: boolean; expectedRows: number }> = [
    {
      name: 'point-lookup-by-commit',
      sql: `SELECT id, path, line_no FROM ${TABLE} WHERE commit_hash = ?`,
      params: [commitHash(7)],
      indexed: true,
      expectedRows: TOTAL_ROWS / COMMITS,
    },
    {
      name: 'range-by-path-and-line',
      sql: `SELECT id, commit_hash, line_no FROM ${TABLE} WHERE path = ? AND line_no BETWEEN ? AND ?`,
      params: [pathOf(3), 40, 59],
      indexed: true,
      expectedRows: 20,
    },
    {
      name: 'primary-key-lookup',
      sql: `SELECT id, commit_hash, path, line_no FROM ${TABLE} WHERE id = ?`,
      params: [4242],
      indexed: true,
      expectedRows: 1,
    },
    {
      name: 'unindexed-by-author',
      sql: `SELECT id, path, line_no FROM ${TABLE} WHERE author = ? AND committed_at < ?`,
      params: ['dev3', 1_700_000_000 + 1500 * 60],
      indexed: false,
      expectedRows: 75,
    },
  ];

  for (const probe of probes) {
    const samples: number[] = [];
    let rowsReturned: number | null = null;
    try {
      for (let i = 0; i < 7; i += 1) {
        const { ms, value } = await timed(() =>
          sql.prepare<Record<string, unknown>>(probe.sql).bindParams(...probe.params).execute(),
        );
        samples.push(ms);
        rowsReturned = value.rows.length;
      }
      evidence.queries.push({
        name: probe.name,
        sql: probe.sql,
        indexed: probe.indexed,
        rowsReturned,
        expectedRows: probe.expectedRows,
        timing: summarize(samples),
      });
    } catch (error) {
      evidence.queries.push({
        name: probe.name,
        sql: probe.sql,
        indexed: probe.indexed,
        rowsReturned,
        expectedRows: probe.expectedRows,
        timing: samples.length > 0 ? summarize(samples) : null,
        error: describeError(error),
      });
    }
    try {
      const plan = await sql.prepare<Record<string, unknown>>(`EXPLAIN ${probe.sql}`).bindParams(...probe.params).execute();
      evidence.explain.push({ name: probe.name, plan: plan.rows });
    } catch (error) {
      evidence.explain.push({ name: probe.name, plan: null, error: describeError(error) });
    }
  }

  // How much can one SELECT return?
  try {
    const { ms, value } = await timed(() => sql.prepare<Record<string, unknown>>(`SELECT * FROM ${TABLE}`).execute());
    evidence.fullScan = {
      rowsReturned: value.rows.length,
      responseBytes: Buffer.byteLength(JSON.stringify(value.rows)),
      ms,
    };
  } catch (error) {
    evidence.fullScan = { rowsReturned: null, responseBytes: null, ms: null, error: describeError(error) };
  }

  evidence.totalMs = round(performance.now() - started);
  return evidence;
}
