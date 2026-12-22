# A real session with Origin's MCP tools

Recorded on 21 December 2026 against the Jira Cloud site used for the demo: the first two tools at 16:13 Toronto time (project `CORE`), the backport plans at 20:09 and 20:11 (project `PLAT`), both loaded with **Load demo data**. The client is [`scripts/ask-origin.mjs`](../scripts/ask-origin.mjs), a minimal MCP client that connects to Atlassian's MCP server, signs in with OAuth and calls Origin's tools. Nothing below is edited except for line wrapping.

Origin exposes three read-only tools through the `rovo:mcp` module, and the *Origin Bug Lineage* Rovo agent uses the same three actions in Rovo chat. All three answer only about issues the signed-in user can open in Jira. The demo video shows a coding agent using all three before a ZooKeeper 3.8.9 release.

## 1. `origin-lookup`: where did one bug come from?

```
$ node ask-origin.mjs CORE-38
Connected to Atlassian MCP server. Tool: origin-lookup

> origin-lookup {"issueKey":"CORE-38"}

Bug CORE-38: fixed by 9dd41cd7 "ZOOKEEPER-5052: Fix stale thread write of primitive in JvmPauseMonitor"
Confirmed cause: e9adf6ee

Likely introduced by e9adf6ee "ZOOKEEPER-3037: Add JVMPauseMonitor"
  Norbert Kalmar, 2019-04-18. Evidence: high (100% of traced lines)
  Origin ticket: CORE-19
  Shipped in: 22 releases, most recent release-3.9.5, release-3.8.7, release-3.8.8
  Branches still missing the fix: branch-3.8

Suggestions from repository history, for a person to confirm. Releases and branches are worked out per candidate.
```

## 2. `origin-open-exposure`: which bugs in a project still need a backport?

```
$ node ask-origin.mjs --project CORE
Connected to Atlassian MCP server. Tool: origin-open-exposure

> origin-open-exposure {"projectKey":"CORE"}

Project CORE: 4 of 18 traced bugs still need a backport
  CORE-40  [Origin demo] ZOOKEEPER-4947: Stop the send loop after SASL authentication fails
    suggested cause b6708848, 49 releases, missing the fix on: branch-3.8
  CORE-39  [Origin demo] ZOOKEEPER-4946: Fix Login renewal thread not exiting on shutdown
    suggested cause a89d9b66, 34 releases, missing the fix on: branch-3.8
  CORE-38  [Origin demo] ZOOKEEPER-5052: Fix stale thread write of primitive in JvmPauseMonitor
    confirmed cause e9adf6ee, 22 releases, missing the fix on: branch-3.8
  CORE-23  [Origin demo] [LANG-1840] Fix NPE in MultilineRecursiveToStringStyle for null map entries (#1889)
    suggested cause 635e41ea, 20 releases, missing the fix on: release

Bugs whose suspected cause is still on a maintained branch without the fix (or a backport of it). Suggestions from repository history, for a person to review. Whether to backport is the team's decision.
```

The raw tool output (`--json`) for the same call, first entry shown:

```json
{
  "projectKey": "CORE",
  "tracedBugsChecked": 18,
  "bugsWithOpenExposure": 4,
  "bugs": [
    {
      "issueKey": "CORE-40",
      "summary": "[Origin demo] ZOOKEEPER-4947: Stop the send loop after SASL authentication fails",
      "causeStatus": "suggested",
      "cause": {
        "commit": "b67088488ed98f2d21dc374a5a67be622cd8e046",
        "title": "ZOOKEEPER-909. Extract NIO specific code from ClientCnxn"
      },
      "affectedReleases": 49,
      "branchesMissingTheFix": ["branch-3.8"]
    }
  ]
}
```

## 3. `origin-backport-plan`: how do we backport the fix?

A fix that applies cleanly, with the backport task a person created from the panel:

```
$ node ask-origin.mjs --plan PLAT-38
Connected to Atlassian MCP server. Tool: origin-backport-plan

> origin-backport-plan {"issueKey":"PLAT-38"}

Bug PLAT-38 in apache/zookeeper: fix 9dd41cd7 "ZOOKEEPER-5052: Fix stale thread write of primitive in JvmPauseMonitor"
Cause (confirmed): e9adf6ee "ZOOKEEPER-3037: Add JVMPauseMonitor"

  branch-3.8: The fix applies to branch-3.8 without a conflict (checked with the same three-way merge git cherry-pick does). Build and run the tests before merging.
    Backport task: PLAT-43
    $ git fetch origin
    $ git switch -c backport/PLAT-38-branch-3.8 origin/branch-3.8
    $ git cherry-pick -x 9dd41cd7d993f7004e87bc544c739218c7e24337

A plan, not a change: Origin writes nothing. Apply it on a local branch, build and run the tests; a person reviews and merges. The cause is a lead from repository history for a person to confirm.
```

A fix that conflicts:

```
$ node ask-origin.mjs --plan PLAT-40
Connected to Atlassian MCP server. Tool: origin-backport-plan

> origin-backport-plan {"issueKey":"PLAT-40"}

Bug PLAT-40 in apache/zookeeper: fix 92f10403 "ZOOKEEPER-4947: Stop the send loop after SASL authentication fails"
Cause (suggested): b6708848 "ZOOKEEPER-909. Extract NIO specific code from ClientCnxn"

  branch-3.8: The fix conflicts on branch-3.8 in 1 file: zookeeper-server/src/test/java/org/apache/zookeeper/test/SaslAuthRequiredMultiClientTest.java. A person needs to adapt it.
    Conflicted files: zookeeper-server/src/test/java/org/apache/zookeeper/test/SaslAuthRequiredMultiClientTest.java
    Backport task: none yet
    $ git fetch origin
    $ git switch -c backport/PLAT-40-branch-3.8 origin/branch-3.8
    $ git cherry-pick -x 92f104032d5a2f3938d6514ee46cccc07f9d522b

A plan, not a change: Origin writes nothing. Apply it on a local branch, build and run the tests; a person reviews and merges. The cause is a lead from repository history for a person to confirm.
```

## What this shows

- Any MCP client can ask Origin the same questions the issue panel answers, with the same evidence.
- A confirmed cause (CORE-38) is reported as confirmed; the others stay suggestions for a person to review.
- The project view is what a release manager needs before a patch release: the bugs whose fix is still missing from a maintained branch, sorted by how many branches and releases are affected.
- The backport plan tells an agent which fixes it can apply on its own (clean) and which to hand to a person (conflict, with the files), and it links the backport task if one exists.

To repeat it on your own site, follow [Use the MCP tool](../README.md#use-the-mcp-tool).
