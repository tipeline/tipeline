/**
 * What a hub update keeps from the workflow it replaces: the values saved in its inputs.
 *
 * Someone fills in a workflow's inputs (site, server, folders…) and saves them; the
 * Overview starts from those values. A hub update brings the author's new source, whose
 * inputs have the author's defaults — taken as is, it emptied every saved value, and
 * runs then fell back to other settings (a run went to the wrong server).
 *
 * An input is a public or protected variable that isn't an output (what the Overview and
 * the Assistant's run card ask for). One that's still there with the same name and type
 * keeps its saved value; everything else about it (label, description, required…) comes
 * from the new version. New inputs get their defaults, and private variables are the
 * workflow's own settings: the new version's values win. A secret value isn't copied into
 * an input the new version no longer marks secret, so it never ends up in plain text.
 */
type SourceVariable = {
  name?: string;
  type?: string;
  value?: unknown;
  visibility?: string;
  output?: boolean;
  secret?: boolean;
};

const isInput = (v: SourceVariable) =>
  !v.output && (v.visibility === 'public' || v.visibility === 'protected');

export function keepInputValues<T extends { pipeline?: { variables?: SourceVariable[] } }>(
  previous: { pipeline?: { variables?: SourceVariable[] } } | null | undefined,
  next: T
): { source: T; kept: string[] } {
  const saved = new Map(
    (previous?.pipeline?.variables ?? []).filter((v) => v.name && isInput(v)).map((v) => [v.name, v])
  );
  const kept: string[] = [];
  const variables = next.pipeline?.variables;
  if (!variables || saved.size === 0) return { source: next, kept };

  const merged = variables.map((variable) => {
    const old = variable.name ? saved.get(variable.name) : undefined;
    if (!old || !isInput(variable) || old.type !== variable.type) return variable;
    if (old.secret && !variable.secret) return variable;
    if (!('value' in old)) return variable;
    kept.push(variable.name!);
    return { ...variable, value: old.value };
  });
  return { source: { ...next, pipeline: { ...next.pipeline, variables: merged } }, kept };
}
