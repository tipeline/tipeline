import { z } from 'zod';
import { fieldMessages } from './zodMessages';

export const hubSchema = z.object({
  name: z
    .string(fieldMessages({ required: 'hub.name.required', invalid: 'hub.name.invalid' }))
    .min(1, 'hub.name.required'),
  type: z.enum(['remote', 'local_folder'], fieldMessages({ required: 'hub.type.required', invalid: 'hub.type.invalid' })),
  target: z
    .string(fieldMessages({ required: 'hub.target.required', invalid: 'hub.target.invalid' }))
    .min(1, 'hub.target.required'),
  /** Remote hubs only: sent as `Authorization: Bearer <token>` to the hub's own host. */
  token: z.string().optional(),
  /**
   * Public keys (from `tipeline hub keygen`) the hub's items must be signed with, one per
   * line. Empty: the hub doesn't sign.
   */
  signingKeys: z.string().optional(),
  /** False: nothing from this hub updates by itself; updates wait to be reviewed. */
  autoUpdate: z.boolean().prefault(true),
  /**
   * Names this hub's plugins (`acme` → `acme/gmail`). Empty: the one its hub.json declares,
   * or one made from its name. Core checks it (format, reserved, taken).
   */
  namespace: z.string().optional(),
});

export const hubCreationSchema = hubSchema;

export const hubUpdateSchema = hubSchema
  .partial()
  .extend({
    token: z.string().nullable().optional(),
    signingKeys: z.string().nullable().optional(),
    // No default here: an update that leaves autoUpdate out keeps the hub's setting
    // (zod 4 would apply hubSchema's default inside .partial()).
    autoUpdate: z.boolean().optional(),
  });
