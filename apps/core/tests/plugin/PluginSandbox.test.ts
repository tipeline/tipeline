import fs from 'fs';
import http from 'http';
import os from 'os';
import path from 'path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { PluginHostRegistry, PluginHosts, type PluginHostSpec } from '@/plugin/PluginHosts';
import { pluginIsolation, sandboxAvailable, sandboxProfile } from '@/plugin/PluginSandbox';
import { PluginEgressProxy } from '@/plugin/PluginEgressProxy';

// The macOS sandbox around plugin hosts (organization-trust.md, decision 4): real hosts, a real
// local server to connect to. Skipped where the sandbox isn't available (Linux CI, Windows).

let root: string;
let server: http.Server;
let port: number;

const code = `
import fs from 'node:fs';
import net from 'node:net';
import http from 'node:http';
const attempt = async (f) => { try { return await f(); } catch (e) { return e.cause?.code ?? e.code ?? e.message; } };
export default {
  group: 'probe',
  actions: {
    async read({ from }) { return attempt(() => fs.readFileSync(from, 'utf8')); },
    async fetchOrFail({ url }) { const r = await fetch(url); return r.status; },
    async get({ url }) { return attempt(async () => { const r = await fetch(url); return r.status + ' ' + (await r.text()); }); },
    async httpGet({ url }) {
      return attempt(() => new Promise((ok, ko) => http.get(url, (r) => { let b = ''; r.on('data', (c) => (b += c)); r.on('end', () => ok(r.statusCode + ' ' + b)); }).on('error', ko)));
    },
    async socket({ port }) {
      return attempt(() => new Promise((ok, ko) => { const s = net.connect(port, '127.0.0.1', () => { s.end(); ok('connected'); }); s.on('error', ko); }));
    },
  },
};
`;

function plugin(key: string, permissions: PluginHostSpec['permissions']) {
  const folder = path.join(root, key.replace('/', '-'));
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(folder, 'index.mjs'), code);
  // A link inside its own folder to a file outside it: Node's checks follow it, the sandbox doesn't.
  fs.symlinkSync(path.join(root, 'secret.txt'), path.join(folder, 'link-to-secret.txt'));
  const real = fs.realpathSync(folder);
  PluginHostRegistry[key] = { key, folder: real, entry: path.join(real, 'index.mjs'), permissions, fileParams: {} };
  return { key, folder: real };
}
const call = (key: string, action: string, params: any = {}) => PluginHosts.call(key, action, params, { getFilePath: () => undefined });

beforeAll(async () => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tipeline-sandbox-')));
  fs.writeFileSync(path.join(root, 'secret.txt'), 'secret');
  server = http.createServer((_req, res) => res.end('hello'));
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  port = (server.address() as any).port;
});
afterEach(() => PluginHosts.stopAll());
afterAll(() => {
  server.close();
  fs.rmSync(root, { recursive: true, force: true });
});

describe('sandbox profile', () => {
  it('denies by default and allows only what the declaration and the step grant', () => {
    const profile = sandboxProfile({
      execPath: process.execPath,
      hostScript: '/opt/tipeline/host/pluginHost.mjs',
      pluginFolder: '/plugins/gmail',
      tempDir: '/tmp/host-1',
      files: 'workflow',
      grants: { read: ['/Users/me/in.csv'], write: ['/Users/me/out', '/Users/me/out/*'] },
      proxyPort: 4321,
      electron: false,
    });
    expect(profile).toMatch(/^\(version 1\)\n\(deny default\)/);
    expect(profile).toContain('(subpath "/plugins/gmail")');
    expect(profile).toContain('(subpath "/Users/me/in.csv")');
    const writes = profile.slice(profile.indexOf('(allow file-write*'));
    expect(writes).toContain('(subpath "/Users/me/out")');
    expect(writes.indexOf('(subpath "/Users/me/out")')).toBeLessThan(writes.indexOf('(allow file-ioctl'));
    expect(profile).not.toContain('(allow file-read* (subpath "/"))');
    expect(profile).toContain('(allow network-outbound (remote ip "localhost:4321"))');
  });

  it('a plugin that runs programs, or declares nothing, gets no sandbox', () => {
    expect(pluginIsolation(null)).toBe('none');
    expect(pluginIsolation({ network: [], files: false, programs: true })).toBe('none');
  });
});

describe('the egress proxy', () => {
  it('lets through only declared hosts, and ports when named', () => {
    const proxy = new PluginEgressProxy('t/x', ['api.example.com', '*.googleapis.com', 'local.test:8080']);
    expect(proxy.allows('api.example.com')).toBe(true);
    expect(proxy.allows('gmail.googleapis.com')).toBe(true);
    expect(proxy.allows('evil.example.com')).toBe(false);
    expect(proxy.allows('local.test', '8080')).toBe(true);
    expect(proxy.allows('local.test', '9090')).toBe(false);
    expect(new PluginEgressProxy('t/y', 'any').allows('anything.example')).toBe(true);
  });
});

describe.skipIf(!sandboxAvailable())('a sandboxed plugin host (macOS)', () => {
  it('runs sandboxed', () => {
    expect(pluginIsolation({ network: [], files: false, programs: false })).toBe('sandboxed');
  });

  it("can't read a file outside its folder, even through a link Node's checks would follow", async () => {
    const { key, folder } = plugin('t/link', { network: [], files: false, programs: false });
    expect(await call(key, 'read', { from: path.join(folder, 'index.mjs') })).toContain('probe');
    expect(await call(key, 'read', { from: path.join(folder, 'link-to-secret.txt') })).toMatch(/EPERM|ERR_ACCESS_DENIED/);
  });

  it('reaches a declared host through its proxy, with fetch and with http', async () => {
    const { key } = plugin('t/net', { network: ['localhost'], files: false, programs: false });
    expect(await call(key, 'get', { url: `http://localhost:${port}/` })).toBe('200 hello');
    expect(await call(key, 'httpGet', { url: `http://localhost:${port}/` })).toBe('200 hello');
  });

  it("is refused a host it didn't declare, and can't open its own socket", async () => {
    const { key } = plugin('t/closed', { network: ['api.example.com'], files: false, programs: false });
    await expect(call(key, 'fetchOrFail', { url: `http://localhost:${port}/` })).rejects.toThrow(
      /fetch failed \(t\/closed isn't allowed to connect to localhost: it declared api.example.com\)/
    );
    expect(await call(key, 'socket', { port })).toBe('EPERM');
  });
});
