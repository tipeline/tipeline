// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { createPinia } from 'pinia';
import { createMemoryHistory, createRouter } from 'vue-router';
import { i18n } from '@/i18n';
import TaskDialogActionEdit from '@/components/task/TaskDialogActionEdit.vue';
import TaskPipelineAction from '@/components/task/TaskPipelineAction.vue';

const router = () =>
  createRouter({ history: createMemoryHistory(), routes: [{ path: '/', component: { template: '<div />' } }] });

async function openEditor(step: Record<string, unknown>) {
  const wrapper = mount(TaskDialogActionEdit, {
    props: { open: false, actionParams: null as any, variables: [], globalVariables: [] },
    global: { plugins: [i18n, router(), createPinia()] },
    attachTo: document.body,
  });
  await wrapper.setProps({ actionParams: step, open: true });
  await flushPromises();
  return wrapper;
}

/** Clicks Save and waits for the form to check and close. */
async function save() {
  const button = [...document.body.querySelectorAll('button[type="submit"]')][0] as HTMLButtonElement;
  button.click();
  await flushPromises();
  await new Promise((resolve) => setTimeout(resolve, 20));
  await flushPromises();
}

const nameInput = () => document.body.querySelector('[data-testid="step-name-input"]') as HTMLInputElement;

describe("a step's Name in its settings window", () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });

  it("shows the step's own name, and the action's name as the empty box's hint", async () => {
    await openEditor({ identifier: 'x', group: 'math', name: 'add', label: 'Add the tax', params: { augend: 1, addend: 2 } });
    expect(nameInput().value).toBe('Add the tax');
    expect(nameInput().placeholder).toBeTruthy();
  });

  it("leaves it empty when the saved label is just the action's name", async () => {
    await openEditor({ identifier: 'x', group: 'http', name: 'request', label: 'HTTP Request', params: { url: 'https://x', method: 'get' } });
    expect(nameInput().value).toBe('');
  });

  it('saves the name as the step label, and an empty one removes it', async () => {
    const step: Record<string, any> = { identifier: 'x', group: 'math', name: 'add', label: 'HTTP Request', params: { augend: 1, addend: 2 } };
    await openEditor(step);
    nameInput().value = '  Add the tax ';
    nameInput().dispatchEvent(new Event('input'));
    await save();
    expect(step.label).toBe('Add the tax');

    document.body.innerHTML = '';
    const unnamed: Record<string, any> = { identifier: 'y', group: 'math', name: 'add', label: 'Add the tax', params: { augend: 1, addend: 2 } };
    await openEditor(unnamed);
    nameInput().value = '';
    nameInput().dispatchEvent(new Event('input'));
    await save();
    expect('label' in unnamed).toBe(false);
  });
});

describe("a step's row in the builder", () => {
  const row = (item: Record<string, unknown>) =>
    mount(TaskPipelineAction, { props: { item }, global: { plugins: [i18n, router(), createPinia()] } });

  it('shows the name as the title and the action under it', () => {
    const wrapper = row({ identifier: 'x', group: 'http', name: 'request', label: 'Upload to the reports server', params: { url: 'https://reports.example.invalid/upload', method: 'post' } });
    expect(wrapper.find('[data-testid="step-name"]').text()).toBe('Upload to the reports server');
    expect(wrapper.text()).toContain('HTTP · HTTP Request · ');
    expect(wrapper.text()).toContain('reports.example.invalid');
  });

  it("looks as before without a name of its own", () => {
    const wrapper = row({ identifier: 'x', group: 'http', name: 'request', label: 'HTTP Request', params: { url: 'https://x', method: 'get' } });
    expect(wrapper.find('[data-testid="step-name"]').exists()).toBe(false);
    expect(wrapper.text()).toContain('HTTP · HTTP Request');
  });
});
