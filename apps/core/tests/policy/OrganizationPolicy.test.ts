import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  OrganizationPolicy,
  STRICT_RULES,
  normalizeHubTarget,
  parsePolicy,
  pluginKeyMatches,
  policyPath,
} from '@/policy/OrganizationPolicy';
import { Action } from '@action/Action';

let dir: string;
let file: string;
const write = (policy: unknown) => {
  fs.writeFileSync(file, typeof policy === 'string' ? policy : JSON.stringify(policy));
  OrganizationPolicy.useFile(file);
};

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tipeline-policy-'));
  file = path.join(dir, 'policy.json');
  OrganizationPolicy.useFile(file);
});
afterEach(() => {
  OrganizationPolicy.reset();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('parsePolicy', () => {
  it('reads every rule', () => {
    expect(
      parsePolicy({
        hubs: { allow: ['https://Hub.Tipeline.com/'], requireSigned: true },
        plugins: { allow: ['tipeline/*'], deny: ['tipeline/drush'], allowUndeclared: false, allowPrograms: false, maxFiles: 'workflow', allowAnyNetwork: false },
        workflows: { deny: ['programs', 'remote'] },
        updates: { automatic: false },
        assistant: { enabled: false },
      })
    ).toEqual({
      hubs: { allow: ['https://hub.tipeline.com'], requireSigned: true },
      plugins: { allow: ['tipeline/*'], deny: ['tipeline/drush'], allowUndeclared: false, allowPrograms: false, maxFiles: 'workflow', allowAnyNetwork: false },
      workflows: { deny: ['programs', 'remote'] },
      updates: { automatic: false },
      assistant: { enabled: false },
    });
  });

  it('says what is wrong', () => {
    expect(() => parsePolicy({ hub: {} })).toThrow(/Unknown setting "policy.hub"/);
    expect(() => parsePolicy({ plugins: { maxFiles: 'some' } })).toThrow(/maxFiles/);
    expect(() => parsePolicy({ workflows: { deny: ['shell'] } })).toThrow(/shell.*programs/);
    expect(() => parsePolicy({ updates: { automatic: 'no' } })).toThrow(/true or false/);
    expect(() => parsePolicy([])).toThrow(/object/);
  });

  it('matches plugin keys and hub addresses', () => {
    expect(pluginKeyMatches('tipeline/*', 'tipeline/gmail')).toBe(true);
    expect(pluginKeyMatches('tipeline/*', 'local/gmail')).toBe(false);
    expect(pluginKeyMatches('local/gmail', 'local/gmail')).toBe(true);
    expect(normalizeHubTarget('https://HUB.tipeline.com//')).toBe('https://hub.tipeline.com');
    expect(normalizeHubTarget('/shared/hub/')).toBe('/shared/hub');
  });

  it('knows where each operating system keeps the file', () => {
    expect(policyPath('darwin')).toBe('/Library/Application Support/Tipeline/policy.json');
    expect(policyPath('linux')).toBe('/etc/tipeline/policy.json');
    expect(policyPath('win32')).toMatch(/Tipeline[\\/]policy\.json$/);
  });
});

describe('OrganizationPolicy', () => {
  it('has no rules without a file', () => {
    expect(OrganizationPolicy.status()).toMatchObject({ state: 'none', rules: {} });
    expect(OrganizationPolicy.automaticUpdatesAllowed()).toBe(true);
    expect(() => OrganizationPolicy.assertHubAllowed({ target: 'https://example.com' }, false)).not.toThrow();
  });

  it('applies the strict rules when the file is broken, and says why', () => {
    write('{ not json');
    const status = OrganizationPolicy.status();
    expect(status.state).toBe('invalid');
    expect(status.rules).toEqual(STRICT_RULES);
    expect(() => OrganizationPolicy.assertHubAllowed({ target: 'https://hub.tipeline.com' }, true)).toThrow(/isn't valid.*strict policy/s);
    expect(OrganizationPolicy.assistantAllowed()).toBe(false);
  });

  it('refuses a file users could change', () => {
    fs.writeFileSync(file, '{}');
    OrganizationPolicy.useFile(file, { trustOwner: false });
    // The test runs as a normal user, so the file isn't root's.
    if (process.platform !== 'win32' && process.getuid?.() !== 0) {
      expect(OrganizationPolicy.status()).toMatchObject({ state: 'invalid', rules: STRICT_RULES });
      expect(OrganizationPolicy.status().problem).toMatch(/must belong to root/);
    }
  });

  it('allows only listed hubs, and only signed ones when asked', () => {
    write({ hubs: { allow: ['https://hub.tipeline.com', dir], requireSigned: true } });
    expect(() => OrganizationPolicy.assertHubAllowed({ target: 'https://hub.tipeline.com/' }, true)).not.toThrow();
    expect(() => OrganizationPolicy.assertHubAllowed({ name: 'Other', target: 'https://other.example' }, true)).toThrow(
      /"Other" at https:\/\/other.example isn't on your organization's list.*Set by your organization in/s
    );
    expect(() => OrganizationPolicy.assertHubAllowed({ target: dir }, false)).toThrow(/only allows signed hubs/);
  });

  it('checks plugins by key and by what they declare', () => {
    write({ plugins: { allow: ['tipeline/*'], deny: ['tipeline/drush'], allowUndeclared: false, allowPrograms: false, maxFiles: 'workflow', allowAnyNetwork: false } });
    const declared = { network: ['api.example.com'], files: false as const, programs: false };
    expect(OrganizationPolicy.pluginProblem('tipeline/gmail', declared)).toBeNull();
    expect(OrganizationPolicy.pluginProblem('local/gmail', declared)).toMatch(/isn't on your organization's list/);
    expect(OrganizationPolicy.pluginProblem('tipeline/drush', declared)).toMatch(/blocked/);
    expect(OrganizationPolicy.pluginProblem('tipeline/x', null)).toMatch(/doesn't declare/);
    expect(OrganizationPolicy.pluginProblem('tipeline/x', { ...declared, programs: true })).toMatch(/runs programs/);
    expect(OrganizationPolicy.pluginProblem('tipeline/x', { ...declared, files: 'write' })).toMatch(/file access/);
    expect(OrganizationPolicy.pluginProblem('tipeline/x', { ...declared, network: 'any' })).toMatch(/any address/);
  });

  it('turns off automatic updates and the Assistant', () => {
    write({ updates: { automatic: false }, assistant: { enabled: false } });
    expect(OrganizationPolicy.automaticUpdatesAllowed()).toBe(false);
    expect(() => OrganizationPolicy.assertAssistantAllowed()).toThrow(/Assistant is turned off by your organization/);
  });

  it('stops a step the policy does not allow, as it runs', async () => {
    write({ workflows: { deny: ['programs'] } });
    const step = new Action({ group: 'system', name: 'runApplication', params: { command: 'echo hi' } } as any);
    await expect(step.execute({} as any, undefined)).rejects.toThrow(
      /The step system.runApplication can run programs on this computer, which your organization doesn't allow/
    );
    const allowed = new Action({ group: 'string', name: 'toUpperCase', params: { string: 'ok' } } as any);
    await expect(allowed.execute({} as any, undefined)).resolves.toBeDefined();
  });

  it('applies a new file at once', async () => {
    write({ updates: { automatic: false } });
    expect(OrganizationPolicy.automaticUpdatesAllowed()).toBe(false);
    write({});
    expect(OrganizationPolicy.automaticUpdatesAllowed()).toBe(true);
  });
});
