# Origin privacy notice

Origin is a Forge app for Jira. This page explains what it stores and where.

## What Origin stores

All of it lives in Forge storage, which is hosted by Atlassian, on the site where Origin is installed.

- **Trace reports** that your own CI pipeline sends to the app's web trigger. Each report holds:
  - commit ids, titles, author names and dates
  - the Jira issue keys named in those commits
  - up to 12 short code lines per candidate commit, as evidence
  - release tag names and branch names
- **Decisions** made in the issue panel: which candidate was confirmed or rejected, when, and the Atlassian account ID of the person who made the decision.
- **The signing secret** that an admin generates on the admin page. It is stored with Forge's secret storage.

## What Origin does not do

- It does not send data outside Atlassian. The app declares no external network access.
- It does not upload your repository. The analysis runs in your own CI. Only the signed report above, with short evidence excerpts (at most 12 lines per candidate), is sent, and only to your site.
- It does not copy personal data to any system outside Atlassian. Account IDs stay in Forge storage on your site.

## What Origin writes to Jira, and when

Origin writes to Jira only when a user clicks a button in the panel, and it acts as that user:
- an issue link
- a comment
- Affects versions, plus any project versions it needs to create

## Removing data

Uninstalling Origin removes your access to its stored data. Afterwards, Atlassian's Forge rules for uninstalled apps decide how the data is retained and deleted.

## Contact

Open an issue at https://github.com/tasnimrh/origin/issues.
