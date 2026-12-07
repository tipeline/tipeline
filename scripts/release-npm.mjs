#!/usr/bin/env node
// Releases the npm packages in one go, following RELEASING.md "By hand" (no Desktop installers).
//
//   npm run release:npm -- 0.1.2
//
// `main` only takes pull requests (signed commits, no direct pushes), so this goes through one:
// 1. Branch release/v<version> off dev, set the version, commit "chore: release <version>"
// 2. Build, push the branch, open a pull request into main and merge it (a merge commit)
// 3. Tag the merge commit v<version>, push the tag, publish to npm
// 4. Bring dev up to main, push dev, delete the release branch
//
// Needs the GitHub CLI, logged in (`gh auth login`). Stops at the first failing step.
// Publishing can be rerun on its own with `npm run publish:npm`.
import { execFileSync, spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { workspaceManifests } from './set-version.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const version = process.argv[2];
const branch = `release/v${version}`;

function run(command, args) {
  console.log(`\n> ${command} ${args.join(' ')}`);
  execFileSync(command, args, { cwd: root, stdio: 'inherit' });
}

function output(command, args) {
  return execFileSync(command, args, { cwd: root, encoding: 'utf-8' }).trim();
}

function succeeds(command, args) {
  return spawnSync(command, args, { cwd: root, stdio: 'ignore' }).status === 0;
}

function fail(message) {
  console.error(message);
  process.exit(1);
}

if (!version || !/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(version)) {
  fail('Usage: npm run release:npm -- <version>   (e.g. 0.1.2)');
}
if (!succeeds('gh', ['auth', 'status'])) fail('Needs the GitHub CLI, logged in: gh auth login');
if (output('git', ['status', '--porcelain']))
  fail('The working tree has changes. Commit or discard them first.');
if (output('git', ['branch', '--show-current']) !== 'dev') fail('Run this from the dev branch.');
if (output('git', ['tag', '-l', `v${version}`])) fail(`Tag v${version} already exists.`);
if (output('git', ['ls-remote', '--tags', 'origin', `v${version}`]))
  fail(`Tag v${version} already exists on GitHub.`);
if (output('git', ['ls-remote', '--heads', 'origin', branch])) {
  fail(`${branch} already exists on GitHub. Finish or delete it first.`);
}

// 1. Release branch with the version commit (only the files set-version touches)
run('git', ['pull', '--ff-only', 'origin', 'dev']);
run('git', ['switch', '-c', branch]);
run('npm', ['run', 'version:set', '--', version]);
const versionFiles = [
  'package-lock.json',
  ...workspaceManifests(root).map((file) => path.relative(root, file)),
];
run('git', ['add', '--', ...versionFiles]);
run('git', ['commit', '-m', `chore: release ${version}`]);

// 2. Build first so a broken build never reaches main, then merge it in through a pull request
run('npm', ['run', 'build']);
run('git', ['push', '-u', 'origin', branch]);
run('gh', [
  'pr',
  'create',
  '--base',
  'main',
  '--head',
  branch,
  '--title',
  `Release ${version}`,
  '--body',
  `Merges dev into main with the version set to ${version}. Opened by \`npm run release:npm\`.`,
]);
// A regular merge (not a squash) keeps dev and main sharing history. GitHub signs the merge commit.
// Right after the push GitHub may still be working out whether the PR can merge, so try a few times.
const mergeArgs = [
  'pr',
  'merge',
  branch,
  '--merge',
  '--subject',
  `Merge dev into main (release ${version})`,
];
for (let attempt = 1; ; attempt++) {
  console.log(`\n> gh ${mergeArgs.join(' ')}`);
  if (spawnSync('gh', mergeArgs, { cwd: root, stdio: 'inherit' }).status === 0) break;
  if (attempt === 5) {
    fail(
      `Couldn't merge the pull request. Merge it on GitHub, then tag main v${version}, push the tag, run npm run publish:npm and bring dev up to main.`
    );
  }
  spawnSync('sleep', ['5']);
}

// 3. Tag what landed on main: the Release workflow only runs on a commit tagged with its own version
run('git', ['fetch', 'origin', 'main']);
run('git', ['switch', 'main']);
run('git', ['merge', '--ff-only', 'origin/main']);
if (!succeeds('git', ['merge-base', '--is-ancestor', branch, 'main'])) {
  fail(`main doesn't contain ${branch}. Check the pull request on GitHub.`);
}
// With a message so a signed tag (tag.gpgsign) doesn't stop for an editor
run('git', ['tag', '-m', `Release ${version}`, `v${version}`]);
run('git', ['push', 'origin', `v${version}`]);
run('npm', ['run', 'publish:npm']);

// 4. main → dev, and clean up the release branch
run('git', ['switch', 'dev']);
if (!succeeds('git', ['merge', '--ff-only', 'main'])) {
  run('git', ['merge', '--no-ff', 'main', '-m', 'Merge main into dev']);
}
run('git', ['push', 'origin', 'dev']);
run('git', ['branch', '-D', branch]);
run('git', ['push', 'origin', '--delete', branch]);

console.log(`\nReleased ${version} to npm. Check the draft release on GitHub if there is one.`);
