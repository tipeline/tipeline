import { Parser } from '@utils/Parser';
import { redactSecretValues } from '@utils/secretBox';
import { contentFingerprint } from '@utils/workflowFingerprint';
import { TaskValidator } from '@validation/TaskValidation';

/**
 * A fingerprint of what a workflow does, for telling whether two copies are the same
 * workflow wherever each came from: both go through an export first, so left-out secret
 * values and step identifiers don't count as a difference. Null when it can't be read.
 */
export function comparableFingerprint(task: unknown): string | null {
  try {
    const yaml = Parser.exportToString(redactSecretValues(structuredClone(task)).source);
    return contentFingerprint(TaskValidator.validateFormat(Parser.importFromString(yaml)));
  } catch {
    return null;
  }
}
