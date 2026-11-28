import type { Knex } from 'knex';
import { Model } from 'objection';
import { generateIdentifier } from '@tipeline/utils';
import { holdsWrittenInSecret } from '@tipeline/schemas';
import { REDACTED_JSON, redactSecretValues, seal, unseal } from '@utils/secretBox';

/**
 * A secret's value is never kept in a workflow (see holdsWrittenInSecret). This moves values
 * that were written in before into global secrets, which are stored encrypted, and points the
 * workflow at them with `valueFromGlobal`. Used once for what's already stored, and for a
 * backup made before.
 */

const DONE_KEY = 'secrets_out_of_workflows_v1';

export type MovedSecret = { workflow: string; variable: string; global: string; reused: boolean };

const slug = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 60);

/** A global's value as the JSON text it was stored as (sealed when secret). */
const storedJson = (row: { value: string | null }) => (row.value == null ? null : unseal(row.value));

/**
 * The global secret to hold `value` for variable `name`: one already holding the same value
 * under a fitting name is reused; otherwise a new one is made under the first free name of
 * `name`, `name_<workflow>`, `name_<workflow>_2`…
 */
async function globalFor(
  trx: Knex.Transaction,
  variable: { name: string; type?: string; description?: string },
  value: unknown,
  workflowName: string
): Promise<{ name: string; reused: boolean }> {
  const json = JSON.stringify(value);
  const base = variable.name.slice(0, 100);
  const workflowPart = slug(workflowName) || 'workflow';
  const candidates = [base, `${base}_${workflowPart}`.slice(0, 128)];
  for (let n = 2; n < 1000; n++) candidates.push(`${base}_${workflowPart}_${n}`.slice(0, 128));

  for (const candidate of candidates) {
    const existing = await trx('global_variable').where({ name: candidate }).first();
    if (existing) {
      if (existing.secret && storedJson(existing) === json) return { name: candidate, reused: true };
      continue;
    }
    await trx('global_variable').insert({
      identifier: generateIdentifier(),
      name: candidate,
      type: variable.type ?? 'string',
      value: seal(json),
      secret: true,
      readonly: false,
      description: variable.description || `Moved out of the workflow "${workflowName}", where it was written in.`,
    });
    return { name: candidate, reused: false };
  }
  throw new Error(`No free name for a global secret for "${variable.name}"`);
}

/**
 * The workflow with each written-in secret value moved into a global secret, and what moved.
 * A source with none comes back unchanged (the same object).
 */
export async function moveSecretsToGlobals(
  trx: Knex.Transaction,
  source: any,
  workflowName: string
): Promise<{ source: any; moved: MovedSecret[] }> {
  const variables = source?.pipeline?.variables;
  if (!Array.isArray(variables) || !variables.some(holdsWrittenInSecret)) return { source, moved: [] };
  const moved: MovedSecret[] = [];
  const next = [];
  for (const variable of variables) {
    if (!holdsWrittenInSecret(variable)) {
      next.push(variable);
      continue;
    }
    const { value, valueFromEnv: _env, valueFromEnvFile: _envFile, ...rest } = variable;
    const global = await globalFor(trx, variable, value, workflowName);
    next.push({ ...rest, valueFromGlobal: global.name });
    moved.push({ workflow: workflowName, variable: variable.name, global: global.name, reused: global.reused });
  }
  return { source: { ...source, pipeline: { ...source.pipeline, variables: next } }, moved };
}

/**
 * An older version of a workflow: a secret it wrote in points to the global the current
 * workflow uses for that variable, when there is one. Otherwise the old value is dropped:
 * keeping every past secret would keep secrets nobody uses.
 */
function pointVersionAtGlobals(source: any, globalsByVariable: Map<string, string>): any {
  const variables = source?.pipeline?.variables;
  if (!Array.isArray(variables) || !variables.some(holdsWrittenInSecret)) return source;
  return {
    ...source,
    pipeline: {
      ...source.pipeline,
      variables: variables.map((variable: any) => {
        if (!holdsWrittenInSecret(variable)) return variable;
        const { value: _value, ...rest } = variable;
        const global = globalsByVariable.get(variable.name);
        return global ? { ...rest, valueFromGlobal: global } : rest;
      }),
    },
  };
}

const globalsOf = (source: any) =>
  new Map<string, string>(
    (source?.pipeline?.variables ?? [])
      .filter((v: any) => v?.secret && v.valueFromGlobal)
      .map((v: any) => [v.name, v.valueFromGlobal])
  );

const parse = (text: string | null | undefined) => {
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};

/**
 * Once: workflows, their saved versions, workflows in the Trash and run snapshots lose the
 * secret values written into them. A workflow's values move to global secrets; see
 * moveSecretsToGlobals. Returns what moved, for the log.
 */
export async function moveExistingSecretsOutOfWorkflows(): Promise<MovedSecret[]> {
  const knex = Model.knex();
  const done = await knex('settings').where({ key: DONE_KEY }).first();
  if (done) return [];

  const moved: MovedSecret[] = [];
  let changed = 0;
  await knex.transaction(async (trx) => {
    for (const task of await trx('task').select('id', 'name', 'source')) {
      const source = parse(task.source);
      const result = await moveSecretsToGlobals(trx, source, task.name);
      if (result.moved.length) {
        await trx('task').where({ id: task.id }).update({ source: JSON.stringify(result.source) });
        moved.push(...result.moved);
        changed++;
      }
      const globals = globalsOf(result.source);
      for (const revision of await trx('task_revision').where({ task_id: task.id }).select('id', 'source')) {
        const old = parse(revision.source);
        const fixed = pointVersionAtGlobals(old, globals);
        if (fixed !== old) {
          await trx('task_revision').where({ id: revision.id }).update({ source: JSON.stringify(fixed) });
          changed++;
        }
      }
    }

    // A trashed workflow comes back as it was, so its values move to globals too.
    for (const item of await trx('trash_item').where({ kind: 'task' }).select('id', 'name', 'data')) {
      const data = parse(item.data);
      const source = parse(data?.row?.source);
      if (!source) continue;
      const result = await moveSecretsToGlobals(trx, source, item.name);
      const globals = globalsOf(result.source);
      let touched = result.moved.length > 0;
      const revisions = (data.revisions ?? []).map((revision: any) => {
        const old = parse(revision.source);
        const fixed = pointVersionAtGlobals(old, globals);
        if (fixed === old) return revision;
        touched = true;
        return { ...revision, source: JSON.stringify(fixed) };
      });
      if (!touched) continue;
      moved.push(...result.moved);
      data.row.source = JSON.stringify(result.source);
      data.revisions = revisions;
      await trx('trash_item').where({ id: item.id }).update({ data: JSON.stringify(data) });
      changed++;
    }

    // A run keeps a copy of its workflow; the values a run used are in its own sealed rows.
    for (const run of await trx('pipeline').whereNotNull('source').select('id', 'source')) {
      const source = parse(run.source);
      const { source: redacted, count } = redactSecretValues(source, JSON.parse(REDACTED_JSON));
      if (!count) continue;
      await trx('pipeline').where({ id: run.id }).update({ source: JSON.stringify(redacted) });
      changed++;
    }

    await trx('settings').insert({ key: DONE_KEY, value: '1' }).onConflict('key').merge();
  });

  // Overwritten rows stay readable in the file's free pages and write-ahead log until both are rewritten.
  if (changed) {
    await knex.raw('VACUUM');
    await knex.raw('PRAGMA wal_checkpoint(TRUNCATE)');
  }
  return moved;
}
