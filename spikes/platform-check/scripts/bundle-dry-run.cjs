#!/usr/bin/env node
// Builds an app's function bundle with the Forge CLI's own webpack settings,
// without deploying and without being logged in. Catches type errors and
// unresolved imports early, and reports how large the bundle is.
//
//   node scripts/bundle-dry-run.cjs combined
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const appDir = process.argv[2];
if (!appDir) {
  console.error('usage: bundle-dry-run.cjs <app dir>');
  process.exit(2);
}

const globalRoot = execFileSync('npm', ['root', '-g'], { encoding: 'utf8' }).trim();
const cliModules = path.join(globalRoot, '@forge/cli/node_modules');
const { getCommonWebpackConfig } = require(path.join(cliModules, '@forge/bundler/out/config/common'));
const webpack = require(path.join(cliModules, 'webpack'));

process.chdir(path.resolve(appDir));
const config = getCommonWebpackConfig({
  entryPoints: [{ name: 'index', path: 'src/index.ts' }],
  appDirectory: process.cwd(),
});
// Mirrors NodeBundler.getConfigs in @forge/bundler.
config.target = 'node18';
config.output.filename = '[name].cjs';
config.name = 'node-runtime';
config.module.rules.push({ test: /\.m?js$/, resolve: { fullySpecified: false } });

const started = Date.now();
webpack(config, (error, stats) => {
  if (error) {
    console.error(error);
    process.exit(1);
  }
  const info = stats.toJson({ all: false, errors: true, warnings: true, assets: true });
  const assets = (info.assets ?? []).map((a) => ({ name: a.name, bytes: a.size }));
  const out = {
    app: appDir,
    ok: !stats.hasErrors(),
    seconds: Math.round((Date.now() - started) / 100) / 10,
    assets,
    errors: (info.errors ?? []).map((e) => `${e.moduleName ?? ''} ${e.message}`.trim().slice(0, 600)),
    warnings: (info.warnings ?? []).map((w) => `${w.moduleName ?? ''} ${w.message}`.trim().slice(0, 300)),
    outputDir: config.output.path,
  };
  console.log(JSON.stringify(out, null, 2));
  if (process.argv.includes('--clean')) fs.rmSync(config.output.path, { recursive: true, force: true });
  process.exit(out.ok ? 0 : 1);
});
