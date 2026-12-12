import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import {
  connectableCoreSocketPath,
  connectableCoreSocketRoot,
  coreSocketPath,
  coreSocketRoot,
  ipcPayload,
  linkLegacyCoreSocket,
  prepareCoreSocketRoot,
  unlinkLegacyCoreSocket,
} from '../src/coreSocket';

// Where Core's socket lives (apps/docs/internals/node-ipc-14.md, decision 1). HOME points at a
// temporary folder, so the real ~/.tipeline is never touched.

const posix = process.platform !== 'win32';
let home: string;

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'tl-home-'));
  vi.stubEnv('HOME', home);
  vi.stubEnv('TIPELINE_IPC_SOCKET_ROOT', '');
});

afterEach(() => {
  vi.unstubAllEnvs();
  fs.rmSync(home, { recursive: true, force: true });
});

describe.runIf(posix)('Core socket location', () => {
  it('is ~/.tipeline/ipc/ by default', () => {
    expect(coreSocketRoot()).toBe(path.join(home, '.tipeline', 'ipc') + path.sep);
    expect(coreSocketPath()).toBe(path.join(home, '.tipeline', 'ipc', 'app.tipeline_core'));
  });

  it('follows TIPELINE_IPC_SOCKET_ROOT exactly as given', () => {
    vi.stubEnv('TIPELINE_IPC_SOCKET_ROOT', '/tmp/tipeline/');
    expect(coreSocketRoot()).toBe('/tmp/tipeline/');
    expect(coreSocketPath()).toBe('/tmp/tipeline/app.tipeline_core');
  });

  it('creates the folder so only its owner can enter it', () => {
    prepareCoreSocketRoot();
    const stat = fs.statSync(coreSocketRoot());
    expect(stat.isDirectory()).toBe(true);
    expect(stat.mode & 0o777).toBe(0o700);
  });

  it('leaves an existing folder in place', () => {
    prepareCoreSocketRoot();
    fs.writeFileSync(path.join(coreSocketRoot(), 'keep'), 'x');
    prepareCoreSocketRoot();
    expect(fs.existsSync(path.join(coreSocketRoot(), 'keep'))).toBe(true);
  });

  it('refuses a socket path the system would reject, and says what to do', () => {
    vi.stubEnv('TIPELINE_IPC_SOCKET_ROOT', `${home}/${'x'.repeat(120)}/`);
    expect(() => prepareCoreSocketRoot()).toThrow(/too long.*TIPELINE_IPC_SOCKET_ROOT/);
  });
});

describe('ipcPayload', () => {
  it("sends {} for what node-ipc 12 turned into {}, and everything else as it is", () => {
    expect(ipcPayload(null)).toEqual({});
    expect(ipcPayload(undefined)).toEqual({});
    expect(ipcPayload('')).toEqual({});
    expect(ipcPayload(false)).toBe(false);
    expect(ipcPayload(0)).toBe(0);
    const payload = { correlationId: 'x' };
    expect(ipcPayload(payload)).toBe(payload);
    expect(ipcPayload('text')).toBe('text');
  });
});

// The one release of overlap with /tmp/app.tipeline_core (decision 2). A temporary folder stands
// in for /tmp, so a Core running on this machine is never touched.
describe.runIf(posix)('overlap with the old socket location', () => {
  let legacyDir: string;
  let legacyPath: string;
  const servers: net.Server[] = [];

  const listen = (socketPath: string) =>
    new Promise<void>((resolve) => {
      const server = net.createServer((s) => s.end('core'));
      servers.push(server);
      server.listen(socketPath, () => resolve());
    });
  const connects = (socketPath: string) =>
    new Promise<boolean>((resolve) => {
      const socket = net.connect(socketPath);
      socket.once('data', (d) => resolve(d.toString() === 'core'));
      socket.once('error', () => resolve(false));
    });

  beforeEach(() => {
    legacyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tl-old-'));
    legacyPath = path.join(legacyDir, 'app.tipeline_core');
  });

  afterEach(async () => {
    await Promise.all(servers.splice(0).map((s) => new Promise((r) => s.close(r))));
    fs.rmSync(legacyDir, { recursive: true, force: true });
  });

  it('connects to the new socket when nothing else is there', () => {
    expect(connectableCoreSocketPath(legacyPath)).toBe(coreSocketPath());
  });

  it("finds a Core from before 0.5 at the old path, when that socket is this user's", async () => {
    await listen(legacyPath);
    expect(connectableCoreSocketRoot(legacyPath)).toBe(legacyDir + '/');
    expect(connectableCoreSocketPath(legacyPath)).toBe(legacyPath);
    expect(await connects(connectableCoreSocketPath(legacyPath))).toBe(true);
  });

  it('prefers the new socket when both exist', async () => {
    prepareCoreSocketRoot();
    await listen(coreSocketPath());
    await listen(legacyPath);
    expect(connectableCoreSocketPath(legacyPath)).toBe(coreSocketPath());
  });

  it('never follows a link placed at the old path (someone squatting it)', async () => {
    const elsewhere = path.join(legacyDir, 'fake.sock');
    await listen(elsewhere);
    fs.symlinkSync(elsewhere, legacyPath);
    expect(connectableCoreSocketPath(legacyPath)).toBe(coreSocketPath());
  });

  it('ignores the old path when TIPELINE_IPC_SOCKET_ROOT is set', async () => {
    await listen(legacyPath);
    vi.stubEnv('TIPELINE_IPC_SOCKET_ROOT', `${home}/run/`);
    expect(connectableCoreSocketRoot(legacyPath)).toBe(`${home}/run/`);
  });

  it('links the old path to the new socket, so an old client reaches the new Core', async () => {
    prepareCoreSocketRoot();
    await listen(coreSocketPath());
    linkLegacyCoreSocket(legacyPath);
    expect(fs.readlinkSync(legacyPath)).toBe(coreSocketPath());
    expect(await connects(legacyPath)).toBe(true);
  });

  it('replaces a socket of its own at the old path, and its own earlier link', async () => {
    await listen(legacyPath);
    linkLegacyCoreSocket(legacyPath);
    expect(fs.lstatSync(legacyPath).isSymbolicLink()).toBe(true);
    linkLegacyCoreSocket(legacyPath);
    expect(fs.readlinkSync(legacyPath)).toBe(coreSocketPath());
  });

  it('leaves the old path alone when it holds something else', () => {
    fs.writeFileSync(legacyPath, 'not ours to remove');
    linkLegacyCoreSocket(legacyPath);
    expect(fs.readFileSync(legacyPath, 'utf8')).toBe('not ours to remove');
  });

  it('removes its link on shutdown, but only a link to this socket', () => {
    linkLegacyCoreSocket(legacyPath);
    unlinkLegacyCoreSocket(legacyPath);
    expect(fs.existsSync(legacyPath)).toBe(false);

    fs.symlinkSync('/somewhere/else', legacyPath);
    unlinkLegacyCoreSocket(legacyPath);
    expect(fs.readlinkSync(legacyPath)).toBe('/somewhere/else');
  });
});
