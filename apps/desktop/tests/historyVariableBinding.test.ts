import { describe, expect, it } from 'vitest';
import { coreValidations, type AppSource } from '@tipeline/schemas';
import { resolveBinding } from '@/utils/appBindings';
import { bindingSyntaxIssue } from '@/utils/bindingSyntax';
import { analyzeApp, type WorkflowCatalog } from '@/utils/appProblems';

// A history runnable reading one list variable from the latest run, then keeping it in
// state as a real list — the way Drupal Ops reads "Check all sites".
const BINDING = '{= result.data[0].value =}';

const source = {
  schemaVersion: 3,
  workflows: { checkAll: { identifier: 'wf-check-all' } },
  state: { sites: [] },
  pages: [
    {
      id: 'main',
      name: 'Main',
      showInMenu: true,
      events: { load: [{ type: 'run', runnable: 'lastCheck' }] },
      runnables: {
        lastCheck: {
          mode: 'history',
          workflow: 'checkAll',
          source: 'variables',
          variableName: 'sites',
          filter: { mode: 'latest', count: 1 },
          onSuccess: [{ type: 'setState', key: 'sites', value: BINDING }],
        },
      },
      components: [
        {
          id: 'sitesTable',
          type: 'table',
          name: 'Sites',
          layout: { x: 0, y: 0, w: 12, h: 20 },
          props: { data: '{= state.sites =}' },
        },
      ],
    },
  ],
};

describe('history runnable: a list variable into state', () => {
  it('resolves to the real list from the first row', () => {
    const sites = [{ url: 'https://example.com', ok: true }];
    const result = { data: [{ name: 'sites', value: sites, pipeline_started_at: '2026-12-19T10:00:00Z' }] };
    expect(resolveBinding(BINDING, { result })).toBe(sites);
  });

  it('is undefined, not an error, when the workflow never ran', () => {
    expect(resolveBinding(BINDING, { result: { data: [] } })).toBeUndefined();
  });

  it('passes the syntax check', () => {
    expect(bindingSyntaxIssue(BINDING)).toBeNull();
  });

  it('is accepted by the schema and reports no problems in the builder', () => {
    const parsed = coreValidations.appObject.parseAppSource(JSON.stringify(source)) as AppSource;
    const catalog: WorkflowCatalog = new Map([
      ['wf-check-all', { name: 'Drupal: Check all sites', variables: [{ name: 'sites', type: 'array', visibility: 'public' } as any] }],
    ]);
    expect(analyzeApp(parsed, catalog)).toEqual([]);
  });
});
