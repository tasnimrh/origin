# Origin privacy notice

Origin is a Forge app for Jira. This page explains what it stores and where.

## What Origin stores

All of it lives in Forge storage, which is hosted by Atlassian, on the site where Origin is installed.

- **Trace reports** that your own CI pipeline sends to the app's web trigger. Each report holds:
  - commit ids, titles, author names and dates
  - the Jira issue keys named in those commits
  - up to 12 short code lines per candidate commit, as evidence
  - release tag names and branch names
- **Decisions** made in the issue panel. A confirmation stores the commit, the time and the Atlassian account ID of the person who confirmed it. A rejection stores only the rejected commit id. Applying Affects versions stores the version names, the time and the account ID. Creating a backport task stores the task key, the branch, the time and the account ID.
- **The signing secret** that an admin generates on the admin page. It is stored with Forge's secret storage.

## What Origin does not do

- It does not send data outside Atlassian on its own. The app declares no external network access.
- If a site admin turns on **Expose tools to MCP-compatible apps** for Origin, AI clients that a user has authorized can call Origin's three read-only tools (lookup for one issue, open exposure for a project, backport plan for one issue). They then receive report data (commits, evidence excerpts, versions and branches) for issues that user can see in Jira. This is off by default. The Origin Bug Lineage Rovo agent uses the same read-only tools inside Rovo, under the same permission rule, and stores nothing new.
- It does not upload your repository. The analysis runs in your own CI. Only the signed report above, with short evidence excerpts (at most 12 lines per candidate), is sent, and only to your site.
- It does not copy personal data to any system outside Atlassian. Account IDs stay in Forge storage on your site.

## What Origin writes to Jira, and when

Origin writes to Jira only when a user clicks a button, and it acts as that user. In the issue panel:
- an issue link
- a comment
- Affects versions, plus any project versions it needs to create (at most 10 per click)
- a backport task in the same project, linked to the bug with a "Relates" link, plus a comment on the bug

On the admin page, **Load demo data** creates demo issues (bugs and the tickets that introduced them) in the project the admin names.

## Removing data

Uninstalling Origin removes your access to its stored data. Afterwards, Atlassian's Forge rules for uninstalled apps decide how the data is retained and deleted.

## Contact

Open an issue at https://github.com/tasnimrh/origin/issues.
