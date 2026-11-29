import { Model, type Pojo } from 'objection';
import { openSourceSecrets, sealSourceSecrets } from '@utils/secretBox';
import type { RevisionOrigin } from '@database/services/RevisionHistory';

export type { RevisionOrigin };

export class TaskRevision extends Model {
  id!: number;
  task_id!: number;
  source!: string;
  origin!: RevisionOrigin;
  summary!: string | null;
  restored_from!: number | null;
  created_at!: string;

  // A secret variable's value is sealed in the table and plain everywhere else (see sealSourceSecrets).
  $parseDatabaseJson(json: Pojo): Pojo {
    const parsed = super.$parseDatabaseJson(json);
    if (typeof parsed.source === 'string') parsed.source = openSourceSecrets(parsed.source);
    return parsed;
  }

  $formatDatabaseJson(json: Pojo): Pojo {
    const formatted = super.$formatDatabaseJson(json);
    if (typeof formatted.source === 'string') formatted.source = sealSourceSecrets(formatted.source);
    return formatted;
  }

  static get tableName() {
    return 'task_revision';
  }
}
