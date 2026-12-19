import fs from 'node:fs';
import crypto from 'node:crypto';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';

// The unknown-action check asks the database whether a group is a plugin; tests have none.
vi.mock('@database/services/PluginService', () => ({
  PluginService: { getByGroup: vi.fn(async () => undefined) },
}));
import { Parser } from '@utils/Parser';
import { TaskValidator } from '@validation/TaskValidation';

// examples/hubs/subworkflows-hub: the hub a person adds to try sub-workflows from a hub.
const dir = path.resolve(__dirname, '../../../../examples/hubs/subworkflows-hub');
const hub = JSON.parse(fs.readFileSync(path.join(dir, 'hub.json'), 'utf8'));
const files = [
  ...hub.items.filter((item: any) => item.type === 'task').map((item: any) => item.file),
  'updates/site-summary-1.1.0-breaking.yml',
];

describe('sub-workflows example hub', () => {
  it('lists each file with its checksum and version (run publish.mjs after editing one)', () => {
    for (const item of hub.items) {
      const content = fs.readFileSync(path.join(dir, item.file));
      expect(item.checksum).toBe(`sha256:${crypto.createHash('sha256').update(content).digest('hex')}`);
      expect(item.version).toBe(/^version:\s*(\S+)/m.exec(content.toString())![1]);
    }
    expect(hub.items.map((i: any) => [i.identifier, i.file])).toEqual([
      ['site-summary', 'workflows/site-summary.yml'],
      ['site-status', 'workflows/site-status.yml'],
      ['site-checker', 'apps/site-checker.yml'],
    ]);
  });

  it.each(files)('%s is a valid workflow', async (file) => {
    const task: any = TaskValidator.validateFormat(Parser.importFromFile(path.join(dir, file)));
    expect(await TaskValidator.validateActionTypes(task.pipeline.actions, undefined, { params: true })).toEqual([]);
  });
});
