/**
 * Decides which files and lines are worth tracing. Changes to tests, docs,
 * lockfiles, blank lines, comments and lone punctuation rarely carry the bug,
 * and blaming them is the main source of SZZ false positives.
 */

const TEST_PATH = [
  /(^|\/)(test|tests|__tests__|spec|specs|testing|testdata|test-data|fixtures?)\//i,
  /\.(test|spec)\.[a-z0-9]+$/i,
  /(^|\/)test_[^/]+\.py$/i,
  /_test\.(go|py|rb|c|cc|cpp)$/i,
  /Tests?\.(java|kt|cs|scala|groovy)$/,
];

const NON_CODE_PATH = [
  /\.(md|markdown|rst|txt|adoc|asciidoc|html?|css|svg|png|jpe?g|gif|ico|pdf|csv)$/i,
  /(^|\/)(CHANGES|CHANGELOG|NEWS|HISTORY|RELEASE[-_]NOTES|AUTHORS|CONTRIBUTORS|LICENSE|NOTICE|README)[^/]*$/i,
  /(^|\/)(package-lock\.json|yarn\.lock|pnpm-lock\.yaml|Gemfile\.lock|poetry\.lock|Cargo\.lock|go\.sum|composer\.lock)$/,
  /\.min\.(js|css)$/i,
];

export function isTestPath(path: string): boolean {
  return TEST_PATH.some((re) => re.test(path));
}

export function isNonCodePath(path: string): boolean {
  return NON_CODE_PATH.some((re) => re.test(path));
}

export function isTraceablePath(path: string): boolean {
  return !isTestPath(path) && !isNonCodePath(path);
}

const COMMENT_START = /^(\/\/|\/\*|\*\/|\*(\s|$)|#(?!include|define|if|else|endif|pragma|undef)|--\s|<!--|"""|'''|;;|%)/;
const PUNCTUATION_ONLY = /^[\s{}()[\];,]*$/;

/** True when a line carries logic rather than layout or commentary. */
export function isMeaningfulLine(text: string): boolean {
  const t = text.trim();
  if (t.length === 0) return false;
  if (PUNCTUATION_ONLY.test(t)) return false;
  if (COMMENT_START.test(t)) return false;
  return true;
}
