import { describe, expect, it } from 'vitest';
import { keepInputValues } from '@/hub/keepInputValues';

const wf = (...variables: any[]) => ({ name: 'W', pipeline: { variables, actions: [] } });
const values = (source: any) => Object.fromEntries(source.pipeline.variables.map((v: any) => [v.name, v.value]));

describe('keepInputValues', () => {
  it('keeps public and protected inputs with the same name and type', () => {
    const { source, kept } = keepInputValues(
      wf(
        { name: 'a', type: 'string', visibility: 'public', value: 'mine' },
        { name: 'b', type: 'string', visibility: 'protected', value: 'mine too' }
      ),
      wf(
        { name: 'a', type: 'string', visibility: 'public', value: '' },
        { name: 'b', type: 'string', visibility: 'protected', value: 'default' }
      )
    );
    expect(values(source)).toEqual({ a: 'mine', b: 'mine too' });
    expect(kept).toEqual(['a', 'b']);
  });

  it('keeps an empty saved value too: cleared on purpose is still a saved value', () => {
    const { source } = keepInputValues(
      wf({ name: 'a', type: 'string', visibility: 'public', value: '' }),
      wf({ name: 'a', type: 'string', visibility: 'public', value: 'default' })
    );
    expect(values(source)).toEqual({ a: '' });
  });

  it("leaves private variables, outputs, other types and inputs that weren't inputs before", () => {
    const { source, kept } = keepInputValues(
      wf(
        { name: 'p', type: 'string', value: 'mine' },
        { name: 'o', type: 'string', visibility: 'public', output: true, value: 'mine' },
        { name: 't', type: 'string', visibility: 'public', value: '5' },
        { name: 'was', type: 'string', visibility: 'private', value: 'mine' },
        { name: 'now', type: 'string', visibility: 'public', value: 'mine' }
      ),
      wf(
        { name: 'p', type: 'string', value: 'hub' },
        { name: 'o', type: 'string', visibility: 'public', output: true, value: 'hub' },
        { name: 't', type: 'number', visibility: 'public', value: 3 },
        { name: 'was', type: 'string', visibility: 'public', value: 'hub' },
        { name: 'now', type: 'string', visibility: 'private', value: 'hub' },
        { name: 'new', type: 'string', visibility: 'public', value: 'default' }
      )
    );
    expect(values(source)).toEqual({ p: 'hub', o: 'hub', t: 3, was: 'hub', now: 'hub', new: 'default' });
    expect(kept).toEqual([]);
  });

  it("keeps a secret only while it's still secret", () => {
    const { source } = keepInputValues(
      wf(
        { name: 's', type: 'string', visibility: 'public', secret: true, value: 'pw' },
        { name: 'plain', type: 'string', visibility: 'public', secret: true, value: 'pw' },
        { name: 'nowSecret', type: 'string', visibility: 'public', value: 'tok' }
      ),
      wf(
        { name: 's', type: 'string', visibility: 'public', secret: true, value: '' },
        { name: 'plain', type: 'string', visibility: 'public', value: '' },
        { name: 'nowSecret', type: 'string', visibility: 'public', secret: true, value: '' }
      )
    );
    expect(values(source)).toEqual({ s: 'pw', plain: '', nowSecret: 'tok' });
  });

  it('copes with no old source or no variables', () => {
    const next = wf({ name: 'a', type: 'string', visibility: 'public', value: 'd' });
    expect(keepInputValues(null, next).source).toBe(next);
    expect(keepInputValues({}, next).source).toBe(next);
    expect(keepInputValues(wf({ name: 'a', type: 'string', visibility: 'public', value: 'x' }), { name: 'W' } as any).source).toEqual({ name: 'W' });
  });
});
