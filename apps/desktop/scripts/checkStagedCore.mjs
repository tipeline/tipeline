// Finds packages the staged Core can't load: one its dist/ code imports, or one a staged
// package depends on, that isn't reachable from where it's asked for inside the staged
// copy. A missing package only shows when the installed app's Core fails to start or a step
// fails to load (0.1.6 shipped without tar), so stage-core refuses to finish when any is missing.
import fs from 'node:fs';
import path from 'node:path';
import { builtinModules } from 'node:module';

const BUILTINS = new Set(builtinModules.flatMap((name) => [name, `node:${name}`]));
// import x from 'a', import 'a', import('a'), require('a'), export ... from 'a'
const SPECIFIER = /(?:\bfrom\s*|\bimport\s*\(\s*|\brequire\s*\(\s*|^\s*import\s*)['"]([^'"\s]+)['"]/gm;

const packageName = (specifier) =>
  specifier.startsWith('@') ? specifier.split('/').slice(0, 2).join('/') : specifier.split('/')[0];

/** Node's lookup: node_modules/<name> in this folder or any parent, up to the staged root. */
function reachable(root, name, fromDir) {
  for (let dir = fromDir; ; dir = path.dirname(dir)) {
    if (fs.existsSync(path.join(dir, 'node_modules', name, 'package.json'))) return true;
    if (dir === root || !dir.startsWith(root)) return false;
  }
}

function jsFiles(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) jsFiles(full, out);
    else if (/\.(m?js|cjs)$/.test(entry.name)) out.push(full);
  }
  return out;
}

function packageDirs(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
    const full = path.join(dir, entry.name);
    if (entry.name.startsWith('@')) packageDirs(full, out);
    else if (fs.existsSync(path.join(full, 'package.json'))) {
      out.push(full);
      packageDirs(path.join(full, 'node_modules'), out);
    }
  }
  return out;
}

/** `[{ name, neededBy }]` for every package the staged Core at `root` can't reach. */
export function findMissingPackages(root) {
  root = path.resolve(root);
  const missing = new Map();

  for (const file of jsFiles(path.join(root, 'dist'))) {
    // Commented-out code (e.g. a knex note about require('mysql')) isn't loaded.
    const code = fs
      .readFileSync(file, 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/^\s*\/\/.*$/gm, '');
    for (const [, specifier] of code.matchAll(SPECIFIER)) {
      if (specifier.startsWith('.') || specifier.startsWith('/')) continue;
      if (BUILTINS.has(specifier) || BUILTINS.has(specifier.split('/')[0])) continue;
      const name = packageName(specifier);
      if (!missing.has(name) && !reachable(root, name, path.dirname(file))) {
        missing.set(name, path.relative(root, file));
      }
    }
  }

  for (const dir of packageDirs(path.join(root, 'node_modules'))) {
    let manifest;
    try {
      manifest = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
    } catch {
      continue;
    }
    const optional = new Set(Object.keys(manifest.optionalDependencies ?? {}));
    for (const name of Object.keys(manifest.dependencies ?? {})) {
      if (optional.has(name) || missing.has(name)) continue;
      if (!reachable(root, name, dir)) missing.set(name, path.relative(root, dir));
    }
  }

  return [...missing].map(([name, neededBy]) => ({ name, neededBy }));
}
