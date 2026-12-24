<script setup lang="ts">
import { useI18n } from 'vue-i18n';
import { Switch } from '@/components/ui/switch';

interface Props {
  modelValue: boolean;
  showLabel?: boolean;
}

const props = withDefaults(defineProps<Props>(), {
  showLabel: true,
});

const emit = defineEmits<{ 'update:modelValue': [value: boolean] }>();
const { t } = useI18n();
</script>

<template>
  <div class="flex items-center space-x-2">
    <Switch :model-value="!!modelValue" @update:model-value="(v: boolean) => emit('update:modelValue', v)" />
    <!-- The value, not a caption: a switch that's off next to "True" read as "always true". -->
    <label v-if="showLabel" class="text-sm">{{ modelValue ? t('variable.form.trueLabel') : t('variable.form.falseLabel') }}</label>
  </div>
</template>
