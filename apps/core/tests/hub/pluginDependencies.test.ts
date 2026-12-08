import fs from 'fs';
import os from 'os';
import path from 'path';
import { EventEmitter } from 'events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('child_process', () => ({ spawn: vi.fn() }));

import { spawn } from 'child_process';
import {
  installPluginDependencies,
  npmCommand,
  pluginHasDependencies,
} from '@/hub/pluginDependencies';

let dir: string;
let bundledCli: string;

function writePackage(pkg: unknown) {
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify(pkg));
}

function writeLock() {
  fs.writeFileSync(path.join(dir, 'package-lock.json'), JSON.stringify({ lockfileVersion: 3, packages: {} }));
}

function childThat(emit: (child: any) => void) {
  vi.mocked(spawn).mockImplementation(() => {
    const child = new EventEmitter() as any;
    child.kill = vi.fn();
    setImmediate(() => emit(child));
    return child;
  });
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'plugin-deps-'));
  bundledCli = path.join(dir, 'no-bundled-npm', 'npm-cli.js');
  vi.mocked(spawn).mockReset();
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('pluginHasDependencies', () => {
  it('is false without a package.json', () => {
    expect(pluginHasDependencies(dir)).toBe(false);
  });

  it('is false for a package.json with no or empty dependencies', () => {
    writePackage({ name: 'p', version: '1.0.0' });
    expect(pluginHasDependencies(dir)).toBe(false);
    writePackage({ name: 'p', dependencies: {}, devDependencies: { vitest: '^4' } });
    expect(pluginHasDependencies(dir)).toBe(false);
  });

  it('is false for an unreadable package.json', () => {
    fs.writeFileSync(path.join(dir, 'package.json'), '{ not json');
    expect(pluginHasDependencies(dir)).toBe(false);
  });

  it('is true for dependencies or optionalDependencies', () => {
    writePackage({ dependencies: { dayjs: '^1' } });
    expect(pluginHasDependencies(dir)).toBe(true);
    writePackage({ optionalDependencies: { fsevents: '^2' } });
    expect(pluginHasDependencies(dir)).toBe(true);
  });
});

describe('npmCommand', () => {
  it('uses the npm on PATH when no bundled copy exists, with scripts off too', () => {
    const cmd = npmCommand(bundledCli);
    expect(cmd.program).toBe('npm');
    expect(cmd.bundled).toBe(false);
    expect(cmd.args[0]).toBe('ci');
    expect(cmd.args).toContain('--ignore-scripts');
    expect(cmd.args).toContain('--omit=dev');
  });

  it('runs the bundled npm with this Node, scripts off', () => {
    fs.mkdirSync(path.dirname(bundledCli), { recursive: true });
    fs.writeFileSync(bundledCli, '');
    const cmd = npmCommand(bundledCli);
    expect(cmd.program).toBe(process.execPath);
    expect(cmd.args[0]).toBe(bundledCli);
    expect(cmd.args[1]).toBe('ci');
    expect(cmd.args).toContain('--ignore-scripts');
    expect(cmd.env?.ELECTRON_RUN_AS_NODE).toBe('1');
    expect(cmd.bundled).toBe(true);
  });
});

describe('installPluginDependencies', () => {
  it('skips npm for a plugin without packages', async () => {
    writePackage({ name: 'tipeline-plugin-gmail', version: '1.0.0' });
    await installPluginDependencies(dir, bundledCli);
    expect(spawn).not.toHaveBeenCalled();
  });

  it('runs npm ci in the plugin folder when it has packages and a lockfile', async () => {
    writePackage({ dependencies: { dayjs: '^1' } });
    writeLock();
    childThat((child) => child.emit('exit', 0));
    await installPluginDependencies(dir, bundledCli);
    expect(spawn).toHaveBeenCalledWith(
      'npm',
      expect.arrayContaining(['ci', '--ignore-scripts']),
      expect.objectContaining({ cwd: dir })
    );
  });

  it('accepts npm-shrinkwrap.json as the lockfile', async () => {
    writePackage({ dependencies: { dayjs: '^1' } });
    fs.writeFileSync(path.join(dir, 'npm-shrinkwrap.json'), '{}');
    childThat((child) => child.emit('exit', 0));
    await installPluginDependencies(dir, bundledCli);
    expect(spawn).toHaveBeenCalled();
  });

  it('refuses a plugin with packages but no lockfile, before running npm', async () => {
    writePackage({ dependencies: { dayjs: '^1' } });
    await expect(installPluginDependencies(dir, bundledCli)).rejects.toThrow(/no package-lock\.json/);
    expect(spawn).not.toHaveBeenCalled();
  });

  it('explains a missing npm instead of "spawn npm ENOENT"', async () => {
    writePackage({ dependencies: { dayjs: '^1' } });
    writeLock();
    childThat((child) => child.emit('error', Object.assign(new Error('spawn npm ENOENT'), { code: 'ENOENT' })));
    await expect(installPluginDependencies(dir, bundledCli)).rejects.toThrow(/npm was not found.*Node\.js/);
  });

  it('fails on a non-zero exit', async () => {
    writePackage({ dependencies: { dayjs: '^1' } });
    writeLock();
    childThat((child) => child.emit('exit', 1));
    await expect(installPluginDependencies(dir, bundledCli)).rejects.toThrow(/npm ci exited with code 1/);
  });
});
