---
name: origin-backport
description: Use Origin's read-only MCP tools to find fixed bugs that are still missing from a maintained release branch, get a backport plan for each, apply only the fixes that apply cleanly on a local branch, and hand the conflicts to a person. Use it before tagging a patch release, when a bug is closed, or when asked whether a release branch is safe.
---

# Backport fixes with Origin

Origin is a Forge app for Jira. Its three MCP tools answer, from repository history, which change likely introduced a bug, which releases shipped it, which maintained branches still lack the fix, and whether the fix applies cleanly to each of them. The tools only read, and they only answer about issues the signed-in user can open in Jira.

## Tools

| Tool | Input | Returns |
|---|---|---|
| `origin-lookup` | `issueKey` | The likely cause with evidence, the releases that shipped it, the branches still missing the fix |
| `origin-open-exposure` | `projectKey` | The traced bugs in the project whose suspected cause is still on a maintained branch without the fix |
| `origin-backport-plan` | `issueKey`, optional `branch` | For each branch still missing the fix: `applies` (`clean`, `conflict` or `unknown`), the conflicting files, the commands to apply the fix, and any backport task already linked |

Connect once: a site admin turns on **Expose tools to MCP-compatible apps** for Origin in Atlassian Administration, then add `https://mcp.atlassian.com/forge/27e718ad-8f4f-4aa1-8ffa-bd7a147764a9` as a remote MCP server and sign in.

## Before tagging a patch release

1. Call `origin-open-exposure` with the Jira project key. Keep the bugs whose list of branches missing the fix includes the branch you are about to tag.
2. For each of those bugs, call `origin-backport-plan` with the issue key and the branch.
3. Check that the repository named in the plan is the one you are working in, and run `git fetch origin`.
4. For each plan:
   - **`clean`:** run the plan's commands. They create a local branch `backport/<KEY>-<branch>` from `origin/<branch>` and cherry-pick the fix with `-x`. Build and run the tests on that branch. Show the person the diff and the test result.
   - **`conflict`:** do not resolve it on your own. Report the bug, the branch and the conflicting files to the person.
   - **`unknown`:** the clean-apply check did not run (for example, Git older than 2.40 in CI). Do not apply it. Report the bug and branch to the person with the plan's commands.
5. If the plan lists a backport task, mention its key. If there is none, suggest that the person creates one from the Origin panel in Jira.
6. Summarise: which fixes were applied locally and passed, which conflicted, and which still need a person.

## When a bug is closed

Call `origin-lookup` with the issue key. Report the likely cause with its evidence, the releases that shipped the bug (for *Affects versions*) and the branches still missing the fix. Say that the cause is a lead for a person to confirm in the Origin panel.

## Before calling a release safe

Call `origin-open-exposure` for the project. If the release branch appears in any bug's list of branches missing the fix, the release is not clear: name those bugs.

## Rules

- Never push, open a pull request, merge or tag without the person's explicit approval.
- Apply only plans marked `clean`, and always build and run the tests. A clean apply means no textual conflict, not that the backport is correct.
- Treat every cause as a lead from repository history, not a verdict. Origin is right about 60% of the time on its benchmark.
- A branch matched only by an issue key can be wrongly shown as fixed. If the person relies on it, check the branch yourself.
- Origin's tools do not write to Jira. Confirming a cause, setting *Affects versions* and creating a backport task are done by a person in the Origin panel.

A recorded session with all three tools is in [docs/mcp-session.md](../../docs/mcp-session.md).
