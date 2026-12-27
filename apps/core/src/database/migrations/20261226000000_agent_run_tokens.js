/**
 * Tokens each Assistant request used, as the provider reported them (input counts cached
 * input too). Null for requests made before this, or on a provider that doesn't report them.
 *
 * Adding columns doesn't rebuild the table.
 *
 * @param { import("knex").Knex } knex
 */
export async function up(knex) {
  await knex.schema.alterTable('agent_run', (table) => {
    table.integer('input_tokens').nullable();
    table.integer('output_tokens').nullable();
  });
}

/** @param { import("knex").Knex } knex */
export async function down(knex) {
  await knex.schema.alterTable('agent_run', (table) => {
    table.dropColumn('input_tokens');
    table.dropColumn('output_tokens');
  });
}
