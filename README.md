# Origin: Bug Lineage for Jira

**When a bug fix merges, Origin shows the team which change introduced the bug, which releases shipped it, and which maintained branches still lack the fix, inside the Jira issue. For each of those branches, it checks whether the fix applies cleanly and turns it into a linked backport task in one click.**

Built for Codegeist 2026 (Apps for Software Teams, bonus: Atlassian MCP), whose theme is *build with context, ship with confidence*. The context a team needs after a fix merges is already in Git. Origin brings it into Jira before the next patch release.

**Demo video (3:51):** [youtu.be/iX6mPUb9zM4](https://youtu.be/iX6mPUb9zM4) · **Devpost:** [devpost.com/software/origin-bug-lineage-for-jira](https://devpost.com/software/origin-bug-lineage-for-jira)

![The Origin panel on a ZooKeeper bug: 22 affected releases, 1 branch missing the fix and a confirmed cause, then the lineage from the confirmed origin (2019) through the releases that shipped it and the fix (2026) to the 3.8 branch that still lacks it.](docs/images/origin-panel.jpg)

![For the 3.8 branch still missing the fix, the panel shows that the fix applies cleanly and previews a backport task linked to the bug, with the fix commit and the git commands to apply it.](docs/images/backport-task.jpg)

| 59.6% | 52 of 52 | 13 of 24 | 3 | 3 min | 0 |
|---|---|---|---|---|---|
| first-pick accuracy on developer-confirmed bug origins ([evidence](#accuracy-measured-honestly)) | branch verdicts matching Apache's recorded fix versions ([check](#releases-and-branches-checked-against-apaches-records)) | missing backports on real Apache branches that apply cleanly ([check](#backports-checked-on-real-branches)) | live Apache projects field-tested ([details](#field-scan-apache-zookeeper-kafka-and-hbase)) | from install to a traced demo bug ([judge guide](#for-judges-try-it-in-3-minutes)) | repositories uploaded to Atlassian; only a signed report with a few evidence lines ([privacy](docs/privacy.md)) |

Every accuracy number here comes from real Apache bugs, frozen and hashed before the first run.

Teams fix a bug and close the ticket. Three questions usually stay open:

1. Which change caused it, and under which ticket? (So the cause can be reviewed, and the team learns from it.)
2. Which released versions contain it? (So *Affects versions* is right, and support knows which customers may be exposed.)
3. Which release branches still ship it? (So the fix gets backported before the next patch release.)

Existing integrations show engineering teams *what changed*. Origin suggests *which change may have introduced a bug*, *where that bug may still ship*, and *what to do next*, and a person confirms every suggestion.

## For judges: try it in 3 minutes

1. **Install** Origin on any Jira Cloud site you administer with the [installation link](https://developer.atlassian.com/console/install/27e718ad-8f4f-4aa1-8ffa-bd7a147764a9?signature=AYABeOY5L%2BGufukVOOqdemGpHg0AAAADAAdhd3Mta21zAEthcm46YXdzOmttczp1cy13ZXN0LTI6NzA5NTg3ODM1MjQzOmtleS83MDVlZDY3MC1mNTdjLTQxYjUtOWY5Yi1lM2YyZGNjMTQ2ZTcAuAECAQB4CxqLTo9l4lqXuFjNim1xJM%2Bp%2F3TVP9xHS2BrU5DRRucBCiuu2cuIG2HMpoReO6JPhAAAAH4wfAYJKoZIhvcNAQcGoG8wbQIBADBoBgkqhkiG9w0BBwEwHgYJYIZIAWUDBAEuMBEEDMcpW8WvHJcvLxwtCAIBEIA7%2FUsFZ272hgwAkk%2BUQNyyFsupBtyorPB9MYmd0hyg7cEJfwCyZ36khYhq3n5jTGavb8XDtuG44H4JjZ0AB2F3cy1rbXMAS2Fybjphd3M6a21zOmV1LXdlc3QtMTo3MDk1ODc4MzUyNDM6a2V5LzQ2MzBjZTZiLTAwYzMtNGRlMi04NzdiLTYyN2UyMDYwZTVjYwC4AQICAHi9bVMAkme4qVQX1fQHo6ePw3H40A7cGfz7yrmSfBWMXgHaUcQs%2FaBN790WxkSSnqsGAAAAfjB8BgkqhkiG9w0BBwagbzBtAgEAMGgGCSqGSIb3DQEHATAeBglghkgBZQMEAS4wEQQMW3mh5ggA51dA0dyCAgEQgDv2u%2F7R4te0C%2FmtoH4THp7vwLk372Hk5csYO%2BG%2BysKZBJiK4H7ZJBJM3KhD%2BFsqnbgHu0OlsdgPaeotyQAHYXdzLWttcwBLYXJuOmF3czprbXM6dXMtZWFzdC0xOjcwOTU4NzgzNTI0MzprZXkvNmMxMjBiYTAtNGNkNS00OTg1LWI4MmUtNDBhMDQ5NTJjYzU3ALgBAgIAeDYASx0XCjkny4iLV6vz%2BKtEGSGT6kdt0QRpkn6D%2FlVEASzT9OE4sETC5EYzz%2FEcw38AAAB%2BMHwGCSqGSIb3DQEHBqBvMG0CAQAwaAYJKoZIhvcNAQcBMB4GCWCGSAFlAwQBLjARBAyxBYUSoQLy6BvLHewCARCAO%2BSXtpRx%2BkcCgzwNYHcVC2UFsmlrBmtp%2Brd8uDCcmG%2Bupcf31vMtpJwpj3NunuxNmiJ83l%2BH3q5Qq4G2AgAAAAAMAAAQAAAAAAAAAAAAAAAAAGwVefLQZcvIwwi0M8AYEmD%2F%2F%2F%2F%2FAAAAAQAAAAAAAAAAAAAAAQAAADLM5traTlvMzba0QzBKTZ%2FUXhdHrki8YlRqdQnPnDk4Vk33Ax2zBpe2MsxjRelfH2N3Mm5QkI0%2BS9D9GgRoiQw6Nsw%3D&product=jira). A free site works.
2. **Load the demo.** Create a company-managed Scrum space, then open **Settings (gear) → Apps → Origin** and click **Load demo data** with that space's key. No CI setup is needed.
3. **Open a demo bug.** The admin page then links two bugs to start with: **ZOOKEEPER-5052** (a fix still missing from the 3.8 branch) and **LANG-1286** (try *Not this one*). Open the **Origin** panel from the app icon under the issue title. On ZOOKEEPER-5052, *Create backport task* turns the missing 3.8 branch into a linked task.
4. **Ask the Rovo agent** (sites with Rovo). Open **Ask Rovo**, choose the **Origin Bug Lineage** agent and ask "Where did PAY-38 come from?" with the key of the ZOOKEEPER-5052 bug on your site, or "Which bugs in project PAY still need a backport?" with your space's key, or "How do we backport the fix for PAY-38?".
5. **Optional, MCP.** To call `origin-lookup`, `origin-open-exposure` and `origin-backport-plan` from an external MCP client, a site admin must first allow it. See [Use the MCP tool](#use-the-mcp-tool) and a [recorded session](docs/mcp-session.md).

## What it does

- **Issue panel on the bug.** It lists the likely origin commit, its Jira ticket, author and date, an evidence-strength label (the share of the fix's changed lines that commit last wrote; a lead, not a probability), and the exact lines from the fix that this commit last wrote. Other candidates are listed below it.
- **Confirm or reject.** *Confirm cause* links the bug to the origin ticket as "is caused by" (it falls back to "relates to" when the site has no causal link type) and adds an audit comment. *Not this one* moves to the next candidate.
- **Shipped in.** These are the release tags that contain the selected candidate and not the fix. They are worked out separately for each of the top three candidates, so they follow whichever candidate is selected. *Set Affects versions* matches them to the project's versions and creates up to 10 missing ones. It reports how many were applied and how many are left for review.
- **Branches still missing the fix.** These are maintained branches (`release/*`, `support/*`, `*.x`, …) that contain the selected candidate and neither the fix nor a backport of it. For each one, the runner checks whether the fix applies cleanly, with the same three-way merge `git cherry-pick` performs, and names the conflicting files when it does not.
- **Backport task.** *Create backport task* previews, then creates a Jira task linked to the bug, with the fix commit, the result of that check and the commands to try it locally. A second click finds the existing task instead of creating another.
- **Summary and lineage.** The top of the panel shows the number of affected releases, the branches still missing the fix and whether the cause is confirmed, then the chain from origin to shipped releases to fix to open branches.
- **Rovo agent and MCP tools.** The *Origin Bug Lineage* Rovo agent answers "where did PAY-38 come from?" in chat. `origin-lookup` answers the same for any MCP client, `origin-open-exposure` lists the bugs in a project that still need a backport, and `origin-backport-plan` gives a coding agent the plan for each branch. All of them only read, and only about issues the asking user can see.

## How it works

```
merge to main ──► CI step: origin-runner (git blame on a full clone)
                    │  signed report (HMAC-SHA256, 5-minute window)
                    ▼
              Forge web trigger ──► Forge storage ──► Jira issue panel / Rovo + MCP tool
```

- **`packages/core`.** Diff and `git blame` parsing, filters, ranking, the report schema and request signing. It has no dependencies.
- **`packages/runner`.** The `origin-runner` CLI. For each code line the fix removed or changed, it blames the line just before the fix, using `-w -M -C` so that whitespace changes, moves and copies do not take the blame. It skips:
  - test, documentation and lockfile paths
  - blank, comment-only and punctuation-only lines
  - commits authored after the bug was reported (when `--reported` is given)

  It then ranks commits by the share of lines they wrote. When a fix only adds code, it looks at the lines around the additions and marks the result low confidence. Release tags and branches come from `git for-each-ref --contains`. A branch counts as fixed if it has a cherry-pick of the fix (`git cherry`) or any later commit naming the fix's Jira key, because hand-adapted backports change the patch.
- **`apps/forge`.** A Jira-only Forge app (UI Kit). A Forge app cannot hold both Jira site scopes and Bitbucket workspace scopes, so the trace runs in your CI, where it gets real `git blame` and is not limited by Forge's time limits. Origin analyses history inside your CI pipeline and never uploads the repository. Only a signed report is sent to Forge storage. It holds commit metadata, short evidence excerpts (at most 12 lines per candidate) and release information.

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

**In one line:** on 52 developer-identified bug origins, Origin's first suggestion was right 59.6% of the time, comparable to standard SZZ. Every suggested cause stays subject to human review.

What the numbers say:

- **Origin's first pick was right 31 times out of 52** (95% interval roughly 46% to 72%).
- **Against the naive "last commit to touch the file" approach:** Origin was right where it was wrong 15 times, and the reverse happened 7 times. That favours Origin, but with 52 cases the gap is not statistically significant (sign test, p ≈ 0.13).
- **Against plain B-SZZ:** the two were the same in all but 5 cases (3 to 2). Origin's filters do not make it measurably more accurate. What they do is cut false candidates: set precision is 45% against 40%.
- **What this means:** treat the panel as a strong lead with evidence, not a verdict. That is why every link needs a person to click *Confirm*.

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

## Releases and branches, checked against Apache's records

The table above measures the cause. This check measures what Origin adds on top of it: the releases and the branches. Before running anything, we froze a second sample (`eval/exposure/sample.json`, hash in `SAMPLE.sha256`): 55 bug fixes merged between November 2025 and May 2026 on the main branches of Apache ZooKeeper, Kafka and HBase, chosen by a salted hash. Their *Fix Versions* and *Affects Versions* were read from the public Apache Jira on 21 December 2026 (`jira-records.txt`).

<!-- exposure:start -->
| Check | Result |
|---|---|
| Fixes in the sample | 55 |
| Fixes with an empty *Affects Versions* field in Apache Jira | 39 of 55 (71%) |
| Fixes Origin could trace (the fix changed existing lines) | 36 of 55 |
| **Branch verdicts that match Apache's recorded *Fix Versions*** | **52 of 52 (100%)**: 24 branches still missing the fix, 28 backports recognised |
| **Recorded *Affects Versions* that appear in Origin's release list** | **9 of 24 (37.5%)**, across 15 fixes |
<!-- exposure:end -->

What the numbers say:

- **Branches.** For every maintained branch that carried the suspected cause but not the original fix commit, Origin's verdict ("still missing" or "backported") matched whether Apache recorded a fix version on that line. 52 checks is a small sample, and both Origin and Apache's records partly rely on issue keys, so treat this as strong agreement, not proof.
- **Releases.** Origin's release list is only as good as the suggested cause. Where the cause was right, the recorded versions appeared; where the cause was wrong or the fix only added code, they did not. 9 of 24 is a real weakness, and it is why *Set Affects versions* never runs without a person's click.
- **The gap is real.** 71% of these fixed bugs have no *Affects Versions* at all in Apache Jira, which is the field Origin fills in.
- 19 fixes only added code or changed tests and documentation, so there was nothing to blame; Origin says so instead of guessing.

To reproduce: `node eval/exposure/run.mjs <clones>` then `node eval/exposure/score.mjs <clones>`, with full clones of the three repositories.

## Backports, checked on real branches

For each of the 24 real branches above that still lacked a fix, does the original fix commit apply as it is? The method (`eval/backport/run.mjs`) was committed before its first run. It uses the same three-way merge `git cherry-pick` performs, computed with `git merge-tree`, so no branch is touched.

<!-- backport:start -->
| Check | Result |
|---|---|
| Real branches still missing a fix | 24 |
| **The fix applies cleanly** | **13 of 24 (54.2%)** |
| The fix conflicts, in 1 to 8 files | 11 of 24 |
<!-- backport:end -->

About half of the missing backports are quick, and the panel and the backport-plan tool say which half, so a person or a coding agent knows where to start. A clean apply means no textual conflict. It does not mean the backport compiles or its tests pass, so a person still reviews and tests it. To reproduce: `node eval/backport/run.mjs <clones>`.

## Field scan: Apache ZooKeeper, Kafka and HBase

We ran Origin over recent fixes in three Apache projects. For each fix, it lists the maintained release branches that still contain the exact lines the fix replaced, with no cherry-pick or keyed backport of it.

- **ZooKeeper:** 5 hits among 18 fixes. Three fixes reached the 3.10 (current) and 3.9 (stable) lines but not the 3.8 maintenance line. So the 3.8.8 release, the latest on that line, still contains the exact code those fixes replaced.
- **Kafka:** 25 hits among 70 fixes. These match its policy of backporting only to recent lines, and they are the exposure lists *Affects versions* should record.
- **HBase:** 1 hit among 36 fixes, committed hours before the scan. HBase backports carefully, so it gets a quiet report.

Details, caveats and raw output are in [docs/field-scan.md](docs/field-scan.md). Backporting is each project's decision; these are not claims of mistakes.

## Try it

### 1. Install the app and load demo data

1. Install Origin on a Jira Cloud site using the installation link on the project page. A free Jira site works.
2. Go to **Settings (gear) → Apps → Origin** (the admin page). Enter the key of a company-managed test space and click **Load demo data**.
3. Open any of the 18 bugs it creates and look at the **Origin** panel. Demo bugs keep their original key in the title, so search for **ZOOKEEPER-5052** or **LANG-1840**.

The demo data are real traces from [apache/commons-lang](https://github.com/apache/commons-lang) and [apache/zookeeper](https://github.com/apache/zookeeper) (both Apache-2.0), produced by `scripts/make-demo.mjs`. The three ZooKeeper bugs come from the field scan, and their panels show the 3.8 maintenance branch still missing the fix.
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

## Use the MCP tool

Origin exposes three read-only tools through Atlassian's `rovo:mcp` module, with the `app.rovo` discovery metadata Atlassian requires from January 5, 2027:

- `origin-lookup` (issue key): the likely cause with evidence, the releases that shipped it and the branches still missing the fix.
- `origin-open-exposure` (project key): the traced bugs in a project whose suspected cause is still on a maintained branch without the fix, for backport planning.
- `origin-backport-plan` (issue key, optional branch): for each branch still missing the fix, whether the fix commit applies cleanly or which files conflict, the commands to try it on a local branch, and any backport task already created.

All three answer only about issues the calling user can see, and none of them writes anything. The built-in **Origin Bug Lineage** Rovo agent uses all three, and custom agents in Rovo Studio can use them too. A [recorded session](docs/mcp-session.md) shows all three tools answering on a real site, including a clean and a conflicting backport plan. External MCP clients (Preview) need one admin step per site:

1. In **Atlassian Administration**, go to **Apps → Sites → your site → Connected apps → Origin → Details**.
2. Under **Tools**, turn on **Expose tools to MCP-compatible apps**.
3. Add `https://mcp.atlassian.com/forge/27e718ad-8f4f-4aa1-8ffa-bd7a147764a9` as a remote MCP server in your client, and sign in when asked.

Clients on Atlassian's supported list (for example ChatGPT and Claude) work by default. For any other client, an org admin adds its domain under **Atlassian Administration → Connectors → Atlassian MCP server → Domains**.

**When an agent should ask Origin.** The tools fit three moments in a release cycle:

- **When a bug is closed:** call `origin-lookup` to see the likely cause and the releases to list under *Affects versions*.
- **Before tagging a patch release:** call `origin-open-exposure` for the bugs that still need a backport to that branch, then `origin-backport-plan` for each. Apply the clean ones on a local branch and hand the conflicts to a person.
- **Before calling a release safe:** check that its branch is not in any open bug's list of branches missing the fix.

The demo video shows a coding agent doing this on a real ZooKeeper clone before tagging 3.8.9. It asks Origin which bugs are still missing from `branch-3.8`, gets a plan for each, applies the one clean fix on a local branch, shows the diff and leaves the two conflicts to a person. Nothing is pushed.

**Try it from a terminal (no AI client needed).** `scripts/ask-origin.mjs` is a minimal MCP client. Run `npm install @modelcontextprotocol/sdk`, then `node scripts/ask-origin.mjs PLAT-38` (use your own issue key), `node scripts/ask-origin.mjs --project PLAT` for the bugs in a project that still need a backport, or `node scripts/ask-origin.mjs --plan PLAT-38` for the backport plan of one bug. It opens Atlassian's sign-in in your browser once, then calls the tool and prints the likely cause, the releases that shipped it and the branches still missing the fix. Add `--json` for the raw tool output. It uses a `localhost` redirect, so an org admin may need to allow `localhost` under **Atlassian MCP server → Domains** if the sign-in page refuses it.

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
- Rejecting a candidate after applying its Affects versions does not remove those versions from the issue. Review the field yourself if you change the cause.
- Backports are recognised when they are patch-equivalent (`git cherry`) or name the fix's issue key. A heavily rewritten backport without the key is still reported as missing.
- A commit that names the fix's issue key but does not contain the fix (for example a test-only follow-up) counts as a backport, so that branch can be wrongly shown as fixed. Check branches that only match by key.
- The backport check needs git 2.40 or newer in CI. With older git the report leaves it out, and the panel shows no clean-or-conflict label.
- Accuracy was measured on 52 cases. That is enough to show the panel is useful as a lead, and not enough for fine comparisons.

## Where each judging criterion is evidenced

| Criterion | Evidence |
|---|---|
| Technological implementation | [Frozen cause benchmark](#accuracy-measured-honestly) and [release and branch check](#releases-and-branches-checked-against-apaches-records) and [backport check](#backports-checked-on-real-branches); runner with `git blame -w -M -C`, test/doc/comment filters, `git cherry` and issue-key backport detection, a cherry-pick check per branch with `git merge-tree` ([packages/](packages/)); Forge issue panel, admin page, HMAC-signed web trigger, encrypted secret storage, permission-checked writes, a Rovo agent (`rovo:agent`) and three read-only actions exposed through `rovo:mcp` ([apps/forge/manifest.yml](apps/forge/manifest.yml), [recorded MCP session](docs/mcp-session.md)); CI with unit tests |
| Design | One panel per bug: cause with evidence, one-click confirm, releases, branches with a clean-or-conflict label, a previewed backport task, "Not this one" ([screenshot](docs/images/origin-panel.jpg)) |
| Potential impact | Correct *Affects versions* and backport decisions for teams that maintain release lines, with a task or an agent ready to act; [field scan](#field-scan-apache-zookeeper-kafka-and-hbase) on ZooKeeper, Kafka and HBase |
| Quality of the idea | Bug lineage inside Jira: cause, shipped releases and branches still missing the fix, with a frozen benchmark ([accuracy](#accuracy-measured-honestly)) |
| Presentation | [Demo video](https://youtu.be/iX6mPUb9zM4), [judge guide](#for-judges-try-it-in-3-minutes), [limitations](#limitations) |

## Licence

Privacy: see [docs/privacy.md](docs/privacy.md).

MIT, see [LICENSE](LICENSE). The evaluation data keep their MIT licence. The demo data derive from Apache Commons Lang (Apache-2.0).
