/**
 * Per-hub trust settings, for organizations running their own hub:
 * - `signing_keys`: JSON list of Ed25519 public keys (base64). When set, every item from
 *   the hub must be signed by one of them (see src/hub/HubSignature.ts).
 * - `auto_update`: when false, nothing from this hub updates by itself, whatever each
 *   installed item's own switch says; updates wait to be reviewed.
 *
 * Adding columns doesn't rebuild the table, so `hub`'s children are safe.
 *
 * @param { import("knex").Knex } knex
 */
export async function up(knex) {
  await knex.schema.alterTable('hub', (table) => {
    table.text('signing_keys').nullable();
    table.boolean('auto_update').notNullable().defaultTo(true);
  });
}

/** @param { import("knex").Knex } knex */
export async function down(knex) {
  await knex.schema.alterTable('hub', (table) => {
    table.dropColumn('signing_keys');
    table.dropColumn('auto_update');
  });
}
