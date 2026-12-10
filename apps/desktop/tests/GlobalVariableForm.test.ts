// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { createPinia } from 'pinia';
import { i18n } from '@/i18n';

const invokeCore = vi.fn();
const toastError = vi.fn();
vi.mock('@/utils/invoke', () => ({ invokeCore: (...args: unknown[]) => invokeCore(...args) }));
vi.mock('@/components/ui/sonner', () => ({
  toast: Object.assign(vi.fn(), { error: (...args: unknown[]) => toastError(...args) }),
}));

import VariableForm from '@/components/variable/VariableForm.vue';

const mountForm = (existingNames?: string[]) =>
  mount(VariableForm, {
    props: { mode: 'create', existingNames },
    global: { plugins: [i18n, createPinia()], stubs: { codemirror: true } },
  });

async function fillAndSubmit(wrapper: ReturnType<typeof mountForm>, name: string) {
  await wrapper.get('input[type="text"]').setValue(name);
  await flushPromises();
  await wrapper.get('form').trigger('submit');
  await flushPromises();
}

describe('global VariableForm', () => {
  beforeEach(() => {
    invokeCore.mockReset();
    toastError.mockReset();
  });

  it('stops a name that is already taken before calling the core', async () => {
    const wrapper = mountForm(['api_key']);
    await fillAndSubmit(wrapper, 'api_key');

    await vi.waitFor(() =>
      expect(wrapper.text()).toContain(i18n.global.t('variable.form.nameDuplicate'))
    );
    expect(invokeCore).not.toHaveBeenCalled();
    expect(wrapper.emitted('close')).toBeFalsy();
  });

  it('keeps the form open and shows the error when the core refuses', async () => {
    invokeCore.mockRejectedValueOnce(new Error('UNIQUE constraint failed: global_variable.name'));
    const wrapper = mountForm();
    await fillAndSubmit(wrapper, 'api_key');

    await vi.waitFor(() => expect(toastError).toHaveBeenCalledOnce());
    expect(invokeCore).toHaveBeenCalledOnce();
    expect(wrapper.emitted('saved')).toBeFalsy();
    expect(wrapper.emitted('close')).toBeFalsy();
  });

  it('reports the saved record, then closes', async () => {
    invokeCore.mockResolvedValueOnce({ name: 'base_url', identifier: 'abc' });
    const wrapper = mountForm(['api_key']);
    await fillAndSubmit(wrapper, 'base_url');

    await vi.waitFor(() => expect(wrapper.emitted('close')).toBeTruthy());
    expect(invokeCore.mock.calls[0][1]).toMatchObject({ name: 'base_url', type: 'string' });
    expect(wrapper.emitted('saved')?.[0]?.[0]).toMatchObject({ name: 'base_url' });
    expect(wrapper.emitted('close')).toBeTruthy();
  });
});
