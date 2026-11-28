// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { ref } from 'vue';

// A secret variable has no value field: it points to a global secret, the environment, or
// what the run is given. A new global secret is made when the form is saved.
const globals = ref<any[]>([]);
vi.mock('@/composables/useQuery', () => ({ useQuery: () => ({ data: globals }) }));
vi.mock('@/utils/invoke', () => ({ invokeCore: vi.fn(async () => ({})) }));

import { invokeCore } from '@/utils/invoke';
import { SEND } from '@/ipc-channels';
import { i18n } from '@/i18n';
import SecretSourceField from '@/components/variable/SecretSourceField.vue';

const mountField = (props: Record<string, unknown> = {}) =>
  mount(SecretSourceField, { props: { variableName: 'apiKey', type: 'string', ...props }, global: { plugins: [i18n] } });
const field = (w: any) => w.vm as unknown as { resolve(): Promise<any> };

beforeEach(() => {
  vi.mocked(invokeCore).mockClear();
  globals.value = [
    { name: 'stripeKey', secret: true },
    { name: 'region', secret: false },
  ];
});

describe('SecretSourceField', () => {
  it('makes a new global secret named after the variable, and points to it', async () => {
    const w = mountField();
    await w.find('input[type="password"]').setValue('sk-123');
    expect(await field(w).resolve()).toEqual({ valueFromGlobal: 'apiKey' });
    expect(invokeCore).toHaveBeenCalledWith(SEND.VARIABLE_NEW, {
      name: 'apiKey',
      type: 'string',
      value: 'sk-123',
      secret: true,
      readonly: false,
    });
  });

  it('asks for a value', async () => {
    const w = mountField();
    expect(await field(w).resolve()).toBeNull();
    await flushPromises();
    expect(w.text()).toContain("Type the secret's value.");
    expect(invokeCore).not.toHaveBeenCalled();
  });

  it('asks for a name no global variable has', async () => {
    const w = mountField({ variableName: 'region' });
    await w.find('input[type="password"]').setValue('x');
    expect(await field(w).resolve()).toBeNull();
    await flushPromises();
    expect(w.text()).toContain('A global variable named region already exists');
    expect(invokeCore).not.toHaveBeenCalled();
  });

  it('keeps pointing to the global secret it already uses', async () => {
    const w = mountField({ initial: { valueFromGlobal: 'stripeKey' } });
    await flushPromises();
    expect(await field(w).resolve()).toEqual({ valueFromGlobal: 'stripeKey' });
    expect(invokeCore).not.toHaveBeenCalled();
  });

  it('reads an environment variable', async () => {
    const w = mountField({ initial: { valueFromEnv: 'API_KEY' } });
    expect(await field(w).resolve()).toEqual({ valueFromEnv: 'API_KEY' });
  });
});
