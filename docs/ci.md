# Running origin-runner in CI

The runner traces a fix when it lands on your main branch and sends a signed report to your Origin app. It needs:

- **full history:** shallow clones cannot be blamed
- **all branches and tags:** used for "Shipped in" and "Branches still missing the fix"
- **two secured variables:** `ORIGIN_URL` (the web trigger URL) and `ORIGIN_SECRET`, both from **Apps → Origin** in Jira

A fix whose commit message has no Jira issue key is skipped (`--require-issue`). The runner only reads the repository. The report it sends holds commit ids, titles, authors, dates and up to 12 short evidence lines per candidate.

## Bitbucket Pipelines

```yaml
# bitbucket-pipelines.yml
clone:
  depth: full

pipelines:
  branches:
    main:
      - step:
          name: Origin trace
          image: node:22
          script:
            - git fetch origin '+refs/heads/*:refs/remotes/origin/*' --tags
            - git clone --depth 1 https://github.com/tasnimrh/origin /tmp/origin
            - (cd /tmp/origin && npm ci && npm run build)
            - >
              node /tmp/origin/packages/runner/dist/cli.js
              --repo . --fix HEAD --require-issue
              --commit-url "https://bitbucket.org/$BITBUCKET_REPO_FULL_NAME/commits/{commit}"
              --name "$BITBUCKET_REPO_FULL_NAME"
```

Add `ORIGIN_URL` and `ORIGIN_SECRET` under **Repository settings → Repository variables**, with *Secured* ticked.

## GitHub Actions

```yaml
# .github/workflows/origin.yml
name: Origin trace
on:
  push:
    branches: [main]
jobs:
  trace:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with:
          fetch-depth: 0
      - run: git fetch origin '+refs/heads/*:refs/remotes/origin/*' --tags
      - uses: actions/setup-node@v4
        with:
          node-version: 22
      - run: |
          git clone --depth 1 https://github.com/tasnimrh/origin /tmp/origin
          (cd /tmp/origin && npm ci && npm run build)
          node /tmp/origin/packages/runner/dist/cli.js --repo . --fix HEAD --require-issue \
            --commit-url "https://github.com/${{ github.repository }}/commit/{commit}" \
            --name "${{ github.repository }}"
        env:
          ORIGIN_URL: ${{ secrets.ORIGIN_URL }}
          ORIGIN_SECRET: ${{ secrets.ORIGIN_SECRET }}
```

## Useful options

| Option | Use |
|---|---|
| `--projects PROJ,CORE` | Only treat these Jira project keys as issue keys. This avoids matching strings like `UTF-8`. |
| `--tags 'v*,!*-rc*'` | Which tags count as releases. Comma-separated globs; `!` excludes. |
| `--branches 'release/*,support/*'` | Which branches count as maintained. |
| `--reported 2026-03-01` | Ignore candidates authored after the bug was reported. |

Run `node packages/runner/dist/cli.js --help` for the full list. Without `ORIGIN_URL`, the runner prints the report instead of sending it, which helps when trying it out.
