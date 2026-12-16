import { Model } from 'objection';
import { isSealed, seal, unseal } from '@utils/secretBox';
import {
  containsSecretText,
  envEntriesFromTemplate,
  envKeysIn,
  envSecretValues,
  redactSecretTexts,
  secretFieldValues,
  secretStringsOf,
} from '@utils/secretText';
import { resolveEnvValue } from '@/cache/WorkflowCache';

/**
 * Once, for run history written before a step's record kept only what's shown: each step's
 * filled-in input, result and error held the real values, secrets included. Every secret
 * Core knows (the global secrets, and each run's sealed variable values) is replaced with the
 * placeholder there, in run messages and in variable rows that weren't sealed; cached step
 * results holding one are dropped. A secret that has since changed, and isn't kept anywhere
 * any more, can't be recognised.
 */

const DONE_KEY = 'run_history_secrets_masked_v1';
// v2: also values whose name says they're secret, at any length (a short DRUSH_SSH_PASSPHRASE
// stayed in the clear under v1's 8-character rule), and stored credential fields (a passphrase).
const ENV_DONE_KEY = 'run_history_env_masked_v2';
const BATCH = 500;

const parseJson = (text: string | null | undefined): unknown => {
  if (text == null) return text;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
};

/** A JSON column's text with the secrets replaced, or null when there's nothing to replace. */
function maskedJson(text: string | null | undefined, secrets: string[]): string | null {
  if (text == null || !containsSecretText(parseJson(text), secrets)) return null;
  return JSON.stringify(redactSecretTexts(parseJson(text), secrets));
}

/** Which secrets were found and how many rows changed, for the log. */
export async function maskSecretsInRunHistory(): Promise<{ secrets: number; changed: number }> {
  const knex = Model.knex();
  if (await knex('settings').where({ key: DONE_KEY }).first()) return { secrets: 0, changed: 0 };

  const known: unknown[] = [];
  for (const row of await knex('global_variable').where({ secret: true }).select('value')) {
    if (row.value != null) known.push(parseJson(unseal(row.value)));
  }
  for (const row of await knex('pipeline_variable').select('value')) {
    if (isSealed(row.value)) known.push(parseJson(unseal(row.value)));
  }
  const secrets = secretStringsOf(known);

  const changed = await maskTexts(secrets);

  await knex('settings').insert({ key: DONE_KEY, value: '1' }).onConflict('key').merge();
  return { secrets: secrets.length, changed };
}

/**
 * Replaces the given texts everywhere run history keeps them: step records, run messages,
 * variable rows (sealed instead) and cached results (dropped). Returns how many rows changed.
 */
async function maskTexts(secrets: string[]): Promise<number> {
  const knex = Model.knex();
  let changed = 0;
  if (secrets.length) {
    await knex.transaction(async (trx) => {
      for (let lastId = 0; ; ) {
        const rows = await trx('pipeline_action')
          .where('id', '>', lastId)
          .orderBy('id')
          .limit(BATCH)
          .select('id', 'params', 'result', 'error');
        if (rows.length === 0) break;
        lastId = rows[rows.length - 1].id;
        for (const row of rows) {
          const params = maskedJson(row.params, secrets);
          const result = maskedJson(row.result, secrets);
          const error = row.error && containsSecretText(row.error, secrets) ? redactSecretTexts(row.error, secrets) : null;
          if (params === null && result === null && error === null) continue;
          await trx('pipeline_action')
            .where({ id: row.id })
            .update({ ...(params !== null ? { params } : {}), ...(result !== null ? { result } : {}), ...(error !== null ? { error } : {}) });
          changed++;
        }
      }

      for (const row of await trx('pipeline').whereNotNull('metadata').select('id', 'metadata')) {
        const metadata = maskedJson(row.metadata, secrets);
        if (metadata === null) continue;
        await trx('pipeline').where({ id: row.id }).update({ metadata });
        changed++;
      }

      // A variable a step filled with a secret, saved before such values were sealed.
      for (const row of await trx('pipeline_variable').select('id', 'value')) {
        if (row.value == null || isSealed(row.value) || !containsSecretText(parseJson(row.value), secrets)) continue;
        await trx('pipeline_variable').where({ id: row.id }).update({ value: seal(row.value) });
        changed++;
      }

      for (const row of await trx('cache_entries').select('key', 'value')) {
        if (!containsSecretText(parseJson(row.value), secrets)) continue;
        await trx('cache_entries').where({ key: row.key }).delete();
        changed++;
      }
    });
  }

  // Overwritten rows stay readable in the file's free pages and write-ahead log until both are rewritten.
  if (changed) {
    await knex.raw('VACUUM');
    await knex.raw('PRAGMA wal_checkpoint(TRUNCATE)');
  }
  return changed;
}

