<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { useRouter } from 'vue-router';
import { useForm } from 'vee-validate';
import { toTypedSchema } from '@/utils/zodTypedSchema';
import * as z from 'zod';
import { coreValidations } from '@tipeline/schemas';
import { invokeCore } from '@/utils/invoke';
import { setAppFileTrust } from '@/utils/appOpen';
import { SEND } from '@/ipc-channels';
import {
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from '@/components/ui/form';
import { Input } from '@/components/ui/input';
import MarkdownTextarea from '@/components/forms/MarkdownTextarea.vue';
import ProjectSelect from '@/components/project/ProjectSelect.vue';
import { useNewItemDefaults } from '@/composables/useNewItemDefaults';

const props = withDefaults(
  defineProps<{
    /** The project it starts in (the one it's created from); the user can change it or add more. */
    project?: string | null;
  }>(),
  { project: null }
);
const emit = defineEmits<{ created: [] }>();

const router = useRouter();
const { t } = useI18n();
const isWaiting = ref(false);
const submitButtonRef = ref<HTMLButtonElement | null>(null);
const selectedProjects = ref<string[]>(props.project ? [props.project] : []);
// The dialog may stay mounted between openings; follow where it was opened from.
watch(() => props.project, (project) => (selectedProjects.value = project ? [project] : []));

// No version field: core always stamps a new app as 1.0.0 (see Core.appNew).
const formSchema = toTypedSchema(
  coreValidations.appObject.appMetaCreationSchema
    .pick({ name: true, description: true })
    // Optional and may be left empty (the shared schema rejects an empty author).
    .extend({ author: z.string().optional() })
);

const defaults = useNewItemDefaults();
const { handleSubmit, setFieldValue, values: formValues, errors } = useForm({
  validationSchema: formSchema,
  initialValues: { name: '', description: '', author: defaults.author() },
});

// With no author saved yet, the OS account's name stands in. It comes from the main process,
// so it lands just after the form opens (unless something was typed by then).
onMounted(async () => {
  const author = await defaults.suggestedAuthor();
  if (author && !formValues.author) setFieldValue('author', author);
});

// Core creates the initial source (one empty page) and stamps version 1.0.0.
const onSubmit = handleSubmit(async (values) => {
  isWaiting.value = true;
  try {
    const response = await invokeCore(SEND.APP_NEW, {
      data: {
        name: values.name,
        description: values.description,
        author: values.author || undefined,
        metadata: {},
      },
    });
    // An app you create may use files anywhere on this computer (installed ones start
    // limited to ~/Tipeline — see the app's Edit dialog, File access).
    await setAppFileTrust(response.identifier, true);
    for (const projectIdentifier of selectedProjects.value) {
      await invokeCore(SEND.PROJECT_ASSIGN_APP, { projectIdentifier, appIdentifier: response.identifier });
    }
    await defaults.rememberAuthor(values.author);
    emit('created');
    // Overview first, then the builder, so the builder's back arrow lands on the new
    // app's overview instead of wherever the dialog was opened from.
    await router.push({ name: 'AppDetail', params: { aid: response.identifier } });
    router.push({ name: 'AppEdit', params: { aid: response.identifier } });
  } finally {
    isWaiting.value = false;
  }
});

// The Create button lives in the dialog footer, outside the <form>.
function triggerSubmit() {
  submitButtonRef.value?.click();
}

// Off while creating or while a field shows an error (an empty, untouched form stays on so
// a click can show what's missing).
const canSubmit = computed(() => !isWaiting.value && Object.keys(errors.value).length === 0);

defineExpose({ submit: triggerSubmit, isWaiting, canSubmit });
</script>

<template>
  <form @submit="onSubmit" class="space-y-4">
    <FormField v-slot="{ componentField }" name="name">
      <FormItem>
        <FormLabel>
          {{ t('apps.form.name') }}<span class="text-destructive"> *</span>
        </FormLabel>
        <FormControl>
          <Input type="text" :placeholder="t('apps.form.namePlaceholder')" v-bind="componentField" />
        </FormControl>
        <FormMessage />
      </FormItem>
    </FormField>

    <FormField v-slot="{ componentField }" name="description">
      <FormItem>
        <FormLabel>
          {{ t('apps.form.description') }}<span class="text-destructive"> *</span>
        </FormLabel>
        <FormControl>
          <MarkdownTextarea
            :placeholder="t('apps.form.descriptionPlaceholder')"
            v-bind="componentField"
          />
        </FormControl>
        <FormMessage />
      </FormItem>
    </FormField>

    <FormField v-slot="{ componentField }" name="author">
      <FormItem>
        <FormLabel>
          {{ t('apps.form.author') }}
          <span class="text-muted-foreground font-normal">{{ t('common.optional') }}</span>
        </FormLabel>
        <FormControl>
          <Input type="text" :placeholder="t('apps.form.authorPlaceholder')" v-bind="componentField" />
        </FormControl>
        <FormMessage />
      </FormItem>
    </FormField>

    <ProjectSelect v-model="selectedProjects" />

    <button ref="submitButtonRef" type="submit" class="hidden" />
  </form>
</template>
