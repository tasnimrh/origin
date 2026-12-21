# Field scan: fixed upstream, still shipping on release branches

On Dec 20, 2026, we ran `scripts/scan-backports.mjs` on three Apache projects that maintain several release lines. For each recent bug fix on the main branch, it asks Origin which commit introduced the bug. It then lists the maintained branches that meet all three of these conditions:

1. the branch contains that commit;
2. the branch has no cherry-pick of the fix and no commit naming the fix's Jira key;
3. every line the fix removed is still present, unchanged, in the branch's copy of the file.

A hit means the branch still carries the exact code the fix replaced. It does not mean the project forgot. Projects choose what to backport, and Origin's job is to make that choice visible. The raw output is in `eval/field-scan/`.

| Project | Main branch scanned | Window | Fixes with a Jira key | Hits | Branches checked |
|---|---|---|---|---|---|
| Apache ZooKeeper | master @ 5fcecd59ad51 | 365 days | 18 | 5 | branch-3.8, branch-3.9, branch-3.10 |
| Apache Kafka | trunk @ 253f8ebe7157 | 120 days | 70 | 25 | 3.9, 4.0, 4.1, 4.2, 4.3, 4.4 |
| Apache HBase | master @ 92b89a6cdd2c | 120 days | 36 | 1 | branch-2.5, branch-2.6, branch-2, branch-3, branch-3.0 |

## What the hits look like

**ZooKeeper.** The project supports two lines at a time. On its releases page on Dec 20, 2026, 3.10.0 is "current", 3.9.7 is "stable" and 3.8.8 is "maintenance", and branch-3.8 was still receiving dependency upgrades in December 2026. Three fixes went to both branch-3.9 and branch-3.10 but not to branch-3.8. The removed lines are still present on branch-3.8 and in the 3.8.8 release. That fits a line heading towards end of life, but users still on 3.8.x carry these bugs:

- ZOOKEEPER-5052, "Fix stale thread write of primitive in JvmPauseMonitor". The fields came in with ZOOKEEPER-3037 (2019).
- ZOOKEEPER-4946, "Fix Login renewal thread not exiting on shutdown". The code came in with ZOOKEEPER-1181 (2011).
- ZOOKEEPER-4947, "Stop the send loop after SASL authentication fails". The code came in with ZOOKEEPER-909 (2010).

Two C-client fixes reached branch-3.10 but not branch-3.9 or branch-3.8.

**Kafka.** Kafka backports to recent release lines by policy. None of its 25 hits is a gap where an older and a newer branch have the fix but a branch between them does not. What Origin adds here is the exposure list: which shipped lines still carry each bug. That is what *Affects versions* should say. For example:
- KAFKA-20774, "Fix ScramDelta.apply() dropping SCRAM users", is fixed on trunk only, and the buggy lines are present on 3.9 through 4.4.
- KAFKA-19629, a Kafka Streams deadlock, is in the same position.

Five of the 25 hits are build, CI or release-tooling fixes rather than shipped code. A filter for those paths is future work.

**HBase.** HBase names the Jira key in every backport. Origin flagged 1 of 36 fixes. That one, HBASE-30663, was committed to master hours before the scan and had not been backported yet. A project that backports carefully gets a quiet report.

## Caveats

- Whether a fix should be backported is the project's decision. We have not contacted any of these projects, and nothing here claims they made a mistake.
- Condition 3 is a text check. A branch can carry the same lines and still be safe, for example when surrounding code differs.
- The scan does not check which commit actually introduced the bug. It relies on Origin's trace.

Reproduce:

```bash
git clone --bare https://github.com/apache/zookeeper.git
npm ci && npm run build
node scripts/scan-backports.mjs zookeeper.git master ZOOKEEPER branch-3.8,branch-3.9,branch-3.10 365
```
