import { describe, expect, it } from 'vitest';
import { assertCallerMaySave, runWithCallerLimits } from '@/policy/CallerLimits';
import { runHandler } from '@engine/ITransport';

const workflow = (steps: Array<{ group: string; name: string }>) =>
  JSON.stringify({ name: 'W', pipeline: { actions: steps.map((s) => ({ ...s, params: {} })) } });
const PROGRAM = workflow([{ group: 'system', name: 'runApplication' }]);
const SSH = workflow([{ group: 'flow', name: 'simpleLoop' }, { group: 'ssh', name: 'exec' }]);
const PLAIN = workflow([{ group: 'string', name: 'toUpperCase' }]);
const limited = { limits: { denyCapabilities: ['programs', 'remote'] } };

describe('caller limits', () => {
  it('without limits, anything can be saved', async () => {
    await expect(assertCallerMaySave(PROGRAM)).resolves.toBeUndefined();
  });

  it('refuses a workflow that can do what the caller may not', async () => {
    await expect(runWithCallerLimits(limited, () => assertCallerMaySave(PROGRAM))).rejects.toThrow(
      /can't save a workflow that can run programs on this computer: your role doesn't allow it/
    );
    await expect(runWithCallerLimits(limited, () => assertCallerMaySave(SSH))).rejects.toThrow(/connect to servers and databases/);
    await expect(runWithCallerLimits(limited, () => assertCallerMaySave(PLAIN))).resolves.toBeUndefined();
  });

  it('keeps the limits through everything a message handler awaits', async () => {
    let outcome: unknown;
    await new Promise<void>((done) => {
      runHandler(
        'taskNew',
        async () => {
          await new Promise((r) => setTimeout(r, 5));
          try {
            await assertCallerMaySave(PROGRAM);
            outcome = 'saved';
          } catch (err: any) {
            outcome = err.message;
          }
          done();
        },
        limited,
        null
      );
    });
    expect(outcome).toMatch(/your role doesn't allow it/);
  });

  it('ignores capabilities it does not know', async () => {
    await expect(
      runWithCallerLimits({ limits: { denyCapabilities: ['teleport'] } }, () => assertCallerMaySave(PROGRAM))
    ).resolves.toBeUndefined();
  });
});
