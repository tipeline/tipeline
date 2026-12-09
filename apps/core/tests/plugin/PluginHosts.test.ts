import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { PluginHostRegistry, PluginHosts, fileGrantsFor, type PluginHostSpec } from '@/plugin/PluginHosts';

// Real plugin hosts: each test plugin runs in its own Node process under Node's permission
// model, with only what it declared (apps/docs/internals/plugin-permissions.md, stage 2).
let root: string;
let workflowDir: string;

const code = `
import fs from 'node:fs';
import path from 'node:path';
import cp from 'node:child_process';
const attempt = (f) => { try { return f(); } catch (e) { return e.code ?? e.message; } };
// As catalog plugins do: relative paths start at the workflow file's folder.
const resolve = (p, task) => (!p || path.isAbsolute(p) ? p : path.resolve(path.dirname(task?.getFilePath?.() ?? '.'), p));
export default {
  group: 'probe',
  actions: {
    async write({ to }, task) { return attempt(() => { fs.writeFileSync(resolve(to, task), 'x'); return 'written'; }); },
    async read({ from }, task) { return attempt(() => fs.readFileSync(resolve(from, task), 'utf8')); },
    async run() { return attempt(() => cp.execSync('echo ran').toString().trim()); },
    async env() { return process.env.TIPELINE_TEST_SECRET ?? 'none'; },
    async data() { return { buf: Buffer.from('hi'), when: new Date(0), list: [1, 2] }; },
    async ssh({ connection }) { return await connection.execCommand('uptime'); },
    async where({ to }, task) { return task.getFilePath(); },
    async crash() { process.exit(3); },
    async fail() { throw Object.assign(new Error('nope'), { code: 'E_NOPE' }); },
  },
};
`;

function plugin(key: string, permissions: PluginHostSpec['permissions'], fileParams: PluginHostSpec['fileParams'] = {}) {
  const folder = path.join(root, key.replace('/', '-'));
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(folder, 'index.mjs'), code);
  const real = fs.realpathSync(folder);
  PluginHostRegistry[key] = { key, folder: real, entry: path.join(real, 'index.mjs'), permissions, fileParams };
  return key;
}
const call = (key: string, action: string, params: any = {}, workflowFile?: string) =>
  PluginHosts.call(key, action, params, { getFilePath: () => workflowFile });

beforeAll(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tipeline-hosts-')));
  workflowDir = path.join(root, 'workflows');
  fs.mkdirSync(workflowDir);
  fs.writeFileSync(path.join(root, 'secret.txt'), 'secret');
  process.env.TIPELINE_TEST_SECRET = 'leaked';
});
afterEach(() => PluginHosts.stopAll());
afterAll(() => {
  delete process.env.TIPELINE_TEST_SECRET;
  fs.rmSync(root, { recursive: true, force: true });
});

const NOTHING = { network: [], files: false as const, programs: false };

describe('a plugin that declares nothing beyond the network', () => {
  it("can't read or write your files, run programs or read Core's environment", async () => {
    const key = plugin('t/locked', NOTHING);
    expect(await call(key, 'read', { from: path.join(root, 'secret.txt') })).toBe('ERR_ACCESS_DENIED');
    expect(await call(key, 'write', { to: path.join(root, 'out.txt') })).toBe('ERR_ACCESS_DENIED');
    expect(fs.existsSync(path.join(root, 'out.txt'))).toBe(false);
    expect(await call(key, 'run')).toBe('ERR_ACCESS_DENIED');
    expect(await call(key, 'env')).toBe('none');
  });

  it('still returns data as it is: buffers, dates, lists', async () => {
    const key = plugin('t/data', NOTHING);
    const result: any = await call(key, 'data');
    expect(Buffer.from(result.buf).toString()).toBe('hi');
    expect(result.when).toBeInstanceOf(Date);
    expect(result.list).toEqual([1, 2]);
  });

  it('reuses one host for every call', async () => {
    const key = plugin('t/reuse', NOTHING);
    await call(key, 'env');
    await call(key, 'env');
    expect(PluginHosts.running()[key]).toBe(1);
  });
});

