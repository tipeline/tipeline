import { getValidation } from '@tipeline/schemas';

interface StepLike {
  group?: string;
  name?: string;
  label?: unknown;
}

const plain = (text: unknown) => String(text ?? '').trim().toLowerCase();

/**
 * The name someone gave a step, or '' when it has none. Steps added from the actions library
 * used to save the action's own name as their label ("HTTP Request", or a plugin action's
 * name); that isn't a name of their own, so it counts as none. `actionLabel` is the action's
 * name as the builder shows it (translated).
 */
export function stepName(step: StepLike | null | undefined, actionLabel?: string): string {
  const label = typeof step?.label === 'string' ? step.label.trim() : '';
  if (!label || !step) return '';
  const own = new Set([plain(actionLabel), plain(step.name), plain(`${step.group}.${step.name}`)]);
  try {
    if (step.group && step.name) own.add(plain(getValidation(step.group as any, step.name as any, 'creation')?.label));
  } catch {
    // A plugin action: its name is already in the set.
  }
  return own.has(plain(label)) ? '' : label;
}
