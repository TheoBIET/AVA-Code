import type { PageVariable, ProfileBlock, VarOption } from './api';

/**
 * A page's variables in the UI (`metrics_vars.rs` puts them into queries): their choices, the values picked at the
 * top of the page over the YAML's defaults, which blocks use which, and titles with their values in. Free of React.
 */

/** The value All stands for in a variable's current values. */
export const ALL = '$__all';

/** A custom or interval list's choices: `a, b, Text : value`, commas escaped as `\,`. */
export function customOptions(query: string | null | undefined): VarOption[] {
  const items: string[] = [];
  let current = '';
  const text = query ?? '';
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '\\' && text[i + 1] === ',') {
      current += ',';
      i++;
    } else if (c === ',') {
      items.push(current);
      current = '';
    } else current += c;
  }
  items.push(current);
  return items
    .map((item) => item.trim())
    .filter(Boolean)
    .map((item) => {
      const at = item.indexOf(' : ');
      return at === -1
        ? { text: item, value: item }
        : { text: item.slice(0, at).trim(), value: item.slice(at + 3).trim() };
    });
}

/** A variable's choices: its list's, or the ones its query gave (`loaded`), or the last ones its YAML kept. */
export function optionsOf(variable: PageVariable, loaded?: VarOption[] | null): VarOption[] {
  if (variable.type === 'custom' || variable.type === 'interval') {
    const list = customOptions(variable.query);
    return variable.type === 'interval' ? [{ text: 'Auto', value: '$__auto' }, ...list] : list;
  }
  if (variable.type === 'query') return loaded ?? variable.options ?? [];
  return [];
}

/** The page's variables as they run: each one's choices, and the values picked at the top over its defaults. */
export function effectiveVariables(
  variables: PageVariable[],
  picks: Record<string, string[]>,
  loaded: Record<string, VarOption[]>,
): PageVariable[] {
  return variables.map((v) => {
    const options = optionsOf(v, loaded[v.name]);
    let current = picks[v.name] ?? v.current ?? [];
    if (current.length === 0) {
      if (v.type === 'textbox' || v.type === 'constant') current = v.query ? [v.query] : [];
      else if (v.includeAll && v.type === 'query') current = [ALL];
      else current = options[0] ? [options[0].value] : [];
    }
    return { ...v, options, current };
  });
}

/** The names of the `$name`, `${name}`, `${name:format}` and `[[name]]` in a text, Grafana's own aside. */
export function variablesIn(text: string): string[] {
  const names = new Set<string>();
  for (const m of text.matchAll(
    /\$\{([A-Za-z_]\w*)(?::[^}]*)?\}|\[\[([A-Za-z_]\w*)(?::[^\]]*)?\]\]|\$([A-Za-z_]\w*)/g,
  )) {
    const name = m[1] ?? m[2] ?? m[3];
    if (name && !name.startsWith('__')) names.add(name);
  }
  return [...names];
}

/** The page's variables a block's queries use, and the ones those use in turn (a query variable on another). */
export function usedBy(block: Pick<ProfileBlock, 'queries'>, variables: PageVariable[]): string[] {
  const byName = new Map(variables.map((v) => [v.name, v]));
  const used = new Set<string>();
  const visit = (text: string) => {
    for (const name of variablesIn(text)) {
      const v = byName.get(name);
      if (!v || used.has(name)) continue;
      used.add(name);
      if (v.type === 'query' && v.query) visit(v.query);
    }
  };
  for (const q of block.queries ?? []) visit(q.expr);
  return [...used].sort();
}

/** What a variable shows: All, or its picked values' texts. */
export function displayValue(variable: PageVariable): string {
  if (variable.current.includes(ALL)) return 'All';
  const texts = variable.current.map((v) => variable.options.find((o) => o.value === v)?.text ?? v);
  if (texts.length === 0) return 'None';
  return texts.join(', ');
}

/** A title or a note with the variables' values in, as Grafana shows them. */
export function fillText(text: string, variables: PageVariable[]): string {
  return text.replace(
    /\$\{([A-Za-z_]\w*)(?::[^}]*)?\}|\[\[([A-Za-z_]\w*)\]\]|\$([A-Za-z_]\w*)/g,
    (whole, a?: string, b?: string, c?: string) => {
      const v = variables.find((x) => x.name === (a ?? b ?? c));
      return v ? displayValue(v) : whole;
    },
  );
}

/** A picker's next values when `value` is toggled: All alone, or the values without All; never none. */
export function toggleValue(variable: PageVariable, value: string): string[] {
  if (!variable.multi) return [value];
  if (value === ALL) return [ALL];
  const without = variable.current.filter((v) => v !== ALL);
  const next = without.includes(value) ? without.filter((v) => v !== value) : [...without, value];
  if (next.length > 0) return next;
  return variable.includeAll ? [ALL] : [value];
}
