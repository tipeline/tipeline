// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { mount } from '@vue/test-utils';
import { defineComponent, reactive } from 'vue';
import { i18n } from '@/i18n';
import StepDestinationField from '@/components/task/StepDestinationField.vue';
import { Select } from '@/components/ui/select';

function mountField(returns: string, taken: { name: string }[] = []) {
  const state = reactive({ destination: '', createNew: false, newName: '', newType: 'string' });
  const wrapper = mount(
    defineComponent({
      components: { StepDestinationField },
      setup: () => ({ state, returns, taken }),
      template: `<StepDestinationField v-model:destination="state.destination" v-model:create-new="state.createNew"
        v-model:new-name="state.newName" v-model:new-type="state.newType"
        :returns="returns" :options="[]" :taken="taken" />`,
    }),
    { global: { plugins: [i18n] } }
  );
  const pickType = (type: string) => wrapper.findComponent(Select).vm.$emit('update:modelValue', type);
  return { wrapper, state, pickType };
}

describe('StepDestinationField', () => {
  it('creates a variable of the known type without asking for it', async () => {
    const { wrapper, state } = mountField('browser', [{ name: 'browser' }]);
    await wrapper.find('#createNewVariable').trigger('click');
    expect(state).toMatchObject({ createNew: true, newName: 'browser1', newType: 'browser' });
    expect(wrapper.findComponent(Select).exists()).toBe(false);
  });

  it('asks for the type when the action can return anything', async () => {
    const { wrapper, state, pickType } = mountField('any', [{ name: 'object' }]);
    await wrapper.find('#createNewVariable').trigger('click');
    expect(state).toMatchObject({ createNew: true, newName: 'string', newType: 'string' });
    pickType('object');
    expect(state).toMatchObject({ newName: 'object1', newType: 'object' });
  });

  it('keeps a name the user wrote when the type changes', async () => {
    const { wrapper, state, pickType } = mountField('any');
    await wrapper.find('#createNewVariable').trigger('click');
    await wrapper.find('input:not([type=checkbox])').setValue('total');
    pickType('number');
    expect(state).toMatchObject({ newName: 'total', newType: 'number' });
  });
});
