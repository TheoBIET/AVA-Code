/**
 * VS Code's `when` clauses, the part keybindings.json files use: context keys (`editorTextFocus`), `!`, `&&`, `||`,
 * parentheses, `==` and `!=`, `=~ /regex/`, `<` `>` `<=` `>=`, `in` and `not in`. A key AVA does not know is unset,
 * so `!suggestWidgetVisible` holds and `inQuickOpen` does not, as in VS Code when nothing of the kind is open.
 */

export type WhenValue = string | number | boolean | string[] | undefined;
export type WhenContext = Record<string, WhenValue>;

export type WhenNode =
  | { kind: 'true' }
  | { kind: 'false' }
  | { kind: 'key'; key: string }
  | { kind: 'not'; node: WhenNode }
  | { kind: 'and'; nodes: WhenNode[] }
  | { kind: 'or'; nodes: WhenNode[] }
  | { kind: 'compare'; key: string; op: '==' | '!=' | '<' | '>' | '<=' | '>='; value: string }
  | { kind: 'regex'; key: string; regex: RegExp; negated: boolean }
  | { kind: 'in'; key: string; list: string; negated: boolean };

type Token = { kind: 'op'; text: string } | { kind: 'word'; text: string } | { kind: 'regex'; regex: RegExp };

const COMPARISONS = ['==', '!=', '<', '>', '<=', '>='] as const;

const OPERATORS = ['&&', '||', '==', '!=', '=~', '<=', '>=', '!', '(', ')', '<', '>'];

function tokenize(text: string): Token[] | null {
  const out: Token[] = [];
  let i = 0;
  while (i < text.length) {
    const c = text.charAt(i);
    if (/\s/.test(c)) {
      i += 1;
      continue;
    }
    // A regex only after =~: `/…/flags`.
    const previous = out.at(-1);
    if (c === '/' && previous?.kind === 'op' && previous.text === '=~') {
      let j = i + 1;
      while (j < text.length && text.charAt(j) !== '/') j += text.charAt(j) === '\\' ? 2 : 1;
      if (j >= text.length) return null;
      const source = text.slice(i + 1, j);
      j += 1;
      let flags = '';
      while (j < text.length && /[a-z]/i.test(text.charAt(j))) flags += text[j++];
      try {
        out.push({ kind: 'regex', regex: new RegExp(source, flags.replace(/[^gimsuy]/g, '')) });
      } catch {
        return null;
      }
      i = j;
      continue;
    }
    if (c === "'" || c === '"') {
      const end = text.indexOf(c, i + 1);
      if (end < 0) return null;
      out.push({ kind: 'word', text: text.slice(i + 1, end) });
      i = end + 1;
      continue;
    }
    const op = OPERATORS.find((o) => text.startsWith(o, i));
    if (op) {
      out.push({ kind: 'op', text: op });
      i += op.length;
      continue;
    }
    let j = i;
    while (j < text.length && !/\s/.test(text.charAt(j)) && !OPERATORS.some((o) => text.startsWith(o, j))) j += 1;
    out.push({ kind: 'word', text: text.slice(i, j) });
    i = j;
  }
  return out;
}

