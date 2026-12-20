/**
 * Extracts Jira issue keys from commit messages and PR titles.
 */

const KEY = /\b([A-Z][A-Z0-9_]{1,9})-(\d{1,7})\b/g;

/** Prefixes that look like issue keys but are standards, encodings or CVE ids. */
const NOT_PROJECTS = new Set([
  'CVE', 'CWE', 'GHSA', 'UTF', 'ISO', 'SHA', 'MD', 'RFC', 'HTTP', 'TLS', 'SSL', 'AES',
  'RSA', 'X', 'ECMA', 'IEEE', 'ANSI', 'WIN', 'PEP', 'JSR', 'JEP', 'KB', 'MS', 'CP', 'GPL', 'LGPL',
]);

export function extractIssueKeys(text: string, projects?: readonly string[]): string[] {
  const allowed = projects && projects.length > 0 ? new Set(projects.map((p) => p.toUpperCase())) : null;
  const found: string[] = [];
  for (const m of text.matchAll(KEY)) {
    const project = m[1]!;
    if (NOT_PROJECTS.has(project)) continue;
    if (allowed && !allowed.has(project)) continue;
    const key = `${project}-${m[2]}`;
    if (!found.includes(key)) found.push(key);
  }
  return found;
}
