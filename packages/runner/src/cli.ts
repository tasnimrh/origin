#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { analyze, DEFAULT_BRANCH_PATTERNS } from './analyze.js';
import { postReport } from './post.js';

const HELP = `origin-runner: find the change that introduced a bug fixed by a commit

Usage:
  origin-runner [--repo <path>] [--fix <ref>] [options]

Options:
  --repo <path>          Git repository with full history (default: .)
  --fix <ref>            The fix commit or merge commit (default: HEAD)
  --issue <KEY-1>        Jira key of the bug (default: read from the commit message)
  --projects <A,B>       Only treat these Jira project keys as issue keys
  --reported <date>      Ignore candidates authored after this date (ISO 8601)
  --branches <globs>     Comma-separated maintained-branch patterns
                         (default: ${DEFAULT_BRANCH_PATTERNS.join(',')})
  --tags <globs>         Tags that count as releases: comma-separated globs, "!" excludes
  --commit-url <tpl>     Commit URL template with {commit}
  --name <name>          Repository display name
  --post <url>           Send the signed report to this web trigger URL
  --secret <secret>      Shared secret (or set ORIGIN_SECRET)
  --require-issue        Exit quietly when the fix has no Jira key
  --pretty               Pretty-print JSON
  -h, --help             Show this help

Environment: ORIGIN_URL and ORIGIN_SECRET are used when --post/--secret are not given.
`;

async function main(): Promise<number> {
  const { values } = parseArgs({
    options: {
      repo: { type: 'string', default: '.' },
      fix: { type: 'string', default: 'HEAD' },
      issue: { type: 'string' },
      projects: { type: 'string' },
      reported: { type: 'string' },
      branches: { type: 'string' },
      tags: { type: 'string' },
      'commit-url': { type: 'string' },
      name: { type: 'string' },
      post: { type: 'string' },
      secret: { type: 'string' },
      'require-issue': { type: 'boolean', default: false },
      pretty: { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h', default: false },
    },
  });

  if (values.help) {
    process.stdout.write(HELP);
    return 0;
  }

  const reportedAt = values.reported ? new Date(values.reported) : undefined;
  if (reportedAt && Number.isNaN(reportedAt.getTime())) {
    process.stderr.write(`origin-runner: --reported is not a valid date: ${values.reported}\n`);
    return 2;
  }

  const report = await analyze({
    repo: values.repo!,
    fix: values.fix!,
    issueKey: values.issue,
    projects: values.projects?.split(',').map((s) => s.trim()).filter(Boolean),
    reportedAt,
    branchPatterns: values.branches?.split(',').map((s) => s.trim()).filter(Boolean),
    tagPattern: values.tags,
    commitUrl: values['commit-url'],
    repositoryName: values.name,
  });

  if (values['require-issue'] && !report.fix.issueKey) {
    process.stderr.write('origin-runner: no Jira key on the fix commit; nothing to report.\n');
    return 0;
  }

  const url = values.post ?? process.env.ORIGIN_URL;
  if (url) {
    const secret = values.secret ?? process.env.ORIGIN_SECRET;
    if (!secret) {
      process.stderr.write('origin-runner: --post needs --secret or ORIGIN_SECRET\n');
      return 2;
    }
    if (!report.fix.issueKey) {
      process.stderr.write('origin-runner: the fix has no Jira key; pass --issue so the app knows which bug this is.\n');
      return 2;
    }
    const result = await postReport(url, secret, report);
    process.stderr.write(`origin-runner: posted report for ${report.fix.issueKey}: HTTP ${result.status} ${result.body}\n`);
    return result.status >= 200 && result.status < 300 ? 0 : 1;
  }

  process.stdout.write(`${JSON.stringify(report, null, values.pretty ? 2 : 0)}\n`);
  return 0;
}

main().then(
  (code) => process.exit(code),
  (error: unknown) => {
    process.stderr.write(`origin-runner: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(1);
  },
);
