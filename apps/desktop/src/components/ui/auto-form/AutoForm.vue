<script setup lang="ts" generic="T extends ZodObjectOrWrapped">
import type { FormContext, GenericObject } from 'vee-validate';
import type { z } from 'zod';
import type { Config, ConfigItem, Dependency, Shape } from './interface';
import { Form } from '@/components/ui/form';
import { toTypedSchema } from '@/utils/zodTypedSchema';
import { computed, toRefs } from 'vue';
import AutoFormField from './AutoFormField.vue';
import { provideDependencies } from './dependencies';
import {
  fieldShapes,
  getObjectFormSchema,
  type ZodObjectOrWrapped,
} from './utils';

const props = defineProps<{
  schema: T;
  form?: FormContext<GenericObject>;
  fieldConfig?: Config<z.infer<T>>;
  dependencies?: Dependency<z.infer<T>>[];
}>();

const emits = defineEmits<{
  submit: [event: z.infer<T>];
}>();

const { dependencies } = toRefs(props);
provideDependencies(dependencies as any);

const shapes = computed(
  () =>
    fieldShapes(getObjectFormSchema(props.schema)) as {
      [key in keyof T]: Shape;
    }
);

const fields = computed(() => {
  // @ts-expect-error ignore {} not assignable to object
  const val: {
    [key in keyof z.infer<T>]: {
      shape: Shape;
      fieldName: string;
      config: ConfigItem;
    };
  } = {};
  for (const key in shapes.value) {
    const shape = shapes.value[key];
    val[key as keyof z.infer<T>] = {
      shape,
      config: props.fieldConfig?.[key] as ConfigItem,
      fieldName: key,
    };
  }
  return val;
});

const formComponent = computed(() => (props.form ? 'form' : Form));
const formComponentProps = computed(() => {
  if (props.form) {
    return {
      onSubmit: props.form.handleSubmit((val) =>
        emits('submit', val as z.infer<T>)
      ),
    };
  } else {
    const formSchema = toTypedSchema(props.schema);
    return {
      keepValues: true,
      validationSchema: formSchema,
      onSubmit: (val: GenericObject) => emits('submit', val as z.infer<T>),
    };
  }
});
</script>

<template>
  <component :is="formComponent" v-bind="formComponentProps" v-slot="{ meta }">
    <slot name="customAutoForm" :fields="fields">
      <template v-for="(shape, key) of shapes" :key="key">
        <slot
          :shape="shape"
          :name="key.toString() as keyof z.infer<T>"
          :field-name="key.toString()"
          :config="fieldConfig?.[key as keyof typeof fieldConfig] as ConfigItem"
        >
          <AutoFormField
            :config="
              fieldConfig?.[key as keyof typeof fieldConfig] as ConfigItem
            "
            :field-name="key.toString()"
            :shape="shape"
          />
        </slot>
      </template>
    </slot>

    <slot :shapes="shapes" :meta="meta" />
  </component>
</template>
