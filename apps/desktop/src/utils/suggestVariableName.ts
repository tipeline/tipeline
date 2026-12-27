/** Lowest unused "<base><n>" name (e.g. "browser", then "browser1", "browser2"…). */
export function suggestVariableName(base: string, existing: { name: string }[]): string {
  const taken = new Set(existing.map((v) => v.name));
  if (!taken.has(base)) return base;
  let n = 1;
  while (taken.has(`${base}${n}`)) n++;
  return `${base}${n}`;
}
