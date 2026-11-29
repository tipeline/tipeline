#!/usr/bin/env node
// Releases the npm packages in one go, following RELEASING.md "By hand" (no Desktop installers).
//
//   npm run release:npm -- 0.1.2
//
// 1. Merge dev into main and switch to main
// 2. Set the version, commit "chore: release <version>", tag v<version>
// 3. Build, push main + the tag, publish to npm
// 4. Merge main back into dev and push dev
//
// Stops at the first failing step. Publishing can be rerun on its own with `npm run publish:npm`.
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { workspaceManifests } from './set-version.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const version = process.argv[2];

function run(command, args) {
  console.log(`\n> ${command} ${args.join(' ')}`);
  execFileSync(command, args, { cwd: root, stdio: 'inherit' });
}

function output(command, args) {
  return execFileSync(command, args, { cwd: root, encoding: 'utf-8' }).trim();
}

function fail(message) {
  console.error(message);
  process.exit(1);
}

if (!version || !/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(version)) {
  fail('Usage: npm run release:npm -- <version>   (e.g. 0.1.2)');
}
if (output('git', ['status', '--porcelain'])) fail('The working tree has changes. Commit or discard them first.');
if (output('git', ['branch', '--show-current']) !== 'dev') fail('Run this from the dev branch.');
if (output('git', ['tag', '-l', `v${version}`])) fail(`Tag v${version} already exists.`);

// 1. dev → main
run('git', ['pull', '--ff-only', 'origin', 'dev']);
run('git', ['checkout', 'main']);
run('git', ['pull', '--ff-only', 'origin', 'main']);
run('git', ['merge', '--no-ff', 'dev', '-m', 'Merge dev into main']);

// 2. Version commit + tag (only the files set-version touches)
run('npm', ['run', 'version:set', '--', version]);
const versionFiles = [
  'package-lock.json',
  ...workspaceManifests(root).map((file) => path.relative(root, file)),
];
run('git', ['add', '--', ...versionFiles]);
run('git', ['commit', '-m', `chore: release ${version}`]);
run('git', ['tag', `v${version}`]);

// 3. Build first so a broken build never gets pushed, then push and publish
run('npm', ['run', 'build']);
run('git', ['push', 'origin', 'main', `v${version}`]);
run('npm', ['run', 'publish:npm']);

// 4. main → dev
run('git', ['checkout', 'dev']);
run('git', ['merge', '--no-ff', 'main', '-m', 'Merge main into dev']);
run('git', ['push', 'origin', 'dev']);

console.log(`\nReleased ${version} to npm. Check the draft release on GitHub if there is one.`);
