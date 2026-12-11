// What a schema does with one input, in a form that snapshots well: the parsed value, or each
// issue as "path: message" (the two parts Core, Desktop, the CLI and the catalog show).
export function outcome(schema: { safeParse: (input: unknown) => any }, input: unknown) {
  const result = schema.safeParse(input);
  if (result.success) return { ok: true, data: result.data };
  return {
    ok: false,
    issues: result.error.issues.map(
      (issue: { path: PropertyKey[]; message: string }) =>
        `${issue.path.map(String).join('.') || '(root)'}: ${issue.message}`
    ),
  };
}