describe('files: "workflow"', () => {
  const FILES = { network: [], files: 'workflow' as const, programs: false };
  const marks = { write: [{ name: 'to', mode: 'write' as const }], read: [{ name: 'from', mode: 'read' as const }] };

  it('opens exactly the files the step names, resolved from the workflow file', async () => {
    const key = plugin('t/files', FILES, marks);
    const workflowFile = path.join(workflowDir, 'flow.yml');
    expect(await call(key, 'write', { to: 'report.txt' }, workflowFile)).toBe('written');
    expect(fs.readFileSync(path.join(workflowDir, 'report.txt'), 'utf8')).toBe('x');
    // Another step, another file: granted for that step only.
    expect(await call(key, 'read', { from: '../secret.txt' }, workflowFile)).toBe('secret');
    // A param not marked as a file opens nothing.
    expect(await call(key, 'read', {}, workflowFile)).not.toBe('secret');
  });

  it('lets a plugin create the missing folders a file goes in, and nothing beside them', async () => {
    const key = plugin('t/mkdir', FILES, marks);
    const code = `
      import fs from 'node:fs'; import path from 'node:path';
      export default { group: 'deep', actions: { async save({ to }) {
        fs.mkdirSync(path.dirname(to), { recursive: true }); fs.writeFileSync(to, 'x'); return 'saved';
      } } };`;
    fs.writeFileSync(PluginHostRegistry[key].entry, code);
    PluginHostRegistry[key].fileParams = { save: [{ name: 'to', mode: 'write' }] };
    const to = path.join(root, 'new', 'deeper', 'file.txt');
    expect(await call(key, 'save', { to })).toBe('saved');
    expect(fs.readFileSync(to, 'utf8')).toBe('x');
  });

  it('reads JSON lists and { media } items, as album and attachment settings take them', () => {
    const spec: PluginHostSpec = { key: 'x', folder: root, entry: '', permissions: FILES, fileParams: { album: [{ name: 'media', mode: 'read' }] } };
    const grants = fileGrantsFor(spec, 'album', { media: '[{"media": "./a.jpg", "caption": "A"}, "b.mp4", "https://x.com/c.mp4"]' }, path.join(workflowDir, 'w.yml'));
    expect(grants.read).toEqual([path.join(workflowDir, 'a.jpg'), path.join(workflowDir, 'b.mp4')]);
  });

  it('works out grants from lists and comma-separated paths, skipping URLs', () => {
    const spec: PluginHostSpec = { key: 'x', folder: root, entry: '', permissions: FILES, fileParams: { send: [{ name: 'files', mode: 'read' }] } };
    const grants = fileGrantsFor(spec, 'send', { files: 'a.txt, https://x.com/b.txt\n/abs/c.txt' }, path.join(workflowDir, 'w.yml'));
    expect(grants.read).toEqual([path.join(workflowDir, 'a.txt'), '/abs/c.txt'].sort());
    expect(grants.write).toEqual([]);
  });
});

describe('programs', () => {
  it('runs programs only when declared', async () => {
    const key = plugin('t/programs', { ...NOTHING, programs: true });
    expect(await call(key, 'run')).toBe('ran');
  });
});

describe('live objects', () => {
  it('stay in Core: the plugin gets a stand-in whose calls Core runs on the real object', async () => {
    const key = plugin('t/ssh', NOTHING);
    let ranHere = '';
    const connection = {
      host: 'example.org',
      async execCommand(command: string) {
        ranHere = command;
        return { stdout: 'up 3 days', code: 0 };
      },
    };
    expect(await call(key, 'ssh', { connection })).toEqual({ stdout: 'up 3 days', code: 0 });
    expect(ranHere).toBe('uptime');
  });

  it('pass the workflow file through task.getFilePath()', async () => {
    const key = plugin('t/task', NOTHING);
    expect(await call(key, 'where', {}, '/somewhere/flow.yml')).toBe('/somewhere/flow.yml');
  });
});

describe('failures', () => {
  it("fails the step with the plugin's error", async () => {
    const key = plugin('t/fail', NOTHING);
    await expect(call(key, 'fail')).rejects.toMatchObject({ message: 'nope', code: 'E_NOPE' });
  });

  it('a plugin that crashes fails its step, and the next call starts a fresh host', async () => {
    const key = plugin('t/crash', NOTHING);
    await expect(call(key, 'crash')).rejects.toThrow(/t\/crash" stopped unexpectedly/);
    expect(await call(key, 'env')).toBe('none');
  });
});

describe('a plugin that declares nothing', () => {
  it('has full access, but still runs outside Core', async () => {
    const key = plugin('t/undeclared', null);
    expect(await call(key, 'write', { to: path.join(root, 'free.txt') })).toBe('written');
    expect(await call(key, 'env')).toBe('leaked');
  });
});
