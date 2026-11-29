import { Model, type Pojo } from 'objection';
import { openSourceSecrets, sealSourceSecrets } from '@utils/secretBox';

export class Task extends Model {
  id!: number;
  identifier!: string;
  name!: string;
  description?: string;
  author?: string;
  version?: string;
  platform?: 'windows' | 'linux' | 'macos' | null;
  metadata?: Record<string, any>;
  source?: string;
  created_at!: Date;
  updated_at!: Date;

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
    return 'task';
  }

  static get jsonAttributes() {
    return ['metadata'];
  }

  static get jsonSchema() {
    return {
      type: 'object',
      required: ['name'],
      properties: {
        id: { type: 'integer' },
        identifier: { type: 'string' },
        name: { type: 'string' },
        description: { type: ['string', 'null'] },
        author: { type: ['string', 'null'] },
        version: { type: ['string', 'null'] },
        platform: { type: ['string', 'null'], enum: ['windows', 'linux', 'macos', null] },
        metadata: { type: ['object', 'null'] },
        source: { type: ['string', 'null'] },
        created_at: { type: 'string', format: 'date-time' },
        updated_at: { type: 'string', format: 'date-time' },
      },
    };
  }
}
