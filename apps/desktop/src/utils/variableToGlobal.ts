import { getValidation } from '@tipeline/schemas';

// "Move to global" in the workflow builder: every place a step reads or writes a
// workflow variable is pointed at `_global.<name>` instead, so the workflow variable
// can be removed. Works on a copy; the caller saves the result.

const BLOCK_RE = /\{\{[\s\S]*?\}\}|\{=[\s\S]*?=\}|\{%[\s\S]*?%\}/g;

function identifierRe(name: string): RegExp {
  // A quoted string is matched first so a name inside quotes is left alone; the name
  // itself must stand alone, not be a field of something else (`order.total`).
  return new RegExp(`'[^']*'|"[^"]*"|(?<![\\w.$\\]])${name}(?!\\w)`, 'g');
}

/** Rewrites `name` to `target` inside every `{{ }}`, `{= =}` and `{% %}` of a text. */
export function rewriteVariableInText(text: string, name: string, target: string): string {
  const re = identifierRe(name);
  return text.replace(BLOCK_RE, (block) =>
    block.replace(re, (m) => (m[0] === '"' || m[0] === "'" ? m : target))
  );
}

function rewriteValue(value: unknown, name: string, target: string): unknown {
  if (typeof value === 'string') return rewriteVariableInText(value, name, target);
  if (Array.isArray(value)) return value.map((v) => rewriteValue(v, name, target));
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [k, rewriteValue(v, name, target)])
    );
  }
  return value;
}

function actionLabel(action: any): string {
  return action?.comment || (action?.group && action?.name ? `${action.group}.${action.name}` : 'step');
}

// Fields that name a workflow variable to fill in (a loop's current item or index).
// Those can't hold a global, so a variable used there can't move.
function variableSelectFields(action: any): string[] {
  if (!action?.group || !action?.name || action.source === 'plugin') return [];
  try {
    const fieldConfig = getValidation(action.group, action.name, 'creation')?.fieldConfig ?? {};
    return Object.entries(fieldConfig)
      .filter(([, config]: [string, any]) => config?.component === 'variable-select')
      .map(([field]) => field);
  } catch {
    return [];
  }
}

export interface MoveToGlobalResult {
  actions: any[];
  /** Steps that name the variable in a loop field; when any, nothing should move. */
  blockedBy: string[];
}

export function moveVariableToGlobal(actions: unknown, name: string, globalName: string): MoveToGlobalResult {
  const target = `_global.${globalName}`;
  const blockedBy: string[] = [];

  function walk(list: unknown): any[] {
    if (!Array.isArray(list)) return [];
    return list.map((action: any) => {
      const next = { ...action };
      for (const field of variableSelectFields(action)) {
        if (action?.params?.[field] === name) blockedBy.push(actionLabel(action));
      }
      if (action?.destination === name) next.destination = target;
      if (action?.params && typeof action.params === 'object') {
        const { actions: nested, ...rest } = action.params;
        const params: any = rewriteValue(rest, name, target);
        if (action.group === 'variable' && params.name === name) params.name = target;
        if (nested !== undefined) params.actions = walk(nested);
        next.params = params;
      }
      return next;
    });
  }

  return { actions: walk(actions), blockedBy };
}
