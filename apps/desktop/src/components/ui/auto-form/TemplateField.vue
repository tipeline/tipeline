<script setup lang="ts">
import type { Ref } from 'vue'
import { computed, inject, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import ExpressionInput from '@/components/ExpressionInput.vue'
import { useVariableSuggestions } from '@/composables/useVariableSuggestions'
import type { ExpressionAnalyzer, ExpressionReference } from '@/utils/expressionField'
import { bindingSyntaxIssue, bindingSyntaxMessage } from '@/utils/bindingSyntax'
import {
  findVariableReferenceTokens,
  isKnownVariableName,
  localTemplateBindings,
  textWrappedValueReference,
} from '@/utils/templateReferences'
import { coreValidations } from '@tipeline/schemas'
import GlobalVariableDialog from '@/components/variable/GlobalVariableDialog.vue'
import FieldAssistButton from '@/components/agent/FieldAssistButton.vue'
import { FIELD_ASSIST_PANEL } from '@/utils/fieldAssist'
import Dialog from '@/components/Dialog.vue'
import NewVariableForm from '@/components/forms/NewVariableForm.vue'
import { Button } from '@/components/ui/button'
import { GLOBAL_VARIABLE_CATALOG, findGlobalReferences } from '@/utils/globalVariableCatalog'

// A workflow action param that can reference task variables: ExpressionInput (the same
// field the app builder uses for bindings) fed with the variables the action editor
// provides. The value stays a plain string — nothing here changes the schema, IPC
// payload, or how core resolves variables.
//
// `valueField` marks a param that holds a value rather than text (see ExpressionInput):
// picks insert `{= path =}`, and a whole `{{ x }}` on a list, object, number… variable
// is flagged — it would reach the action as text — with a button that switches it.

const props = withDefaults(
  defineProps<{
    // Usually a string, but a YAML-authored param can hold a number, boolean or
    // object (e.g. a condition's `secondOperand: 3`) — shown as its text below.
    modelValue: unknown
    multiline?: boolean
    disabled?: boolean
    placeholder?: string
    valueField?: boolean
    /** The step field itself, not a part of one: gets the Assistant's sparkle when it has one. */
    assist?: boolean
    /** Only variables of this type are offered by the `{}` menu and autocomplete. */
    variableType?: string | string[]
  }>(),
  { multiline: false, disabled: false, placeholder: '', valueField: false, variableType: undefined }
)

const emit = defineEmits<{
  'update:modelValue': [value: string]
}>()

const { t } = useI18n()

// The field edits text: a number or boolean shows as its text and an object as JSON.
// The stored value only becomes a string once it's edited.
const text = computed(() => {
  const value = props.modelValue
  if (value === null || value === undefined) return ''
  if (typeof value === 'string') return value
  if (typeof value === 'object') return JSON.stringify(value)
  return String(value)
})
// The field also reports its text when it loses focus; only an edit is written, so
// clicking through a field never turns a number, list or object into text (or a list a
// parent shows as an empty field into '').
function onInput(v: string) {
  if (v !== text.value) emit('update:modelValue', v)
}

const taskVariables = inject<Ref<{ name: string; type: string }[]> | null>('taskVariables', null)

// The variables (and the fields inside object/list ones) the field's type takes.
const suggestions = useVariableSuggestions(() => props.variableType)

const wrapped = computed(() =>
  props.valueField && taskVariables ? textWrappedValueReference(text.value, taskVariables.value) : null
)

function useRawReference() {
  if (wrapped.value) emit('update:modelValue', `{= ${wrapped.value.path} =}`)
}

// A `_global.x` that no global variable answers to (and no step in this workflow writes)
// reads as empty at runtime, like any other unknown name. Inside the workflow builder the
// field offers to create it on the spot. Outside it nothing is provided and nothing is checked.
const globalCatalog = inject(GLOBAL_VARIABLE_CATALOG, null)
const assistPanel = inject(FIELD_ASSIST_PANEL, null)

function missingGlobals(value: string) {
  const known = globalCatalog?.knownNames.value
  if (!known) return []
  return findGlobalReferences(value, findVariableReferenceTokens(value)).filter((g) => !known.has(g.name))
}

const missingGlobalNames = computed(() => [...new Set(missingGlobals(text.value).map((g) => g.name))])

// The new global takes the field's type when it asks for exactly one a global can hold.
const GLOBAL_TYPES = new Set<string>(coreValidations.varObject.globalTypeOptions)
const createGlobalOpen = ref(false)
const createGlobalData = ref<{ name: string; type: string } | undefined>()

function openCreateGlobal(name: string) {
  const wanted = props.variableType
  const type = typeof wanted === 'string' && GLOBAL_TYPES.has(wanted) ? wanted : 'string'
  createGlobalData.value = { name, type }
  createGlobalOpen.value = true
}

function onGlobalCreated() {
  globalCatalog?.refresh()
}

// The same for a workflow variable: inside the step dialog, a name nothing answers to
// can be created from here. The dialog adds it when the step is saved, like the loop
// fields' "new variable" option, so cancelling the step leaves nothing behind.
type RegisterPending = (key: string, name: string, type: string, variable?: any) => void
const registerPendingVariable = inject<RegisterPending | null>('registerPendingVariable', null)

const missingLocalNames = computed(() => {
  if (!registerPendingVariable || !taskVariables) return []
  const known = new Set(taskVariables.value.map((v) => v.name))
  const local = localTemplateBindings(text.value)
  const names = findVariableReferenceTokens(text.value)
    .map((token) => token.name)
    .filter((name) => !name.startsWith('_') && !local.has(name) && !isKnownVariableName(name, known))
  return [...new Set(names)]
})

const createLocalOpen = ref(false)
const createLocalName = ref('')
const createLocalFormRef = ref<InstanceType<typeof NewVariableForm> | null>(null)
// The form reads its values when it mounts; a new key per opening starts it fresh.
const createLocalKey = ref(0)

function openCreateLocal(name: string) {
  createLocalName.value = name
  createLocalKey.value++
  createLocalOpen.value = true
}

function onLocalCreated(payload: any) {
  registerPendingVariable?.(`create:${payload.name}`, payload.name, payload.type, payload)
  createLocalOpen.value = false
}

// core's Liquid instance runs with strictVariables: false (parseParams.ts), so a
// reference to a variable that doesn't exist doesn't error at runtime — it silently
// resolves to an empty string. Nothing else catches that, so this is the only warning
// a typo like `{{ varDontExist }}` will ever get.
const analyze = computed<ExpressionAnalyzer>(() => {
  const knownNames = taskVariables ? new Set(taskVariables.value.map((v) => v.name)) : null
  return (text) => {
    const localNames = localTemplateBindings(text)
    const refs: ExpressionReference[] = findVariableReferenceTokens(text).map((token) => ({
      from: token.from,
      to: token.to,
      issue:
        isKnownVariableName(token.name, knownNames) || localNames.has(token.name)
          ? null
          : // A warning, not an error: the name may come from somewhere this editor can't
            // see (a For Each item, a step not run yet), so it never blocks saving.
            { severity: 'warning' as const, message: t('expressionInput.unknownVariable', { name: token.name }) },
    }))
    for (const g of missingGlobals(text))
      refs.push({
        from: g.from,
        to: g.to,
        issue: { severity: 'warning', message: t('expressionInput.unknownGlobal', { name: g.name }) },
      })
    // A malformed one fails the action when it runs.
    const syntax = bindingSyntaxIssue(text)
    if (syntax)
      refs.push({ from: syntax.from, to: syntax.to, issue: { severity: 'error', message: bindingSyntaxMessage(t, syntax) } })
    const asText = props.valueField && knownNames ? textWrappedValueReference(text, taskVariables!.value) : null
    if (asText)
      refs.push({
        from: asText.from,
        to: asText.to,
        issue: { severity: 'warning', message: t('expressionInput.valueAsText', { name: asText.path, type: asText.type }) },
      })
    return refs
  }
})
</script>

<template>
  <div class="min-w-0">
    <ExpressionInput
      :model-value="text"
      :suggestions="suggestions"
      :analyze="analyze"
      :multiline="multiline"
      :rows="4"
      :disabled="disabled"
      :placeholder="placeholder"
      :value-field="valueField"
      field-class="font-mono"
      @update:model-value="onInput"
    >
      <template v-if="assist && assistPanel?.available.value" #actions>
        <FieldAssistButton class="size-6" :icon-size="14" />
      </template>
    </ExpressionInput>
    <p v-if="wrapped && !disabled" class="mt-1 flex flex-wrap items-center gap-x-2 text-xs text-amber-600 dark:text-amber-400">
      <span>{{ t('expressionInput.valueAsTextHint', { type: wrapped.type }) }}</span>
      <button type="button" class="font-medium underline underline-offset-2 hover:no-underline" @click="useRawReference">
        {{ t('expressionInput.valueAsTextFix', { raw: `{= ${wrapped.path} =}` }) }}
      </button>
    </p>
    <p
      v-for="name in disabled ? [] : missingGlobalNames"
      :key="name"
      class="mt-1 flex flex-wrap items-center gap-x-2 text-xs text-amber-600 dark:text-amber-400"
    >
      <span>{{ t('expressionInput.unknownGlobal', { name }) }}</span>
      <button type="button" class="font-medium underline underline-offset-2 hover:no-underline" @click="openCreateGlobal(name)">
        {{ t('expressionInput.createGlobal') }}
      </button>
    </p>
    <p
      v-for="name in disabled ? [] : missingLocalNames"
      :key="`local:${name}`"
      class="mt-1 flex flex-wrap items-center gap-x-2 text-xs text-amber-600 dark:text-amber-400"
    >
      <span>{{ t('expressionInput.unknownVariable', { name }) }}</span>
      <button type="button" class="font-medium underline underline-offset-2 hover:no-underline" @click="openCreateLocal(name)">
        {{ t('expressionInput.createVariable') }}
      </button>
    </p>
    <Dialog
      v-if="registerPendingVariable"
      v-model="createLocalOpen"
      :title="t('tasks.builder.variablesPanel.newVariable')"
      :description="t('expressionInput.newVariableHint')"
    >
      <NewVariableForm
        :key="createLocalKey"
        ref="createLocalFormRef"
        :variables="taskVariables ?? []"
        :initialName="createLocalName"
        :initialType="typeof variableType === 'string' ? variableType : undefined"
        @onSubmit="onLocalCreated"
        @close="createLocalOpen = false"
      />
      <template #footer>
        <Button @click="createLocalFormRef?.submit()">{{ t('variable.form.create') }}</Button>
      </template>
    </Dialog>
    <GlobalVariableDialog
      v-if="globalCatalog"
      v-model:open="createGlobalOpen"
      mode="create"
      :initialData="createGlobalData"
      :existingNames="globalCatalog.existingNames.value"
      @saved="onGlobalCreated"
    />
  </div>
</template>
