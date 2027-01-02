// Chosen options as editable rows, checked the way the server checks them.
export interface OptionRow {
  name: string;
  value: string;
}

/** Text as people compare it: case, width and spacing do not matter. */
export const fold = (value: unknown): string =>
  String(value ?? '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();

export const rowsOf = (options: Record<string, string>): OptionRow[] => Object.entries(options).map(([name, value]) => ({ name, value }));

/** The options these rows stand for, or why they cannot be saved. Rows are never dropped or merged. */
export function optionsFrom(rows: OptionRow[]): { options: Record<string, string>; error: null } | { options: null; error: string } {
  const fail = (error: string) => ({ options: null, error });
  const seen = new Set<string>();
  const kept: Array<[string, string]> = [];
  for (const { name, value } of rows) {
    // A row left completely empty was never filled in.
    if (!name.trim() && !value.trim()) continue;
    const folded = fold(name);
    if (!folded) return fail(`Give the option “${value.trim()}” a name, or remove it.`);
    if (!value.trim()) return fail(`Give the option “${name.trim()}” a value, or remove it.`);
    if (name === '__proto__') return fail('That option name cannot be used.');
    if (name.length > 60) return fail('Option names can be up to 60 characters.');
    if (value.length > 200) return fail('Option values can be up to 200 characters.');
    if (seen.has(folded)) return fail(`The option “${name.trim()}” is listed twice.`);
    seen.add(folded);
    kept.push([name, value]);
  }
  if (kept.length > 12) return fail('A piece can have up to 12 options.');
  return { options: Object.fromEntries(kept), error: null };
}