/** Every step in a workflow source, by identifier, with its params as written (templates). */
function stepTemplates(source: unknown, found = new Map<string, unknown>()): Map<string, unknown> {
  if (Array.isArray(source)) {
    for (const item of source) stepTemplates(item, found);
  } else if (source && typeof source === 'object') {
    const step = source as Record<string, unknown>;
    if (typeof step.identifier === 'string' && step.params && typeof step.params === 'object') {
      found.set(step.identifier, step.params);
    }
    for (const value of Object.values(step)) stepTemplates(value, found);
  }
  return found;
}

/** The `_env` values in a stored step input, read back against its params as written, with their keys. */
function envValuesIn(template: unknown, stored: unknown, out: Array<{ name: string; value: unknown }>) {
  if (typeof template === 'string') {
    if (typeof stored === 'string') {
      for (const { key, value } of envEntriesFromTemplate(template, stored)) out.push({ name: key, value });
    }
  } else if (Array.isArray(template)) {
    if (Array.isArray(stored)) template.forEach((item, i) => envValuesIn(item, stored[i], out));
  } else if (template && typeof template === 'object' && stored && typeof stored === 'object') {
    for (const [key, value] of Object.entries(template)) envValuesIn(value, (stored as Record<string, unknown>)[key], out);
  }
}

/**
 * Once, for run history written before environment values were hidden: each step's stored
 * input held the real `{{ _env.NAME }}` values, and its result or error could too. They're
 * found two ways: the current value of every `_env` key a run's workflow uses, and the value
 * each step was actually given, read back from its stored input against its template (so a
 * token changed in .env since then is still found). Credentials stored under a passphrase,
 * password or privateKey key are found too. Each is replaced as maskSecretsInRunHistory does;
 * values shorter than MIN_ENV_SECRET_LENGTH are left unless their name says they're secret.
 */
export async function maskEnvValuesInRunHistory(): Promise<{ secrets: number; changed: number }> {
  const knex = Model.knex();
  if (await knex('settings').where({ key: ENV_DONE_KEY }).first()) return { secrets: 0, changed: 0 };

  const values: Array<{ name: string; value: unknown }> = [];
  const keys = new Set<string>();
  // Credentials stored in a step's input (an SSH config's passphrase…), however they were given.
  const fields: string[] = [];
  for (let lastId = 0; ; ) {
    const runs = await knex('pipeline').where('id', '>', lastId).orderBy('id').limit(BATCH).select('id', 'source');
    if (runs.length === 0) break;
    lastId = runs[runs.length - 1].id;
    for (const run of runs) {
      if (!run.source || !String(run.source).includes('_env.')) continue;
      const source = parseJson(run.source);
      for (const key of envKeysIn(source)) keys.add(key);
      const templates = stepTemplates(source);
      const steps = await knex('pipeline_action').where({ pipeline_id: run.id }).select('identifier', 'params');
      for (const step of steps) {
        const template = templates.get(step.identifier);
        if (template && step.params != null) envValuesIn(template, parseJson(step.params), values);
      }
    }
  }
  for (let lastId = 0; ; ) {
    const steps = await knex('pipeline_action').where('id', '>', lastId).orderBy('id').limit(BATCH).select('id', 'params');
    if (steps.length === 0) break;
    lastId = steps[steps.length - 1].id;
    for (const step of steps) {
      if (step.params != null && /passphrase|password|privatekey/i.test(step.params)) {
        fields.push(...secretFieldValues(parseJson(step.params)).filter((value) => value !== '[REDACTED]'));
      }
    }
  }
  const current = [...keys].map((key) => ({ name: key, value: resolveEnvValue(key) }));
  const noted = fields.map((value) => ({ name: 'SECRET', value }));
  const secrets = secretStringsOf(envSecretValues([...values, ...current, ...noted]));

  const changed = secrets.length ? await maskTexts(secrets) : 0;
  await knex('settings').insert({ key: ENV_DONE_KEY, value: '1' }).onConflict('key').merge();
  return { secrets: secrets.length, changed };
}
