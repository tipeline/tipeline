import fs from 'node:fs';
import path from 'node:path';
import decompress from '@xhmikosr/decompress';

export interface ArchiveFile {
  /** Relative path inside the archive, with `/` separators and no leading `./`. */
  path: string;
  data: Buffer;
  mode: number;
}

/**
 * Checks an entry path from an archive and returns it cleaned (`/` separators, no
 * leading `./`). Refuses anything that could land outside the folder it is extracted
 * to: absolute paths, drive letters, `..` segments and NUL bytes.
 */
export function safeEntryPath(entryPath: string): string {
  if (entryPath.includes('\0')) {
    throw new Error(`Unsafe archive: entry name contains a NUL byte: ${JSON.stringify(entryPath)}`);
  }
  const slashed = entryPath.replace(/\\/g, '/');
  if (slashed.startsWith('/') || /^[a-zA-Z]:/.test(slashed)) {
    throw new Error(`Unsafe archive: entry has an absolute path: ${entryPath}`);
  }
  const parts = slashed.split('/').filter((part) => part !== '' && part !== '.');
  if (parts.includes('..')) {
    throw new Error(`Unsafe archive: entry leaves the folder: ${entryPath}`);
  }
  return parts.join('/');
}

/**
 * Reads a zip or tar archive into memory without writing anything. Returns its files
 * only. A symlink or hardlink entry refuses the whole archive: Tipeline never needs
 * them, and they are how extraction escapes the target folder.
 */
export async function readArchive(archivePath: string): Promise<ArchiveFile[]> {
  const entries = await decompress(archivePath);
  const files: ArchiveFile[] = [];
  for (const entry of entries) {
    const entryPath = safeEntryPath(entry.path);
    if (entry.type === 'link' || entry.type === 'symlink') {
      throw new Error(`Unsafe archive: links are not allowed (${entry.path})`);
    }
    if (entry.type !== 'file' || entryPath === '') continue;
    files.push({ path: entryPath, data: entry.data, mode: entry.mode });
  }
  return files;
}

function isInside(root: string, target: string): boolean {
  const rel = path.relative(root, target);
  return rel === '' || (!rel.startsWith(`..${path.sep}`) && rel !== '..' && !path.isAbsolute(rel));
}

/**
 * Extracts a zip or tar archive into `destination`. Every entry is checked before
 * anything is written, and each file is written by us (never by the archive library),
 * so a crafted archive cannot write outside `destination`: no absolute paths, no `..`,
 * no links, and no writing through a symlink that already sits in `destination`.
 */
export async function extractArchive(archivePath: string, destination: string): Promise<string[]> {
  const files = await readArchive(archivePath);

  fs.mkdirSync(destination, { recursive: true });
  const root = fs.realpathSync(destination);

  const written: string[] = [];
  for (const file of files) {
    const target = path.join(root, ...file.path.split('/'));
    const parent = path.dirname(target);
    // Folders may already exist in `destination`: follow any symlinks among them and
    // check the real place before creating anything below it.
    let existing = parent;
    while (!fs.existsSync(existing)) existing = path.dirname(existing);
    if (!isInside(root, fs.realpathSync(existing))) {
      throw new Error(`Unsafe archive: ${file.path} would be written outside ${destination}`);
    }
    fs.mkdirSync(parent, { recursive: true });
    // Replace an existing symlink instead of writing through it.
    try {
      if (fs.lstatSync(target).isSymbolicLink()) fs.unlinkSync(target);
    } catch (e: any) {
      if (e.code !== 'ENOENT') throw e;
    }
    // Keep only the executable bit: no setuid/setgid, nothing group/world-writable.
    const mode = file.mode & 0o111 ? 0o755 : 0o644;
    fs.writeFileSync(target, file.data, { mode });
    written.push(file.path);
  }
  return written;
}
