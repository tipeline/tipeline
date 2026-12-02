import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import * as tar from 'tar';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { extractArchive, readArchive, safeEntryPath } from '@utils/safeArchive';

interface ZipEntry {
  name: string;
  data?: string;
  /** Full Unix mode, e.g. 0o100644 for a file, 0o120777 for a symlink (data = target). */
  mode?: number;
}

/**
 * Writes a stored (uncompressed) zip by hand. Archive libraries clean names like
 * `../x`, so they cannot build the hostile archives these tests need.
 */
function writeZip(file: string, entries: ZipEntry[]) {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.name, 'utf8');
    const data = Buffer.from(entry.data ?? '', 'utf8');
    const crc = zlib.crc32(data);
    const mode = entry.mode ?? (entry.name.endsWith('/') ? 0o040755 : 0o100644);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(10, 4);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    locals.push(local, name, data);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE((3 << 8) | 20, 4); // made by Unix, so the mode below is read
    central.writeUInt16LE(10, 6);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE((mode << 16) >>> 0, 38);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, name);

    offset += local.length + name.length + data.length;
  }
  const centralSize = centrals.reduce((n, b) => n + b.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralSize, 12);
  end.writeUInt32LE(offset, 16);
  fs.writeFileSync(file, Buffer.concat([...locals, ...centrals, end]));
}

let tmp: string;
let dest: string;
let outside: string;
let zip: string;

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tipeline-safe-archive-'));
  dest = path.join(tmp, 'dest');
  outside = path.join(tmp, 'outside');
  fs.mkdirSync(outside);
  zip = path.join(tmp, 'test.zip');
});

afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

const outsideFiles = () => fs.readdirSync(outside);

describe('safeEntryPath', () => {
  it('cleans ./ and backslashes', () => {
    expect(safeEntryPath('./a/./b.txt')).toBe('a/b.txt');
    expect(safeEntryPath('a\\b.txt')).toBe('a/b.txt');
  });

  it.each(['../x', 'a/../../x', '/etc/passwd', 'C:/x', 'C:\\x', '..\\x', 'a\0b'])(
    'refuses %j',
    (name) => {
      expect(() => safeEntryPath(name)).toThrow(/Unsafe archive/);
    }
  );
});

