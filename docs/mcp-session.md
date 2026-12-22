# A real session with Origin's MCP tools

Recorded on 21 December 2026 at 16:13 Toronto time, against the Jira Cloud site used for the demo (project `CORE`, loaded with **Load demo data**). The client is [`scripts/ask-origin.mjs`](../scripts/ask-origin.mjs), a minimal MCP client that connects to Atlassian's MCP server, signs in with OAuth and calls Origin's tools. Nothing below is edited except for line wrapping.

Origin exposes three read-only tools through the `rovo:mcp` module, and the *Origin Bug Lineage* Rovo agent uses the same three actions in Rovo chat. All three answer only about issues the signed-in user can open in Jira. This session was recorded before the third tool, `origin-backport-plan`, was added, so it shows the first two. The demo video shows a coding agent using all three.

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

## What this shows

- Any MCP client can ask Origin the same questions the issue panel answers, with the same evidence.
- A confirmed cause (CORE-38) is reported as confirmed; the others stay suggestions for a person to review.
- The project view is what a release manager needs before a patch release: the bugs whose fix is still missing from a maintained branch, sorted by how many branches and releases are affected.

To repeat it on your own site, follow [Use the MCP tool](../README.md#use-the-mcp-tool).