/** The clause as a tree, or null when it does not parse. An empty clause always holds. */
export function parseWhen(text: string): WhenNode | null {
  const tokens = tokenize(text);
  if (!tokens) return null;
  if (tokens.length === 0) return { kind: 'true' };
  let at = 0;
  const peek = () => tokens[at];
  const isOp = (t: Token | undefined, text: string) => t?.kind === 'op' && t.text === text;

  function or(): WhenNode | null {
    const nodes: WhenNode[] = [];
    for (;;) {
      const node = and();
      if (!node) return null;
      nodes.push(node);
      if (!isOp(peek(), '||')) break;
      at += 1;
    }
    return nodes.length === 1 && nodes[0] ? nodes[0] : { kind: 'or', nodes };
  }
  function and(): WhenNode | null {
    const nodes: WhenNode[] = [];
    for (;;) {
      const node = not();
      if (!node) return null;
      nodes.push(node);
      if (!isOp(peek(), '&&')) break;
      at += 1;
    }
    return nodes.length === 1 && nodes[0] ? nodes[0] : { kind: 'and', nodes };
  }
  function not(): WhenNode | null {
    if (isOp(peek(), '!')) {
      at += 1;
      const node = not();
      return node && { kind: 'not', node };
    }
    return primary();
  }
  function primary(): WhenNode | null {
    const token = peek();
    if (!token) return null;
    if (isOp(token, '(')) {
      at += 1;
      const node = or();
      if (!node || !isOp(peek(), ')')) return null;
      at += 1;
      return node;
    }
    if (token.kind !== 'word') return null;
    at += 1;
    const key = token.text;
    const next = peek();
    if (next?.kind === 'word' && (next.text === 'in' || next.text === 'not')) {
      const negated = next.text === 'not';
      at += 1;
      if (negated) {
        const word = peek();
        if (word?.kind !== 'word' || word.text !== 'in') return null;
        at += 1;
      }
      const list = peek();
      if (list?.kind !== 'word') return null;
      at += 1;
      return { kind: 'in', key, list: list.text, negated };
    }
    if (next?.kind === 'op' && next.text === '=~') {
      at += 1;
      const regex = peek();
      if (regex?.kind !== 'regex') return null;
      at += 1;
      return { kind: 'regex', key, regex: regex.regex, negated: false };
    }
    const op = next?.kind === 'op' ? COMPARISONS.find((c) => c === next.text) : undefined;
    if (op) {
      at += 1;
      const value = peek();
      if (value?.kind !== 'word') return null;
      at += 1;
      return { kind: 'compare', key, op, value: value.text };
    }
    if (key === 'true') return { kind: 'true' };
    if (key === 'false') return { kind: 'false' };
    return { kind: 'key', key };
  }

  const node = or();
  return node && at === tokens.length ? node : null;
}

function truthy(value: WhenValue): boolean {
  if (Array.isArray(value)) return value.length > 0;
  return Boolean(value);
}

function text(value: WhenValue): string {
  if (value === undefined) return '';
  return Array.isArray(value) ? value.join(',') : String(value);
}

export function evaluateWhen(node: WhenNode, context: WhenContext): boolean {
  switch (node.kind) {
    case 'true':
      return true;
    case 'false':
      return false;
    case 'key':
      return truthy(context[node.key]);
    case 'not':
      return !evaluateWhen(node.node, context);
    case 'and':
      return node.nodes.every((n) => evaluateWhen(n, context));
    case 'or':
      return node.nodes.some((n) => evaluateWhen(n, context));
    case 'regex':
      return node.regex.test(text(context[node.key])) !== node.negated;
    case 'in': {
      const list = context[node.list];
      const value = text(context[node.key]);
      const found = Array.isArray(list) ? list.includes(value) : typeof list === 'string' && list === value;
      return found !== node.negated;
    }
    case 'compare': {
      const value = context[node.key];
      if (node.op === '==' || node.op === '!=') {
        // `== true` and `== false` compare with a key's truth, as VS Code does.
        const equal =
          node.value === 'true' || node.value === 'false'
            ? truthy(value) === (node.value === 'true')
            : text(value) === node.value;
        return equal === (node.op === '==');
      }
      const a = Number(value);
      const b = Number(node.value);
      if (Number.isNaN(a) || Number.isNaN(b)) return false;
      return { '<': a < b, '>': a > b, '<=': a <= b, '>=': a >= b }[node.op];
    }
  }
}

const parsed = new Map<string, WhenNode | null>();

/** Whether a clause holds; no clause always does, and one that does not parse never does. */
export function whenHolds(clause: string | undefined, context: WhenContext): boolean {
  if (!clause) return true;
  let node = parsed.get(clause);
  if (node === undefined) {
    node = parseWhen(clause);
    parsed.set(clause, node);
  }
  return node ? evaluateWhen(node, context) : false;
}
