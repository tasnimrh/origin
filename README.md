# Origin

**When a bug fix merges, Origin shows the team which change introduced the bug, which releases shipped it, and which maintained branches still lack the fix, inside the Jira issue.**

Teams fix a bug and close the ticket. Three questions usually stay open:

1. Which change caused it, and under which ticket? (So the cause can be reviewed, and the team learns from it.)
2. Which released versions contain it? (So *Affects versions* is right, and support knows which customers are exposed.)
3. Which release branches still ship it? (So the fix gets backported before the next patch release.)

The answers are in the repository history. Nobody has time to dig them out for every bug. Origin does it automatically when the fix merges.

Built for Codegeist 2026 (Apps for Software Teams). Bonus category: Atlassian MCP.

## What it does

- **Issue panel on the bug.** It lists the likely origin commit, its Jira ticket, author and date, a confidence label, and the exact lines from the fix that this commit last wrote. Other candidates are listed below it.
- **Confirm or reject.** *Confirm cause* links the bug to the origin ticket as "is caused by" (it falls back to "relates to" when the site has no causal link type) and adds an audit comment. *Not this one* moves to the next candidate.
- **Shipped in.** These are the release tags that contain the origin commit and not the fix. *Set Affects versions* matches them to the project's versions, creating any that are missing (at most 10).
- **Branches still missing the fix.** These are maintained branches (`release/*`, `support/*`, `*.x`, …) that contain the origin commit and neither the fix nor a cherry-pick of it.
- **Rovo and MCP tool.** `origin-lookup` answers "what introduced BUG-123?" for any Rovo agent or MCP client, and only about issues the asking user can see.

## How it works

```
merge to main ──► CI step: origin-runner (git blame on a full clone)
                    │  signed report (HMAC-SHA256, 5-minute window)
                    ▼
              Forge web trigger ──► Forge storage ──► Jira issue panel / Rovo + MCP tool
```

- **`packages/core`.** Diff and `git blame` parsing, filters, ranking, the report schema and request signing. It has no dependencies.
- **`packages/runner`.** The `origin-runner` CLI. For each code line the fix removed or changed, it blames the line just before the fix, using `-w -M -C` so that whitespace changes, moves and copies don't take the blame. It skips:
  - test, documentation and lockfile paths
  - blank, comment-only and punctuation-only lines
  - commits authored after the bug was reported (when `--reported` is given)

  It then ranks commits by the share of lines they wrote. When a fix only adds code, it looks at the lines around the additions and marks the result low confidence. Release tags and branches come from `git for-each-ref --contains`. A branch counts as fixed if it has a cherry-pick of the fix (`git cherry`) or any later commit naming the fix's Jira key, because hand-adapted backports change the patch.
- **`apps/forge`.** A Jira-only Forge app (UI Kit). A Forge app can't hold both Jira site scopes and Bitbucket workspace scopes, so the trace runs in your CI, where it gets real `git blame` and isn't limited by Forge's time limits. The app never sees your source code, only the report.

Security:
- Reports are accepted only when signed with the per-site secret, which is stored with Forge `setSecret`.
- Panel actions use the issue from the Forge context, not from the request.
- Writes run as the user, after a permission check.
- Admin actions require Jira admin rights and run only from the admin page.

## Accuracy, measured honestly

<!-- results:start -->
| System | Top-1 accuracy | Top-3 accuracy | Set precision | Set recall | No answer |
|---|---|---|---|---|---|
| Origin | 59.6% | 67.3% | 45.1% | 71.2% | 1 |
| B-SZZ (plain `git blame`) | 57.7% | 69.2% | 40.0% | 73.1% | 2 |
| Last commit to touch the file | 44.2% | 44.2% | 45.1% | 44.2% | 1 |

52 of 60 frozen cases evaluated; 8 unavailable (repository too large or gone), 0 errors.
<!-- results:end -->

What the numbers say:

- **Origin's first pick was right 31 times out of 52** (95% interval roughly 46% to 72%).
- **Against the naive "last commit to touch the file" approach:** Origin was right where it was wrong 15 times, and the reverse happened 7 times. That favours Origin, but with 52 cases the gap isn't statistically significant (sign test, p ≈ 0.13).
- **Against plain B-SZZ:** the two were the same in all but 5 cases (3 to 2). Origin's filters don't make it measurably more accurate. What they do is cut false candidates: set precision is 45% against 40%.
- **What this means:** treat the panel as a strong lead with evidence, not a verdict. That's why every link needs a person to click *Confirm*.

