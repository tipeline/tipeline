import { Model, type Pojo } from 'objection';
import { openCredential, sealCredential } from '@utils/secretBox';

export class Hub extends Model {
  id!: string;
  name!: string;
  type!: 'remote' | 'local_folder';
  target!: string;
  /** Remote hubs only: sent as a Bearer token to the hub's own host. Never leaves Core (see Core.hubView). */
  token?: string | null;
  enabled!: boolean;
  /**
   * Public keys (base64 Ed25519) this hub's items must be signed with. Empty or null: the
   * hub doesn't sign. The official hub's keys ship with Tipeline instead (officialHub.ts).
   */
  signing_keys?: string[] | null;
  /** False: nothing from this hub updates by itself; each update waits to be reviewed. */
  auto_update!: boolean;
  /**
   * Where this hub's plugins come from: their keys are `<namespace>/<group>`. Tipeline Hub's
   * is `tipeline`; another hub's is the one its hub.json declares, or made from its name.
   */
  namespace?: string | null;
  last_checked_at?: Date;
  created_at!: Date;
  updated_at!: Date;

  static get tableName() {
    return 'hub';
  }

  static get idColumn() {
    return 'id';
  }

  // The token is encrypted in the table, plain everywhere else. signing_keys is a JSON list.
  $parseDatabaseJson(json: Pojo): Pojo {
    const parsed = super.$parseDatabaseJson(json);
    if ('token' in parsed) parsed.token = openCredential(parsed.token as string | null);
    if ('signing_keys' in parsed) parsed.signing_keys = parseKeyList(parsed.signing_keys);
    if ('auto_update' in parsed) parsed.auto_update = parsed.auto_update !== 0 && parsed.auto_update !== false;
    return parsed;
  }

  $formatDatabaseJson(json: Pojo): Pojo {
    const formatted = super.$formatDatabaseJson(json);
    if ('token' in formatted) formatted.token = sealCredential(formatted.token as string | null);
    if ('signing_keys' in formatted) {
      const keys = formatted.signing_keys as string[] | null | undefined;
      formatted.signing_keys = keys?.length ? JSON.stringify(keys) : null;
    }
    return formatted;
  }
}

function parseKeyList(value: unknown): string[] | null {
  if (Array.isArray(value)) return value;
  if (typeof value !== 'string' || !value.trim()) return null;
  try {
    const list = JSON.parse(value);
    return Array.isArray(list) && list.length ? list.map(String) : null;
  } catch {
    return null;
  }
}
