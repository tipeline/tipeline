import { z } from 'zod';
import { fieldMessages } from './zodMessages';

export const projectSchema = z.object({
  name: z
    .string(fieldMessages({ required: 'project.name.required', invalid: 'project.name.invalid' }))
    .min(1, 'project.name.required'),
  description: z.string(fieldMessages({ invalid: 'project.description.invalid' })).optional(),
  color: z.string(fieldMessages({ invalid: 'project.color.invalid' })).optional(),
  instructions: z
    .string(fieldMessages({ invalid: 'project.instructions.invalid' }))
    .max(4000, 'project.instructions.tooLong')
    .optional(),
});

export const projectCreationSchema = projectSchema;

export const projectUpdateSchema = projectSchema.partial();
