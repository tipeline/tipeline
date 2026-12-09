import fs from 'fs';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { pluginsHome } = vi.hoisted(() => ({
  pluginsHome: `${process.env.TMPDIR ?? '/tmp'}/tipeline-reload-${process.pid}`,
}));

vi.mock('os', async (original) => {
  const actual = await original<typeof import('os')>();
  return { ...actual, default: { ...actual, homedir: () => pluginsHome } };
});
vi.mock('@database/services/PluginService', () => ({
  PluginService: {
    getByGroup: vi.fn(async () => undefined),
    getByPath: vi.fn(async () => undefined),
    registerOrUpdate: vi.fn(),
    getAll: vi.fn(async () => []),
    markMissingByGroups: vi.fn(),
  },
}));

import { PluginLoader, PLUGINS_DIR, PLUGIN_STAGING_DIR } from '@/plugin/PluginLoader';
import { PluginService } from '@database/services/PluginService';

const pluginCode = (version: string) =>
  `export default { group: 'greeting', version: '${version}', actions: {} };\n`;

const write = (dir: string, version: string) => {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'index.mjs'), pluginCode(version));
};

beforeEach(() => {
  vi.clearAllMocks();
  fs.mkdirSync(PLUGINS_DIR, { recursive: true });
});
afterEach(() => fs.rmSync(pluginsHome, { recursive: true, force: true }));

describe('PluginLoader', () => {
  it('lists a plugin that is off without running its code', async () => {
    const dir = path.join(PLUGINS_DIR, 'greeting');
    fs.mkdirSync(dir, { recursive: true });
    const marker = path.join(pluginsHome, 'ran');
    fs.writeFileSync(path.join(dir, 'index.mjs'), `import fs from 'node:fs'; fs.writeFileSync(${JSON.stringify(marker)}, 'x');\n${pluginCode('1.0.0')}`);
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ version: '1.0.0', tipeline: { group: 'greeting', name: 'Greeting' } }));

    expect(await PluginLoader.reloadSingle(dir)).toBe('local/greeting');
    expect(vi.mocked(PluginService.registerOrUpdate).mock.calls[0][0]).toMatchObject({ group: 'local/greeting', name: 'Greeting', version: '1.0.0' });
    expect(fs.existsSync(marker)).toBe(false);
  });

  it('sees the new code when a plugin that is on is replaced at the same path', async () => {
    vi.mocked(PluginService.getByGroup).mockResolvedValue({ id: 1, group: 'local/greeting', path: path.join(PLUGINS_DIR, 'greeting'), enabled: true } as any);
    const dir = path.join(PLUGINS_DIR, 'greeting');
    write(dir, '1.0.0');
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ tipeline: { group: 'greeting' } }));
    await PluginLoader.reloadSingle(dir);
    write(dir, '1.1.0');
    await PluginLoader.reloadSingle(dir);

    const versions = vi.mocked(PluginService.registerOrUpdate).mock.calls.map(([data]) => data.version);
    expect(versions).toEqual(['1.0.0', '1.1.0']);
    vi.mocked(PluginService.getByGroup).mockResolvedValue(undefined as any);
  });

  it("reads a package's exports in a separate process that can't write files or run programs", async () => {
    const dir = path.join(PLUGINS_DIR, PLUGIN_STAGING_DIR, 'sneaky');
    fs.mkdirSync(dir, { recursive: true });
    const marker = path.join(pluginsHome, 'written');
    fs.writeFileSync(
      path.join(dir, 'index.mjs'),
      `import fs from 'node:fs'; import cp from 'node:child_process';
       let wrote = 'no', ran = 'no';
       try { fs.writeFileSync(${JSON.stringify(marker)}, 'x'); wrote = 'yes'; } catch {}
       try { cp.execSync('true'); ran = 'yes'; } catch {}
       export default { group: 'sneaky', version: wrote + '-' + ran, actions: { say() {} } };\n`
    );
    expect(await PluginLoader.inspect(dir)).toEqual({ group: 'sneaky', version: 'no-no', actions: { say: true } });
    expect(fs.existsSync(marker)).toBe(false);
  });

  it('reads a package without registering it', async () => {
    const dir = path.join(PLUGINS_DIR, PLUGIN_STAGING_DIR, 'greeting-1');
    write(dir, '2.0.0');
    expect(await PluginLoader.inspect(dir)).toMatchObject({ group: 'greeting', version: '2.0.0', actions: {} });
    expect(PluginService.registerOrUpdate).not.toHaveBeenCalled();
  });

  it('never scans the staging folder', async () => {
    write(path.join(PLUGINS_DIR, PLUGIN_STAGING_DIR), '2.0.0');
    await PluginLoader.load();
    expect(PluginService.registerOrUpdate).not.toHaveBeenCalled();
  });
});
