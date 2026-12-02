// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import { flushPromises, mount } from '@vue/test-utils';
import { i18n } from '@/i18n';
import AppInstallConflictsDialog, { type AppInstallCheck } from '@/components/app/AppInstallConflictsDialog.vue';

const match = (identifier: string, name: string, extra: Record<string, unknown> = {}) => ({
  identifier,
  name,
  version: '1.0.0',
  createdAt: '2026-12-01',
  sameFile: true,
  edited: true,
  ...extra,
});

// The PDF viewer app installed before; Make Invoice PDF was edited since; the other
// workflow is the same as the installed one.
const CHECK: AppInstallCheck = {
  app: { name: 'PDF Viewer', matches: [{ identifier: 'app-1', name: 'PDF Viewer', version: '1.0.0', createdAt: '2026-12-02 06:01:34' }] },
  workflows: [
    { alias: 'invoice', file: 'make-invoice-pdf.yml', name: 'Make Invoice PDF', version: '1.0.0', reuse: null, matches: [match('wf-1', 'Make Invoice PDF')] },
    { alias: 'list', file: 'list.yml', name: 'List', version: null, reuse: 'wf-2', matches: [] },
  ],
};

let wrapper: ReturnType<typeof mount> | null = null;
beforeEach(() => setActivePinia(createPinia()));
afterEach(() => {
  wrapper?.unmount();
  wrapper = null;
});

async function openDialog(check: AppInstallCheck = CHECK) {
  wrapper = mount(AppInstallConflictsDialog, {
    props: { fileName: 'pdf-viewer.yml', check, open: false },
    global: { plugins: [i18n] },
    attachTo: document.body,
  });
  await wrapper.setProps({ open: true });
  await flushPromises();
}

const body = () => document.body;
const click = async (selector: string) => {
  (body().querySelector(selector) as HTMLElement).click();
  await flushPromises();
};
const install = async () => {
  ([...body().querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Install') as HTMLElement).click();
  await flushPromises();
  return (wrapper!.emitted('install') ?? []).at(-1)?.[0];
};

describe('AppInstallConflictsDialog', () => {
  it('shows the app, the changed workflow and the identical one', async () => {
    await openDialog();
    const text = body().textContent ?? '';
    expect(text).toContain('App “PDF Viewer”');
    expect(text).toContain('Workflow “Make Invoice PDF v1.0.0”');
    expect(text).toContain('Installed from this same file, edited since');
    expect(text).toContain('Workflow “List”');
    expect(text).toContain('Already installed, the same as in the file. The app shares it.');
  });

  it('by default replaces the app and keeps the installed workflow', async () => {
    await openDialog();
    expect(await install()).toEqual({ app: { replace: 'app-1' }, workflows: { invoice: { use: 'wf-1' }, list: { use: 'wf-2' } } });
  });

  it('sends each other choice', async () => {
    await openDialog();
    await click('[role="radio"][value="copy"]');
    await click('[role="radio"][value="replace:wf-1"]');
    expect(await install()).toEqual({ app: 'copy', workflows: { invoice: { replace: 'wf-1' }, list: { use: 'wf-2' } } });

    // The copy options: app, Make Invoice PDF, List.
    const copies = [...body().querySelectorAll('[role="radio"][value="copy"]')] as HTMLElement[];
    copies[1].click();
    copies[2].click();
    await flushPromises();
    expect(await install()).toEqual({ app: 'copy', workflows: { invoice: 'copy', list: 'copy' } });
  });

  it('tells apart two installed apps with the same name by when each was installed', async () => {
    const second = { identifier: 'app-2', name: 'PDF Viewer', version: '1.0.0', createdAt: '2026-12-03 10:00:00' };
    await openDialog({ ...CHECK, app: { ...CHECK.app, matches: [...CHECK.app.matches, second] } });
    const text = body().textContent ?? '';
    expect(text).toContain('Replace the one installed Dec 2, 2026');
    expect(text).toContain('Replace the one installed Dec 3, 2026');
    await click('[role="radio"][value="replace:app-2"]');
    expect((await install()).app).toEqual({ replace: 'app-2' });
  });

  it('leaves the app out when no installed app has its name', async () => {
    await openDialog({ ...CHECK, app: { name: 'PDF Viewer', matches: [] } });
    expect(body().textContent).not.toContain('App “PDF Viewer”');
    expect(await install()).toEqual({ workflows: { invoice: { use: 'wf-1' }, list: { use: 'wf-2' } } });
  });
});
