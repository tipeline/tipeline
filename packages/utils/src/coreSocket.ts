import fs from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';

// Where Core's node-ipc socket lives. Core, the CLI, Desktop and the Server all use this, so
// they can't disagree (see apps/docs/internals/node-ipc-14.md).
//
// Node-only, so it has its own entry point (@tipeline/utils/coreSocket): the main barrel also
// runs in Desktop's renderer.

/** node-ipc's id for Core, and the default appspace it prefixes to socket names. */
export const CORE_IPC_ID = 'tipeline_core';
const APPSPACE = 'app.';

/** Where node-ipc 12 kept the socket, before this folder existed. Read for one release only. */
export const LEGACY_CORE_SOCKET_PATH = '/tmp/app.tipeline_core';

/**
 * Longest socket path the OS accepts (sun_path, less its terminating zero): 104 bytes on macOS
 * and the BSDs, 108 on Linux.
 */
const MAX_SOCKET_PATH = process.platform === 'linux' ? 107 : 103;

/**
 * The folder for Core's socket, ending in a separator as node-ipc expects:
 * `TIPELINE_IPC_SOCKET_ROOT` when set (Docker, bare metal, tests), as given, else
 * `~/.tipeline/ipc/`, which only this user can enter. Not node-ipc's own default, which
 * depends on `$TMPDIR` / `$XDG_RUNTIME_DIR`: a login service doesn't get those, so Core and
 * Desktop could look in different places.
 */
export function coreSocketRoot(): string {
  const override = process.env.TIPELINE_IPC_SOCKET_ROOT;
  if (override) return override;
  // Pipe names can't hold a drive or backslashes; node-ipc turns this into \\.\pipe\tipeline-…
  if (process.platform === 'win32') return '/tipeline/';
  return path.join(homedir(), '.tipeline', 'ipc') + path.sep;
}

/** Core's socket (on Windows its named pipe), as node-ipc names it. */
export function coreSocketPath(): string {
  const socket = `${coreSocketRoot()}${APPSPACE}${CORE_IPC_ID}`;
  if (process.platform !== 'win32') return socket;
  return `\\\\.\\pipe\\${socket.replace(/^\//, '').replace(/\//g, '-')}`;
}

/**
 * What node-ipc 12 sent for an empty payload, and Core's handlers still expect: `{}` for
 * `null`, `undefined` and `''` (`false` and `0` go as they are). node-ipc 14 sends them
 * unchanged, so `status` with a `null` payload made Core's handler fail on
 * `message.correlationId` and the CLI waited forever. Every sender on either side goes
 * through this, and Core applies it to what it receives too.
 */
export function ipcPayload<T>(data: T): T | Record<string, never> {
  return !data && data !== false && data !== 0 ? {} : data;
}

// ---------------------------------------------------------------------------------------------
// One release of overlap with the old /tmp/ location (remove in the release after 0.5): an
// updated CLI or Desktop may meet a Core that still runs from before, and an older CLI may meet
// an updated Core. Neither may trust a /tmp/ path another user could have created.
// ---------------------------------------------------------------------------------------------

/** The old socket, when it is a socket file owned by this user (not a link, not someone else's). */
function ownLegacySocket(legacyPath: string): boolean {
  try {
    const stat = fs.lstatSync(legacyPath);
    return stat.isSocket() && stat.uid === process.getuid?.();
  } catch {
    return false;
  }
}

/**
 * The socket folder to connect to: the usual one, except when the new socket doesn't exist and
 * a Core from before 0.5 (node-ipc 12) is serving at the old path, under this user's name.
 */
export function connectableCoreSocketRoot(legacyPath = LEGACY_CORE_SOCKET_PATH): string {
  const root = coreSocketRoot();
  if (process.env.TIPELINE_IPC_SOCKET_ROOT || process.platform === 'win32') return root;
  if (fs.existsSync(coreSocketPath())) return root;
  return ownLegacySocket(legacyPath) ? path.dirname(legacyPath) + '/' : root;
}

/** The socket to connect to, as connectableCoreSocketRoot() decides. */
export function connectableCoreSocketPath(legacyPath = LEGACY_CORE_SOCKET_PATH): string {
  const root = connectableCoreSocketRoot(legacyPath);
  return root === coreSocketRoot() ? coreSocketPath() : legacyPath;
}

/**
 * Lets a CLI from before 0.5 find this Core: the old path becomes a link to the new socket.
 * Only made when that path is free, is an earlier link of ours, or is a leftover socket of this
 * user's. Other users still can't connect: they can't enter the new folder.
 */
export function linkLegacyCoreSocket(legacyPath = LEGACY_CORE_SOCKET_PATH): void {
  if (process.env.TIPELINE_IPC_SOCKET_ROOT || process.platform === 'win32') return;
  try {
    const stat = fs.lstatSync(legacyPath);
    const ours = stat.uid === process.getuid?.();
    if (!ours || !(stat.isSymbolicLink() || stat.isSocket())) return;
    fs.unlinkSync(legacyPath);
  } catch (error: any) {
    if (error?.code !== 'ENOENT') return;
  }
  try {
    fs.symlinkSync(coreSocketPath(), legacyPath);
  } catch {
    // Someone made it in between, or /tmp isn't writable: old CLIs just won't find Core.
  }
}

/** Removes the link from linkLegacyCoreSocket(), if it is still ours and still points here. */
export function unlinkLegacyCoreSocket(legacyPath = LEGACY_CORE_SOCKET_PATH): void {
  if (process.env.TIPELINE_IPC_SOCKET_ROOT || process.platform === 'win32') return;
  try {
    const stat = fs.lstatSync(legacyPath);
    if (!stat.isSymbolicLink() || stat.uid !== process.getuid?.()) return;
    if (fs.readlinkSync(legacyPath) === coreSocketPath()) fs.unlinkSync(legacyPath);
  } catch {
    // Already gone.
  }
}

/**
 * Creates the socket folder (only the owner can enter it) and checks the path fits. Core calls
 * it before serving; node-ipc then checks the folder's owner and mode itself.
 */
export function prepareCoreSocketRoot(): void {
  if (process.platform === 'win32') return;
  const socket = coreSocketPath();
  if (Buffer.byteLength(socket) > MAX_SOCKET_PATH) {
    throw new Error(
      `Core's socket path is too long for this system (${Buffer.byteLength(socket)} bytes, at most ` +
        `${MAX_SOCKET_PATH}): ${socket}. Set TIPELINE_IPC_SOCKET_ROOT to a shorter folder, ` +
        `for example /tmp/tipeline-${process.getuid?.() ?? 'user'}/.`
    );
  }
  fs.mkdirSync(coreSocketRoot(), { recursive: true, mode: 0o700 });
}
