import { createHash } from 'crypto';

/** The checked contents of a workflow file, the same however the file was read. */
export function workflowFingerprint(validatedTask: unknown) {
  return createHash('sha256').update(JSON.stringify(validatedTask)).digest('hex');
}

/** What a file install saved, to tell later whether the workflow was changed. */
export function sourceHash(source: string) {
  return createHash('sha256').update(source).digest('hex');
}

/**
 * What a workflow does, ignoring the step identifiers an install hands out: two workflows
 * with the same fingerprint are the same workflow, wherever each one came from.
 */
export function contentFingerprint(validatedTask: any) {
  const strip = (actions: unknown): unknown =>
    Array.isArray(actions)
      ? actions.map((action: any) => {
          if (!action || typeof action !== 'object') return action;
          const { identifier: _identifier, ...rest } = action;
          const params = rest.params;
          if (!params || typeof params !== 'object') return rest;
          return {
            ...rest,
            params: {
              ...params,
              ...(Array.isArray(params.actions) ? { actions: strip(params.actions) } : {}),
              ...(Array.isArray(params.statements)
                ? {
                    statements: params.statements.map((s: any) =>
                      s && Array.isArray(s.actions) ? { ...s, actions: strip(s.actions) } : s
                    ),
                  }
                : {}),
            },
          };
        })
      : actions;
  const pipeline = validatedTask?.pipeline;
  const stripped = pipeline ? { ...validatedTask, pipeline: { ...pipeline, actions: strip(pipeline.actions) } } : validatedTask;
  return workflowFingerprint(stripped);
}
