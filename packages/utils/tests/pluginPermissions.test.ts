import { describe, expect, it } from 'vitest';
import {
  describePluginPermissions,
  parsePluginPermissions,
  permissionItemText,
  samePluginPermissions,
  widerPluginPermissions,
} from '../src/pluginPermissions';

describe('plugin permissions', () => {
  it('normalizes a declaration and fills in what it leaves out', () => {
    expect(parsePluginPermissions({ network: ['API.github.com', 'api.github.com', '*.googleapis.com'] })).toEqual({
      network: ['*.googleapis.com', 'api.github.com'],
      files: false,
      programs: false,
    });
    expect(parsePluginPermissions({ network: 'any', files: 'workflow', programs: true })).toEqual({
      network: 'any',
      files: 'workflow',
      programs: true,
    });
  });

  it('refuses what it cannot use, saying why', () => {
    expect(() => parsePluginPermissions({ network: ['https://x.com/path'] })).toThrow(/can't use: https/);
    expect(() => parsePluginPermissions({ files: 'all' })).toThrow(/"files" must be/);
    expect(() => parsePluginPermissions({ shell: true })).toThrow(/Unknown permission "shell"/);
    expect(() => parsePluginPermissions('everything')).toThrow(/must be an object/);
  });

  it('describes a declaration in plain words', () => {
    const items = describePluginPermissions(parsePluginPermissions({ network: ['api.github.com'], files: 'workflow' }));
    expect(items.map(permissionItemText)).toEqual(['Connects to api.github.com', 'Reads and writes files your workflows point it to']);
    expect(describePluginPermissions(parsePluginPermissions({})).map(permissionItemText)).toEqual(['Needs no network, files or programs']);
  });

  it('finds what an update asks for that the installed version did not', () => {
    const before = parsePluginPermissions({ network: ['*.googleapis.com'], files: 'workflow' });
    expect(widerPluginPermissions(before, parsePluginPermissions({ network: ['gmail.googleapis.com'], files: false }))).toEqual([]);
    expect(
      widerPluginPermissions(before, parsePluginPermissions({ network: ['*.googleapis.com', 'evil.example'], files: 'write', programs: true }))
    ).toEqual([{ kind: 'network', hosts: ['evil.example'] }, { kind: 'files', access: 'write' }, { kind: 'programs' }]);
    expect(widerPluginPermissions(before, null)).toEqual([{ kind: 'undeclared' }]);
    expect(widerPluginPermissions(null, before)).toEqual([]);
  });

  it('ranks network reach: hosts, then the addresses workflows give, then any', () => {
    const hosts = parsePluginPermissions({ network: ['api.example.com'] });
    const workflow = parsePluginPermissions({ network: 'workflow' });
    const any = parsePluginPermissions({ network: 'any' });
    expect(widerPluginPermissions(hosts, workflow)).toEqual([{ kind: 'networkWorkflow' }]);
    expect(widerPluginPermissions(workflow, any)).toEqual([{ kind: 'networkAny' }]);
    expect(widerPluginPermissions(workflow, hosts)).toEqual([]);
    expect(describePluginPermissions(workflow).map(permissionItemText)).toEqual(['Connects to the addresses your workflows give it']);
  });

  it('compares declarations after normalizing', () => {
    expect(samePluginPermissions(parsePluginPermissions({ network: ['b.com', 'a.com'] }), parsePluginPermissions({ network: ['a.com', 'b.com'], files: false }))).toBe(true);
  });
});