describe('extractArchive', () => {
  it('extracts files and nested folders, keeping only the executable bit', async () => {
    writeZip(zip, [
      { name: 'package.json', data: '{"name":"p"}' },
      { name: 'lib/' },
      { name: 'lib/index.js', data: 'export default 1;' },
      { name: 'bin/run', data: '#!/bin/sh', mode: 0o104777 }, // setuid + world-writable
    ]);

    const written = await extractArchive(zip, dest);

    expect(written.sort()).toEqual(['bin/run', 'lib/index.js', 'package.json']);
    expect(fs.readFileSync(path.join(dest, 'lib/index.js'), 'utf8')).toBe('export default 1;');
    if (process.platform !== 'win32') {
      expect(fs.statSync(path.join(dest, 'bin/run')).mode & 0o7777).toBe(0o755);
      expect(fs.statSync(path.join(dest, 'package.json')).mode & 0o7777).toBe(0o644);
    }
  });

  it('refuses a ../ entry (Zip Slip) and writes nothing outside', async () => {
    writeZip(zip, [
      { name: 'ok.txt', data: 'fine' },
      { name: '../outside/evil.txt', data: 'pwned' },
    ]);
    await expect(extractArchive(zip, dest)).rejects.toThrow(/Unsafe archive|invalid relative path|absolute path/);
    expect(outsideFiles()).toEqual([]);
    // Every entry is checked before anything is written.
    expect(fs.existsSync(path.join(dest, 'ok.txt'))).toBe(false);
  });

  it('refuses an absolute entry path', async () => {
    const target = path.join(outside, 'abs.txt');
    writeZip(zip, [{ name: target, data: 'pwned' }]);
    await expect(extractArchive(zip, dest)).rejects.toThrow(/Unsafe archive|invalid relative path|absolute path/);
    expect(outsideFiles()).toEqual([]);
  });

  it.skipIf(process.platform === 'win32')('refuses a symlink entry', async () => {
    writeZip(zip, [{ name: 'link', data: outside, mode: 0o120777 }]);
    await expect(extractArchive(zip, dest)).rejects.toThrow(/links are not allowed/);
    expect(fs.existsSync(path.join(dest, 'link'))).toBe(false);
  });

  it.skipIf(process.platform === 'win32')(
    'refuses a symlink chain followed by a file written through it (GHSA-hrh2-vp3x-79xf)',
    async () => {
      writeZip(zip, [
        { name: 'a', data: '.', mode: 0o120777 },
        { name: 'b', data: 'a/../../outside', mode: 0o120777 },
        { name: 'b/evil.txt', data: 'pwned' },
      ]);
      await expect(extractArchive(zip, dest)).rejects.toThrow(/Unsafe archive/);
      expect(outsideFiles()).toEqual([]);
    }
  );

  it.skipIf(process.platform === 'win32')(
    'refuses a same-name symlink then file pair (GHSA-7pqw-9j4j-h8q3)',
    async () => {
      writeZip(zip, [
        { name: 'x', data: path.join(outside, 'evil.txt'), mode: 0o120777 },
        { name: 'x', data: 'pwned' },
      ]);
      await expect(extractArchive(zip, dest)).rejects.toThrow(/Unsafe archive/);
      expect(outsideFiles()).toEqual([]);
    }
  );

  it.skipIf(process.platform === 'win32')(
    'will not write through a folder symlink already in the destination',
    async () => {
      fs.mkdirSync(dest);
      fs.symlinkSync(outside, path.join(dest, 'out'));
      writeZip(zip, [{ name: 'out/evil.txt', data: 'pwned' }]);
      await expect(extractArchive(zip, dest)).rejects.toThrow(/outside/);
      expect(outsideFiles()).toEqual([]);
    }
  );

  it.skipIf(process.platform === 'win32')(
    'will not create folders through a folder symlink already in the destination',
    async () => {
      fs.mkdirSync(dest);
      fs.symlinkSync(outside, path.join(dest, 'out'));
      writeZip(zip, [{ name: 'out/new/deep/evil.txt', data: 'pwned' }]);
      await expect(extractArchive(zip, dest)).rejects.toThrow(/outside/);
      expect(outsideFiles()).toEqual([]);
    }
  );

  it.skipIf(process.platform === 'win32')(
    'replaces a file symlink already in the destination instead of writing through it',
    async () => {
      const victim = path.join(outside, 'victim.txt');
      fs.writeFileSync(victim, 'original');
      fs.mkdirSync(dest);
      fs.symlinkSync(victim, path.join(dest, 'config.txt'));
      writeZip(zip, [{ name: 'config.txt', data: 'new' }]);

      await extractArchive(zip, dest);

      expect(fs.readFileSync(victim, 'utf8')).toBe('original');
      expect(fs.lstatSync(path.join(dest, 'config.txt')).isSymbolicLink()).toBe(false);
      expect(fs.readFileSync(path.join(dest, 'config.txt'), 'utf8')).toBe('new');
    }
  );

  it('extracts a .tar.gz too', async () => {
    const src = path.join(tmp, 'src');
    fs.mkdirSync(path.join(src, 'sub'), { recursive: true });
    fs.writeFileSync(path.join(src, 'sub', 'a.txt'), 'A');
    const tgz = path.join(tmp, 'test.tar.gz');
    await tar.create({ gzip: true, file: tgz, cwd: src }, ['sub']);

    await extractArchive(tgz, dest);

    expect(fs.readFileSync(path.join(dest, 'sub', 'a.txt'), 'utf8')).toBe('A');
  });
});

describe('readArchive', () => {
  it('returns files only, with cleaned paths, and writes nothing', async () => {
    writeZip(zip, [
      { name: './manifest.json', data: '{}' },
      { name: 'workflows/' },
      { name: 'workflows/a.yaml', data: 'name: a' },
    ]);
    const files = await readArchive(zip);
    expect(files.map((f) => f.path).sort()).toEqual(['manifest.json', 'workflows/a.yaml']);
    expect(files.find((f) => f.path === 'manifest.json')!.data.toString()).toBe('{}');
    expect(fs.existsSync(dest)).toBe(false);
  });

  it.skipIf(process.platform === 'win32')('refuses an archive with a link', async () => {
    writeZip(zip, [
      { name: 'manifest.json', data: '{}' },
      { name: 'link', data: '/etc/passwd', mode: 0o120777 },
    ]);
    await expect(readArchive(zip)).rejects.toThrow(/links are not allowed/);
  });

  it('refuses a ../ entry', async () => {
    writeZip(zip, [{ name: '../evil.txt', data: 'x' }]);
    await expect(readArchive(zip)).rejects.toThrow(/Unsafe archive|invalid relative path|absolute path/);
  });
});