The dataset is the developer-informed SZZ oracle (Rosa et al., ICSE 2021; MIT licence; see `eval/data/README.md`). Here, developers themselves confirmed which commit introduced each bug.
- The 60 cases were drawn with a fixed salted hash.
- They were frozen and hashed (`eval/MANIFEST.json`) before the first run.
- None of the algorithm's settings were tuned on them.
- `npm test` fails if the frozen files change, or if this table stops matching `eval/results.json`.

To reproduce (it clones about 50 public repositories):

```bash
npm ci && npm run build
node eval/run.mjs --concurrency 3
```

## Field scan: Apache ZooKeeper, Kafka and HBase

We ran Origin over recent fixes in three Apache projects. For each fix, it lists the maintained release branches that still contain the exact lines the fix replaced, with no cherry-pick or keyed backport of it.

- **ZooKeeper:** 5 hits among 18 fixes. Three fixes reached branch-3.9 and branch-3.10 but not branch-3.8, which the project lists as its supported "latest stable" line.
- **Kafka:** 25 hits among 70 fixes. These match its policy of backporting only to recent lines, and they are the exposure lists *Affects versions* should record.
- **HBase:** 1 hit among 36 fixes, committed hours before the scan. HBase backports carefully, so it gets a quiet report.

Details, caveats and raw output are in [docs/field-scan.md](docs/field-scan.md). Backporting is each project's decision; these are not claims of mistakes.

## Try it

### 1. Install the app and load demo data

1. Install Origin on a Jira Cloud site using the installation link on the project page. A free Jira site works.
2. Go to **Apps → Origin** (the admin page). Enter the key of a test project and click **Load demo data**.
3. Open any of the 18 bugs it creates and look at the **Origin** panel.

The demo data are real traces from [apache/commons-lang](https://github.com/apache/commons-lang) and [apache/zookeeper](https://github.com/apache/zookeeper) (both Apache-2.0), produced by `scripts/make-demo.mjs`. The three ZooKeeper bugs come from the field scan, and their panels show branch-3.8 still missing the fix.
- The script picks, newest first, fixes whose top candidate has its own ticket. That makes a clear demo; it is not a sample of accuracy.
- The original LANG keys are recreated as demo issues in your project.

### 2. Connect your own repository

1. On the admin page, click **Generate secret**, then copy the secret and the web trigger URL.
2. Store them as secured CI variables `ORIGIN_SECRET` and `ORIGIN_URL`.
3. Add the step from [docs/ci.md](docs/ci.md) (Bitbucket Pipelines or GitHub Actions). It runs on every merge to your main branch. A merge whose message has no Jira key is skipped.

You can run it locally too:

```bash
npm ci && npm run build
node packages/runner/dist/cli.js --repo /path/to/repo --fix <fix-commit> --pretty
```

## Develop

```bash
npm ci && npm ci --prefix apps/forge
npm run check        # build, lint, all tests
npm run typecheck    # includes the Forge app
```

Deploy your own copy of the Forge app:

```bash
npm install -g @forge/cli
cd apps/forge
forge register       # gives the app your own id
forge deploy
forge install --site <your-site>.atlassian.net --product jira
```

## Limitations

- The trace needs full history in CI (Bitbucket `clone: depth: full`, GitHub `fetch-depth: 0`).
- Bugs that come from missing code, configuration or environment have no line to blame. Origin then says it has nothing to trace, or gives a low-confidence lead.
- A large refactor between the bug and the fix can take the blame. `-M -C` moves the blame back to the real origin when the code was moved or copied, not when it was rewritten.
- The issue key comes from the fix commit's message. Squash merges keep it when your merge message names the issue.
- Accuracy was measured on 52 cases. That's enough to show the panel is useful as a lead, and not enough for fine comparisons.

## Licence

Privacy: see [docs/privacy.md](docs/privacy.md).

MIT, see [LICENSE](LICENSE). The evaluation data keep their MIT licence. The demo data derive from Apache Commons Lang (Apache-2.0).
