import { z } from 'zod';

export const hubSchema = z.object({
  name: z
    .string({
      required_error: 'hub.name.required',
      invalid_type_error: 'hub.name.invalid',
    })
    .min(1, 'hub.name.required'),
  type: z.enum(['remote', 'local_folder'], {
    required_error: 'hub.type.required',
    invalid_type_error: 'hub.type.invalid',
  }),
  target: z
    .string({
      required_error: 'hub.target.required',
      invalid_type_error: 'hub.target.invalid',
    })
    .min(1, 'hub.target.required'),
  /** Remote hubs only: sent as `Authorization: Bearer <token>` to the hub's own host. */
  token: z.string().optional(),
  /**
   * Public keys (from `tipeline hub keygen`) the hub's items must be signed with, one per
   * line. Empty: the hub doesn't sign.
   */
  signingKeys: z.string().optional(),
  /** False: nothing from this hub updates by itself; updates wait to be reviewed. */
  autoUpdate: z.boolean().default(true),
  /**
   * Names this hub's plugins (`acme` → `acme/gmail`). Empty: the one its hub.json declares,
   * or one made from its name. Core checks it (format, reserved, taken).
   */
  namespace: z.string().optional(),
});

export const hubCreationSchema = hubSchema;

export const hubUpdateSchema = hubSchema
  .partial()
  .extend({ token: z.string().nullable().optional(), signingKeys: z.string().nullable().optional() });
