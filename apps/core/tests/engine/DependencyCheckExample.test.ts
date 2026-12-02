import { describe, it, expect, vi, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as ChromeLauncher from 'chrome-launcher';

// examples/workflows/dependency-check.yml: runs every upgraded library once, for real.
const file = path.resolve(__dirname, '../../../../examples/workflows/dependency-check.yml');

// The unknown-action check asks the database whether a group is a plugin; tests have none.
vi.mock('@database/services/PluginService', () => ({
  PluginService: { getByGroup: vi.fn(async () => undefined) },
}));
vi.mock('@database/services/GlobalVariableService', () => ({
  GlobalVariableService: { getAll: vi.fn(async () => []) },
}));
import { checkWorkflowYaml } from '@engine/WorkflowAuthoring';
import { TaskFactory } from '@task/TaskFactory';

const hasChrome = (() => {
  try {
    return ChromeLauncher.Launcher.getInstallations().length > 0;
  } catch {
    return false;
  }
})();

const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tipeline-dependency-check-'));
afterAll(() => fs.rmSync(workDir, { recursive: true, force: true }));

describe('dependency-check example', () => {
  it('passes the check with no warnings', async () => {
    const yaml = fs.readFileSync(file, 'utf8');
    expect(await checkWorkflowYaml(yaml)).toEqual({ valid: true, errors: [], warnings: [] });
  });

  // Needs Chrome, so it is skipped on machines without one.
  it.skipIf(!hasChrome)(
    'runs every check for real and reports success',
    async () => {
      const task = await TaskFactory.fromContent(
        fs.readFileSync(file, 'utf8'),
        'dependency-check',
        'dependency-check-example',
        { workDir }
      );
      task.setShouldSave(false);
      await task.runClean();

      const report = task.getPipeline().getVariableByName('report')?.getValue();
      expect(report).toContain('All checks passed');
      expect(report).toContain('webp 400x');
      expect(report).toContain('Email sent: false');
      for (const name of ['page.png', 'page.pdf', 'page-small.webp', 'qr.png', 'stock.csv', 'archive.zip']) {
        expect(fs.existsSync(path.join(workDir, name)), name).toBe(true);
      }
    },
    60_000
  );
});
