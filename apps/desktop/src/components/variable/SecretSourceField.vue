<script setup lang="ts">
/**
 * Where a secret variable's value comes from. A secret is never saved in the workflow (it
 * travels: versions, exports, the hub), so instead of a value field it points to a global
 * secret (an existing one, or one made here), an environment variable, or the value the run
 * is given when it starts. The form saves it with `resolve()`.
 */
import { computed, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { coreValidations } from '@tipeline/schemas';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import VariableComponent from '@/components/variable/VariableComponent.vue';
import { useQuery } from '@/composables/useQuery';
import { invokeCore } from '@/utils/invoke';
import { SEND } from '@/ipc-channels';
import { parseArrayVariableText, parseLenientJsonObject } from '@/utils/lenientJson';

type TypeOption = (typeof coreValidations.varObject.typeOptions)[number];
export type SecretSource = { valueFromGlobal?: string; valueFromEnv?: string };

const props = defineProps<{
  /** The workflow variable's name: the new global secret's name to start with. */
  variableName: string;
  type: TypeOption;
  /** What the variable already points to, when editing. */
  initial?: SecretSource;
}>();

const { t } = useI18n();
const NEW = '__new__';

const mode = ref<'global' | 'env' | 'run'>(
  props.initial?.valueFromEnv ? 'env' : props.initial?.valueFromGlobal ? 'global' : 'global'
);
const { data: globals } = useQuery<any[]>(SEND.VARIABLE_LIST);
const secretGlobals = computed(() => (globals.value ?? []).filter((g: any) => g.secret));

const chosenGlobal = ref<string>(props.initial?.valueFromGlobal ?? NEW);
const newName = ref(props.variableName);
const newValue = ref<any>(props.type === 'boolean' ? false : '');
const envName = ref(props.initial?.valueFromEnv ?? '');
const error = ref('');

// Until someone types a name, the new global follows the variable's name.
const nameTouched = ref(false);
watch(
  () => props.variableName,
  (name) => {
    if (!nameTouched.value) newName.value = name;
  }
);

const NAME_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9_]*$/;

/** Checks the choice and, for a new global secret, creates it. What the variable points to, or null with `error` set. */
async function resolve(): Promise<SecretSource | null> {
  error.value = '';
  if (mode.value === 'run') return {};
  if (mode.value === 'env') {
    if (!envName.value.trim()) {
      error.value = t('variable.form.secretSource.envRequired');
      return null;
    }
    return { valueFromEnv: envName.value.trim() };
  }
  if (chosenGlobal.value !== NEW) return { valueFromGlobal: chosenGlobal.value };

  const name = newName.value.trim();
  if (!NAME_PATTERN.test(name)) {
    error.value = t('variable.form.secretSource.namePattern');
    return null;
  }
  if ((globals.value ?? []).some((g: any) => g.name === name)) {
    error.value = t('variable.form.secretSource.nameTaken', { name });
    return null;
  }
  const empty = newValue.value === '' || newValue.value === null || newValue.value === undefined;
  if (empty && props.type !== 'boolean') {
    error.value = t('variable.form.secretSource.valueRequired');
    return null;
  }
  let value = newValue.value;
  if (props.type === 'object' && typeof value === 'string') value = parseLenientJsonObject(value) ?? value;
  if (props.type === 'array' && typeof value === 'string') value = parseArrayVariableText(value) ?? value;
  try {
    await invokeCore(SEND.VARIABLE_NEW, JSON.parse(JSON.stringify({ name, type: props.type, value, secret: true, readonly: false })));
  } catch (err: any) {
    error.value = err?.message ?? String(err);
    return null;
  }
  return { valueFromGlobal: name };
}

defineExpose({ resolve });
</script>

<template>
  <div class="space-y-3 rounded-lg border p-3">
    <div>
      <label class="text-sm font-medium">{{ t('variable.form.secretSource.label') }}</label>
      <p class="text-xs text-muted-foreground">{{ t('variable.form.secretSource.description') }}</p>
    </div>

    <Select v-model="mode">
      <SelectTrigger><SelectValue /></SelectTrigger>
      <SelectContent>
        <SelectItem value="global">{{ t('variable.form.secretSource.global') }}</SelectItem>
        <SelectItem value="env">{{ t('variable.form.secretSource.env') }}</SelectItem>
        <SelectItem value="run">{{ t('variable.form.secretSource.run') }}</SelectItem>
      </SelectContent>
    </Select>

    <template v-if="mode === 'global'">
      <Select v-model="chosenGlobal">
        <SelectTrigger><SelectValue /></SelectTrigger>
        <SelectContent>
          <SelectItem :value="NEW">{{ t('variable.form.secretSource.newGlobal') }}</SelectItem>
          <SelectItem v-for="g in secretGlobals" :key="g.name" :value="g.name">{{ g.name }}</SelectItem>
        </SelectContent>
      </Select>
      <div v-if="chosenGlobal === NEW" class="space-y-2">
        <Input
          v-model="newName"
          :placeholder="t('variable.form.secretSource.newName')"
          @input="nameTouched = true"
        />
        <VariableComponent
          :type="type"
          :model-value="newValue"
          :secret="true"
          :placeholder="t('variable.form.secretSource.newValue')"
          @update:model-value="(v) => (newValue = v)"
        />
        <p class="text-xs text-muted-foreground">{{ t('variable.form.secretSource.newHint') }}</p>
      </div>
    </template>

    <Input v-else-if="mode === 'env'" v-model="envName" :placeholder="t('variable.form.secretSource.envName')" />

    <p v-else class="text-xs text-muted-foreground">{{ t('variable.form.secretSource.runHint') }}</p>

    <p v-if="error" class="text-xs text-destructive">{{ error }}</p>
  </div>
</template>
