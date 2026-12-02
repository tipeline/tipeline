import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
// @ts-expect-error plain .mjs build script, no types
import { findMissingPackages } from '../scripts/checkStagedCore.mjs';

let root = '';
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

const write = (rel: string, content: string) => {
  const file = path.join(root, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
};
const pkg = (rel: string, dependencies: Record<string, string> = {}, extra = {}) =>
  write(`${rel}/package.json`, JSON.stringify({ name: path.basename(rel), dependencies, ...extra }));

describe('findMissingPackages', () => {
  it('finds a package Core imports that was not staged (0.1.6: tar)', () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'staged-core-'));
    write('dist/action/compression.js', "import { create } from 'tar';\nimport fs from 'node:fs';\n");
    expect(findMissingPackages(root)).toEqual([{ name: 'tar', neededBy: 'dist/action/compression.js' }]);
    pkg('node_modules/tar');
    expect(findMissingPackages(root)).toEqual([]);
  });

  it('reads dynamic imports, requires and scoped names, and ignores commented-out ones', () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'staged-core-'));
    write(
      'dist/index.js',
      [
        '// require(\'mysql\');',
        '/* import x from "tedious"; */',
        "const pdf = await import('pdfjs-dist/legacy/build/pdf.mjs');",
        "const s = require('@scope/pkg/sub');",
        "export { x } from './local.js';",
      ].join('\n')
    );
    expect(findMissingPackages(root).map((m: { name: string }) => m.name).sort()).toEqual(['@scope/pkg', 'pdfjs-dist']);
  });

  it('follows the dependencies of staged packages, nested or hoisted, skipping optional ones', () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'staged-core-'));
    write('dist/index.js', "import 'a';\n");
    pkg('node_modules/a', { b: '1', c: '1', d: '1' }, { optionalDependencies: { d: '1' } });
    pkg('node_modules/a/node_modules/b');
    expect(findMissingPackages(root)).toEqual([{ name: 'c', neededBy: 'node_modules/a' }]);
    pkg('node_modules/c');
    expect(findMissingPackages(root)).toEqual([]);
  });
});
