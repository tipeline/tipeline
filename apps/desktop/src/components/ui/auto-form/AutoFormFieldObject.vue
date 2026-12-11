<script setup lang="ts" generic="T extends ZodRawShape">
import type { ZodObject, ZodRawShape } from 'zod'
import type { Config, ConfigItem, Shape } from './interface'
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from '@/components/ui/accordion'
import { FormItem } from '@/components/ui/form'
import { FieldContextKey, useField } from 'vee-validate'
import { computed, provide } from 'vue'
import AutoFormField from './AutoFormField.vue'
import AutoFormLabel from './AutoFormLabel.vue'
import { useOpenWhenFilled } from './useOpenWhenFilled'
import { beautifyObjectName, fieldShapes, getBaseSchema } from './utils'

const props = defineProps<{
  fieldName: string
  required?: boolean
  config?: Config<T>
  schema?: ZodObject<T>
  disabled?: boolean
}>()

const shapes = computed(() => {
  if (!props.schema)
    return
  const base = getBaseSchema(props.schema as any) as any
  if (!base?.shape)
    return
  return fieldShapes(base, { keepWrapped: true }) as { [key in keyof T]: Shape }
})

const fieldContext = useField(props.fieldName)
const { open, setOpen } = useOpenWhenFilled(fieldContext.value)
// @ts-expect-error ignore missing `id`
provide(FieldContextKey, fieldContext)
</script>

<template>
  <section>
    <slot v-bind="props">
      <Accordion
        type="single"
        as-child
        class="w-full"
        collapsible
        :disabled="disabled"
        :model-value="open ? fieldName : ''"
        @update:model-value="(v) => setOpen(v === fieldName)"
      >
        <FormItem>
          <AccordionItem :value="fieldName" class="border-none bg-muted/50 rounded-md px-2">
            <AccordionTrigger>
              <AutoFormLabel class="text-base" :required="required">
                {{ schema?.description || beautifyObjectName(fieldName) }}
              </AutoFormLabel>
            </AccordionTrigger>
            <AccordionContent class="p-1 space-y-5">
              <template v-for="(shape, key) in shapes" :key="key">
                <AutoFormField
                  :config="config?.[key as keyof typeof config] as ConfigItem"
                  :field-name="`${fieldName}.${key.toString()}`"
                  :label="key.toString()"
                  :shape="shape"
                />
              </template>
            </AccordionContent>
          </AccordionItem>
        </FormItem>
      </Accordion>
    </slot>
  </section>
</template>
