// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { createPinia } from 'pinia';
import { i18n } from '@/i18n';
import VariableForm from '@/components/forms/VariableForm.vue';

vi.mock('vue-sonner', () => ({ toast: { error: vi.fn(), warning: vi.fn(), info: vi.fn(), success: vi.fn() } }));

// The workflow's inputs change while its Overview is open (a hub update, a reload): the form
// follows them. A value typed into an input that's still the same (name and type) stays; a
// new input, or one whose type changed, starts from its default; a new required one is checked.
const mountFields = (fields: unknown[]) =>
  mount(VariableForm, {
    props: { fields: fields as any },
    global: { plugins: [i18n, createPinia()], stubs: { codemirror: true } },
  });

async function submit(wrapper: ReturnType<typeof mountFields>) {
  await wrapper.get('form').trigger('submit');
  await flushPromises();
  await new Promise((resolve) => setTimeout(resolve, 20));
  await flushPromises();
  return wrapper.emitted('submit')?.at(-1)?.[0];
}

describe('VariableForm when its fields change', () => {
  it('keeps typed values, gives new and retyped fields their defaults, and checks new rules', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const wrapper = mountFields([
      { type: 'string', name: 'city', value: '', visibility: 'public' },
      { type: 'string', name: 'mode', value: 'a', visibility: 'public' },
    ]);
    await wrapper.findAll('textarea, input')[0].setValue('Lima');
    await flushPromises();

    await wrapper.setProps({
      fields: [
        { type: 'string', name: 'city', value: '', visibility: 'public' },
        { type: 'number', name: 'mode', value: 0, visibility: 'public' },
        { type: 'string', name: 'region', value: 'eu', visibility: 'public' },
        { type: 'string', name: 'who', value: '', required: true, visibility: 'public' },
      ] as any,
    });
    await flushPromises();

    // The new required field is checked: nothing is submitted while it's empty.
    expect(await submit(wrapper)).toBeUndefined();

    await wrapper.setProps({
      fields: [
        { type: 'string', name: 'city', value: '', visibility: 'public' },
        { type: 'number', name: 'mode', value: 0, visibility: 'public' },
        { type: 'string', name: 'region', value: 'eu', visibility: 'public' },
      ] as any,
    });
    await flushPromises();
    expect(await submit(wrapper)).toEqual({ city: 'Lima', mode: 0, region: 'eu' });
  });
});
