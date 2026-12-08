import { describe, expect, it } from 'vitest';
import { namespaceFromName, plainGroup, pluginKey, resolvePluginGroup, splitPluginKey } from '../src/pluginKeys';

describe('plugin keys', () => {
  it('splits and joins keys', () => {
    expect(pluginKey('tipeline', 'gmail')).toBe('tipeline/gmail');
    expect(splitPluginKey('acme/gmail')).toEqual({ namespace: 'acme', group: 'gmail' });
    expect(splitPluginKey('gmail')).toEqual({ namespace: null, group: 'gmail' });
    expect(plainGroup('local/gmail')).toBe('gmail');
  });

  it('makes a namespace from a hub name', () => {
    expect(namespaceFromName('Local Hub #1')).toBe('localhub1');
    expect(namespaceFromName('Équipe Ops')).toBe('equipeops');
    expect(namespaceFromName('#')).toBe('hub');
  });

  const keys = ['tipeline/gmail', 'acme/gmail', 'local/gmail', 'acme/crm', 'local/notes', 'beta/notes'];

  it("resolves a plain group: the workflow's own hub first, then Tipeline Hub, then the only one", () => {
    expect(resolvePluginGroup('gmail', keys, { hubNamespace: 'acme' })).toBe('acme/gmail');
    expect(resolvePluginGroup('gmail', keys, { hubNamespace: 'other' })).toBe('tipeline/gmail');
    expect(resolvePluginGroup('crm', keys, { hubNamespace: 'other' })).toBe('acme/crm');
  });

  it('prefers the plugin added by hand for a workflow not from a hub', () => {
    expect(resolvePluginGroup('gmail', keys)).toBe('local/gmail');
    expect(resolvePluginGroup('notes', keys)).toBe('local/notes');
  });

  it('gives up when nothing or several equally fit, and keeps keys as they are', () => {
    expect(resolvePluginGroup('notes', keys, { hubNamespace: 'other' })).toBeNull();
    expect(resolvePluginGroup('calendar', keys)).toBeNull();
    expect(resolvePluginGroup('acme/gmail', keys, { hubNamespace: 'tipeline' })).toBe('acme/gmail');
  });
});
