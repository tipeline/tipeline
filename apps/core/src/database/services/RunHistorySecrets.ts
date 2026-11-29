import { Model } from 'objection';
import { isSealed, seal, unseal } from '@utils/secretBox';
import { containsSecretText, redactSecretTexts, secretStringsOf } from '@utils/secretText';

/**
 * Once, for run history written before a step's record kept only what's shown: each step's
 * filled-in input, result and error held the real values, secrets included. Every secret
 * Core knows (the global secrets, and each run's sealed variable values) is replaced with the
 * placeholder there, in run messages and in variable rows that weren't sealed; cached step
 * results holding one are dropped. A secret that has since changed, and isn't kept anywhere
 * any more, can't be recognised.
 */

const DONE_KEY = 'run_history_secrets_masked_v1';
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

  await knex('settings').insert({ key: DONE_KEY, value: '1' }).onConflict('key').merge();
  // Overwritten rows stay readable in the file's free pages and write-ahead log until both are rewritten.
  if (changed) {
    await knex.raw('VACUUM');
    await knex.raw('PRAGMA wal_checkpoint(TRUNCATE)');
  }
  return { secrets: secrets.length, changed };
}
