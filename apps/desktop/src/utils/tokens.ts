/** A token count the short way: 940, 5.2k, 1.3M. */
export function shortTokens(count: number): string {
  if (count < 1000) return String(count);
  if (count < 1_000_000) return `${(count / 1000).toFixed(count < 10_000 ? 1 : 0).replace(/\.0$/, '')}k`;
  return `${(count / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`;
}

/** "5.2k in · 140 out", or '' when the request has no counts (older, or the provider gave none). */
export function tokenLine(
  run: { input_tokens?: number | null; output_tokens?: number | null },
  t: (key: string, values?: Record<string, unknown>) => string
): string {
  if (run.input_tokens == null && run.output_tokens == null) return '';
  return t('agent.history.tokenLine', {
    input: shortTokens(run.input_tokens ?? 0),
    output: shortTokens(run.output_tokens ?? 0),
  });
}
