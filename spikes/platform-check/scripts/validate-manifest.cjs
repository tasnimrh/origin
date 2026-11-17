#!/usr/bin/env node
// Runs the Forge CLI's own manifest validators without talking to Atlassian,
// so a manifest can be checked before anyone is logged in.
//
//   node scripts/validate-manifest.cjs combined manifests/a1-no-compatibility.yml
const { execFileSync } = require('node:child_process');
const path = require('node:path');

const [appDir, manifestFile = 'manifest.yml'] = process.argv.slice(2);
if (!appDir) {
  console.error('usage: validate-manifest.cjs <app dir> [manifest file]');
  process.exit(2);
}

const globalRoot = execFileSync('npm', ['root', '-g'], { encoding: 'utf8' }).trim();
const { validate } = require(path.join(globalRoot, '@forge/cli/node_modules/@forge/manifest'));

process.chdir(path.resolve(appDir));
validate(false, manifestFile).then((result) => {
  const issues = (result.errors ?? []).map((e) => ({ level: e.level, line: e.line, message: e.message }));
  console.log(JSON.stringify({ app: appDir, manifest: manifestFile, success: result.success, issues }, null, 2));
  process.exit(result.success ? 0 : 1);
});
