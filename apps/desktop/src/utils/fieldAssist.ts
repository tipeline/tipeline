import type { ComputedRef, InjectionKey, Ref } from 'vue';
import { fieldEditText, fieldEditValue, isWholeReference, type FieldEditKind } from '@tipeline/agent/field-value';
import { maskWorkflowSource } from '@tipeline/agent/workflow-context';
import { restoreHidden } from '@tipeline/agent/workflow-change';
import type { ConfigItem } from '@/components/ui/auto-form/interface';
import { valuePaths } from '@/utils/expressionField';

/**
 * The sparkle on a step's code and text fields: which fields have it, and how a field's value
 * becomes the text the Assistant rewrites and back.
 */

/** Regular expression params by action; the other `pattern` params are exact text. */
const REGEX_ACTIONS = new Set(['match', 'search', 'words', 'containsRegex']);

/** What a step's field holds, or null for one the Assistant doesn't rewrite (numbers, choices, names…). */
export function assistKind(group: string, name: string, field: string, config?: ConfigItem): FieldEditKind | null {
  if (config?.component === 'codemirror') {
    if (config.language === 'sql') return 'sql';
    return group === 'script' ? 'script' : null;
  }
  if (config?.component === 'codemirror-template') return 'template';
  if (config?.component === 'record') return config.anyJson ? 'json' : null;
  if (field === 'url' && name === 'request' && (group === 'api' || group === 'http')) return 'template';
  if (field === 'pattern' && group === 'string' && REGEX_ACTIONS.has(name)) return 'regex';
  if (field === 'expression' && group === 'flow' && name === 'switchConditional') return 'expression';
  return null;
}

/** A body holding text that isn't JSON (a form, XML) is rewritten as text. */
export function kindOfValue(kind: FieldEditKind, value: unknown): FieldEditKind {
  return kind === 'json' && typeof value === 'string' && value.trim() && !isWholeReference(value) ? 'text' : kind;
}

export interface AssistStep {
  identifier: string;
  group: string;
  name: string;
  params: Record<string, any>;
}

const stepSource = (step: AssistStep) => ({ pipeline: { actions: [step] } });

/** The step with credentials written in its settings hidden: what leaves the window. */
export function maskedStep(step: AssistStep): AssistStep {
  return maskWorkflowSource(stepSource(step)).pipeline.actions[0];
}

/** The field's text as it is sent and compared: credentials hidden. */
export function maskedFieldText(step: AssistStep, field: string): string {
  return fieldEditText(maskedStep(step).params[field]);
}

/** The setting's new value, hidden credentials put back; null when one isn't where it was. */
export function appliedFieldValue(step: AssistStep, field: string, kind: FieldEditKind, text: string): { value: unknown } | null {
  const proposed = maskedStep(step);
  proposed.params[field] = fieldEditValue(kind, text);
  const { source, misplaced } = restoreHidden(stepSource(proposed), stepSource(step));
  return misplaced.length ? null : { value: source.pipeline.actions[0].params[field] };
}

/** The variables by name and type, with the fields known inside lists and objects. No values. */
export function assistVariables(
  variables: ReadonlyArray<{ name: string; type: string }>,
  values: Record<string, unknown>
): Array<{ name: string; type: string }> {
  return variables.flatMap(({ name, type }) => [
    { name, type },
    ...valuePaths(name, values[name], { depth: 2, maxKeys: 20, maxPaths: 30 }).map((inner) => ({ name: inner.path, type: inner.type })),
  ]);
}

/** A rewrite taken to the Assistant panel; with no `text`, only the request. */
export interface FieldHandOff {
  stepIdentifier: string;
  field: string;
  /** The field's name on screen. */
  label: string;
  prompt: string;
  kind: FieldEditKind;
  text?: string;
  note?: string;
  /** What a script needs added to the step's Context, by key. */
  context?: Record<string, string>;
}

/** What the step window gives its fields for the sparkle. */
export interface FieldAssistContext {
  /** The step on screen; null for one the sparkle doesn't cover (a plugin's). */
  step: ComputedRef<{ identifier: string; group: string; name: string } | null>;
  variables: ComputedRef<Array<{ name: string; type: string }>>;
  /** Whether the Assistant panel can take over (not for a step that was never saved). */
  canOpenInAssistant: ComputedRef<boolean>;
  openInAssistant: (handOff: FieldHandOff) => void;
}

export const FIELD_ASSIST: InjectionKey<FieldAssistContext> = Symbol('fieldAssist');

/** What FieldAssist gives the field inside it: for its sparkle, and for its full-size window. */
export interface FieldAssistPanel {
  available: ComputedRef<boolean>;
  /** The field's name on screen. */
  label: ComputedRef<string>;
  open: Ref<boolean>;
  toggle: () => void;
  /** Where the panel shows while the full-size editor is open; null puts it back under the field. */
  host: Ref<HTMLElement | null>;
}

export const FIELD_ASSIST_PANEL: InjectionKey<FieldAssistPanel> = Symbol('fieldAssistPanel');
