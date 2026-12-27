<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import { coreValidations } from '@tipeline/schemas';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { suggestVariableName } from '@/utils/suggestVariableName';

// Where a step's result is saved: an existing variable, or a new one that the dialog
// creates on save. An action that can return anything ('any', e.g. Run Script) lists
// every variable and asks for the new variable's type.
const props = defineProps<{
  returns: string;
  /** The variables the result can be saved in, globals included. */
  options: { name: string; type?: string }[];
  /** The names a new variable must not reuse. */
  taken: { name: string }[];
}>();

const destination = defineModel<string>('destination', { default: '' });
const createNew = defineModel<boolean>('createNew', { default: false });
const newName = defineModel<string>('newName', { default: '' });
const newType = defineModel<string>('newType', { default: 'string' });

const { t } = useI18n();
const { typeOptions } = coreValidations.varObject;

const asksType = computed(() => props.returns === 'any');
const choices = computed(() =>
  asksType.value ? props.options : props.options.filter((v) => v.type === props.returns)
);

function onToggle(checked: boolean | 'indeterminate') {
  createNew.value = checked === true;
  // Not createNew.value: a model only changes once the parent has rendered again.
  if (checked !== true) return;
  const type = asksType.value ? 'string' : props.returns;
  newType.value = type;
  newName.value = suggestVariableName(type, props.taken);
}

// The suggested name follows the type until the user writes their own.
function onTypeChange(type: unknown) {
  if (typeof type !== 'string' || !type) return;
  const untouched = !newName.value.trim() || newName.value === suggestVariableName(newType.value, props.taken);
  newType.value = type;
  if (untouched) newName.value = suggestVariableName(type, props.taken);
}
</script>

<template>
  <div class="space-y-2">
    <div class="flex items-center justify-between gap-2">
      <Label>{{ t('actionEdit.destination') }}</Label>
      <div class="flex items-center gap-2">
        <Checkbox id="createNewVariable" :model-value="createNew" @update:model-value="onToggle" />
        <Label for="createNewVariable" class="font-normal text-xs text-muted-foreground">
          {{ t('actionEdit.createNewVariable') }}
        </Label>
      </div>
    </div>
    <template v-if="createNew">
      <div class="flex items-center gap-2">
        <Input
          v-model="newName"
          class="min-w-0 flex-1"
          :placeholder="t('actionEdit.newVariableNamePlaceholder')"
        />
        <Select v-if="asksType" :model-value="newType" @update:model-value="onTypeChange">
          <SelectTrigger class="w-40 shrink-0" :aria-label="t('actionEdit.newVariableType')">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem v-for="option in typeOptions" :key="option" :value="option">{{ option }}</SelectItem>
          </SelectContent>
        </Select>
      </div>
      <p v-if="asksType" class="text-xs text-muted-foreground">{{ t('actionEdit.newVariableTypeHint') }}</p>
    </template>
    <Select v-else v-model="destination">
      <SelectTrigger class="w-full">
        <SelectValue :placeholder="t('actionEdit.destinationNone')" />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value="__none__">{{ t('actionEdit.destinationNone') }}</SelectItem>
        <SelectItem v-for="v in choices" :key="v.name" :value="v.name">
          {{ v.name }}
          <span class="ml-1 text-xs text-muted-foreground">({{ v.type }})</span>
        </SelectItem>
      </SelectContent>
    </Select>
  </div>
</template>
