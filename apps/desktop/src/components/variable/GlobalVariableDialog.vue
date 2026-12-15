<script setup lang="ts">
import { ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import Dialog from '@/components/Dialog.vue';
import { Button } from '@/components/ui/button';
import VariableForm from '@/components/variable/VariableForm.vue';
import { useKeyboardShortcuts } from '@/composables/useKeyboardShortcuts';

// Creates or edits a global variable from inside the workflow builder: the same form
// as the Variables page, saved straight to the core. `initialData` in create mode
// fills the form in (a name from a `_global.x` reference, or a workflow variable
// being made global).

const props = withDefaults(
  defineProps<{
    mode?: 'create' | 'edit';
    initialData?: any;
    existingNames?: string[];
    title?: string;
    description?: string;
  }>(),
  { mode: 'create', initialData: undefined, existingNames: () => [], title: undefined, description: undefined }
);

const open = defineModel<boolean>('open', { default: false });
const emit = defineEmits<{ saved: [record: any] }>();

const { t } = useI18n();
const formRef = ref<InstanceType<typeof VariableForm> | null>(null);

// Cmd/Ctrl+S saves, same as the Create / Save button. Exclusive: this dialog can
// open on top of a step's edit dialog, whose own Cmd+S must not fire too.
useKeyboardShortcuts([
  {
    key: 's',
    meta: true,
    exclusive: true,
    enabled: () => open.value,
    handler: () => formRef.value?.submit(),
  },
]);

// The form reads its values once when it mounts; a new key per opening keeps a
// previous variable's values from showing up in the next one.
const formKey = ref(0);
watch(open, (isOpen) => {
  if (isOpen) formKey.value++;
});
</script>

<template>
  <Dialog
    v-model="open"
    :title="title ?? (mode === 'create' ? t('tasks.builder.variablesPanel.newGlobalVariable') : t('variable.editDialog.title'))"
    :description="
      description ??
      (mode === 'create' ? t('variable.newDialog.description') : t('tasks.builder.variablesPanel.globalEditHint'))
    "
  >
    <VariableForm
      :key="formKey"
      ref="formRef"
      :mode="mode"
      :initialData="initialData"
      :existingNames="existingNames"
      @saved="(record) => emit('saved', record)"
      @close="open = false"
    />

    <template #footer>
      <Button @click="formRef?.submit()">
        {{ mode === 'create' ? t('variable.form.create') : t('variable.saveChanges') }}
      </Button>
    </template>
  </Dialog>
</template>
