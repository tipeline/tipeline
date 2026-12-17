// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import { defineComponent, h, ref } from 'vue';
import { mount } from '@vue/test-utils';
import { useWorkflowChanged } from '@/composables/useWorkflowChanged';

// A workflow changed somewhere (the CLI, a hub update, the Assistant, another window): the
// page showing it hears so and reloads it; other workflows' changes are ignored.
function setup(identifier: string) {
  const listeners = new Map<string, (event: unknown, data: any) => void>();
  (window as any).ipcRenderer = {
    on: vi.fn((channel: string, fn: any) => listeners.set(channel, fn)),
    off: vi.fn((channel: string) => listeners.delete(channel)),
  };
  const onChange = vi.fn();
  const id = ref(identifier);
  const wrapper = mount(defineComponent({ setup: () => (useWorkflowChanged(id, onChange), () => h('div')) }));
  const push = (data: any) => listeners.get('task:changed')?.({}, data);
  return { wrapper, onChange, push, listeners, id };
}

describe('useWorkflowChanged', () => {
  it('calls back for its own workflow only, with what changed it', () => {
    const { onChange, push } = setup('wf-1');
    push({ identifier: 'wf-2', origin: 'hub' });
    expect(onChange).not.toHaveBeenCalled();
    push({ identifier: 'wf-1', origin: 'reload' });
    expect(onChange).toHaveBeenCalledWith({ identifier: 'wf-1', origin: 'reload' });
  });

  it('follows a change of workflow on the same page, and stops listening when it goes', () => {
    const { onChange, push, wrapper, id, listeners } = setup('wf-1');
    id.value = 'wf-2';
    push({ identifier: 'wf-2', origin: 'edit' });
    expect(onChange).toHaveBeenCalledTimes(1);
    wrapper.unmount();
    expect(listeners.has('task:changed')).toBe(false);
  });
});
