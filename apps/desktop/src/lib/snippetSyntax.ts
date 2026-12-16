/**
 * VS Code's snippet syntax, expanded: `$1`, `${1:default}`, `${1|one,two|}`, `$0`, `$TM_FILENAME`, `${NAME:default}`,
 * `${NAME/regex/format/flags}`, and the escapes `\$`, `\}`, `\\`. CodeMirror has one level of fields and no choices: a
 * placeholder inside another is part of the outer one's text, and a choice starts on its first value.
 */
type Transform = { pattern: RegExp; format: string };
type Node =
  | string
  | { stop: number; body: Node[] }
  | { variable: string; body: Node[] | null; transform: Transform | null };

/** A tab stop in the expanded text; the same number several times is edited in one go, 0 comes last. */
export type Stop = { stop: number; from: number; to: number };
export type Expanded = { text: string; stops: Stop[] };

/** A variable's value; '' when there is nothing to say, undefined when VS Code has no such variable. */
export type Variables = (name: string) => string | undefined;

class Parser {
  private at = 0;
  constructor(private readonly source: string) {}

  /** The nodes up to `end` (taken too), or to the end of the source without one; null when `end` never comes. */
  nodes(end: string | null): Node[] | null {
    const out: Node[] = [];
    let text = '';
    const flush = () => {
      if (text) out.push(text);
      text = '';
    };
    while (this.at < this.source.length) {
      const char = this.source.charAt(this.at);
      const next = this.source.charAt(this.at + 1);
      if (char === '\\' && (next === '$' || next === '}' || next === '\\')) {
        text += next;
        this.at += 2;
      } else if (char === end) {
        this.at += 1;
        flush();
        return out;
      } else {
        const node = char === '$' ? this.dollar() : null;
        if (node) {
          flush();
          out.push(node);
        } else {
          text += char;
          this.at += 1;
        }
      }
    }
    flush();
    return end === null ? out : null;
  }

  private take(pattern: RegExp): string | null {
    const sticky = new RegExp(pattern.source, `${pattern.flags}y`);
    sticky.lastIndex = this.at;
    const found = sticky.exec(this.source)?.[0] ?? null;
    if (found !== null) this.at += found.length;
    return found;
  }

  /** What a `$` starts, or null (and nothing read) when it is only a dollar. */
  private dollar(): Node | null {
    const start = this.at;
    this.at += 1;
    const braced = this.take(/\{/) !== null;
    const digits = this.take(/\d+/);
    const name = digits === null ? this.take(/[a-z_]\w*/i) : null;
    let node: Node | null = null;
    if (digits !== null) node = braced ? this.stop(Number(digits)) : { stop: Number(digits), body: [] };
    else if (name !== null) node = braced ? this.variable(name) : { variable: name, body: null, transform: null };
    if (!node) this.at = start;
    return node;
  }

  private stop(stop: number): Node | null {
    if (this.take(/\}/) !== null) return { stop, body: [] };
    if (this.take(/:/) !== null) {
      const body = this.nodes('}');
      return body && { stop, body };
    }
    const choices = this.take(/\|(?:\\[^]|[^\\|])*\|\}/);
    if (choices !== null) {
      const first = /^(?:\\[^]|[^\\,])*/.exec(choices.slice(1, -2))?.[0] ?? '';
      return { stop, body: [first.replace(/\\([,|\\$}])/g, '$1')] };
    }
    // A transform on a tab stop runs as it is left, which CodeMirror does not do: the stop stays.
    return this.transform() ? { stop, body: [] } : null;
  }

  private variable(variable: string): Node | null {
    if (this.take(/\}/) !== null) return { variable, body: null, transform: null };
    if (this.take(/:/) !== null) {
      const body = this.nodes('}');
      return body && { variable, body, transform: null };
    }
    const transform = this.transform();
    return transform && { variable, body: null, transform };
  }

  /** `/regex/format/flags}`; a format's own `${1:/upcase}` holds slashes. */
  private transform(): Transform | null {
    const pattern = this.take(/\/(?:\\[^]|[^\\/])*\//);
    if (pattern === null) return null;
    const format = this.take(/(?:\\[^]|\$\{[^}]*\}|[^\\/])*\//);
    const flags = this.take(/[a-z]*\}/);
    if (format === null || flags === null) return null;
    try {
      return { pattern: new RegExp(pattern.slice(1, -1), flags.slice(0, -1)), format: format.slice(0, -1) };
    } catch {
      return null;
    }
  }
}

const words = (text: string) => text.match(/[\p{L}\p{N}]+/gu) ?? [];
const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

const CASES: Record<string, (text: string) => string> = {
  upcase: (text) => text.toUpperCase(),
  downcase: (text) => text.toLowerCase(),
  capitalize: capital,
  pascalcase: (text) => words(text).map(capital).join(''),
  camelcase: (text) => {
    const pascal = words(text).map(capital).join('');
    return pascal.charAt(0).toLowerCase() + pascal.slice(1);
  },
};

/** One match written as a transform's format says: `$1`, `${1:/upcase}`, `${1:+if}`, `${1:?if:else}`, `${1:-else}`. */
function formatted(format: string, groups: (string | undefined)[]): string {
  return format.replace(
    /\\([^])|\$(\d+)|\$\{(\d+)(?::([^}]*))?\}/g,
    (
      _all,
      escaped: string | undefined,
      plain: string | undefined,
      braced: string | undefined,
      how: string | undefined,
    ) => {
      if (escaped !== undefined) return ({ n: '\n', t: '\t' } as Record<string, string>)[escaped] ?? escaped;
      const value = groups[Number(plain ?? braced)] ?? '';
      if (!how) return value;
      if (how.startsWith('/')) return CASES[how.slice(1)]?.(value) ?? value;
      if (how.startsWith('+')) return value ? how.slice(1) : '';
      if (how.startsWith('?')) {
        const colon = how.indexOf(':');
        if (colon < 0) return value ? how.slice(1) : '';
        return value ? how.slice(1, colon) : how.slice(colon + 1);
      }
      return value || how.replace(/^-/, '');
    },
  );
}

function transformed(value: string, { pattern, format }: Transform): string {
  return value.replace(pattern, (...args: unknown[]) => {
    const end = args.findIndex((a) => typeof a === 'number');
    return formatted(
      format,
      args.slice(0, end).map((a) => (typeof a === 'string' ? a : undefined)),
    );
  });
}

/** Text of several lines (a selection, the clipboard) moved to `indent`, its own common indentation taken off. */
function reindented(value: string, indent: string): string {
  const [first = '', ...rest] = value.split(/\r\n?|\n/);
  if (rest.length === 0) return first;
  const leads = rest.filter((l) => l.trim()).map((l) => /^\s*/.exec(l)?.[0].length ?? 0);
  const common = leads.length ? Math.min(...leads) : 0;
  return [first.trimStart(), ...rest.map((l) => (l.trim() ? indent + l.slice(common) : ''))].join('\n');
}

/**
 * The text a snippet writes and its tab stops. Lines after the first start with `base` (the indentation of the line it
 * goes in), and a body's leading tabs become `unit`. The last stop is `$0`, at the end when the body has none.
 */
export function expandSnippet(body: string, variables: Variables, base = '', unit = '\t'): Expanded {
  const nodes = new Parser(body.replace(/\r\n?/g, '\n')).nodes(null) ?? [];
  // `$1` alone shows what `${1:default}` says, wherever that is.
  const defaults = new Map<number, Node[]>();
  const collect = (list: Node[]) => {
    for (const node of list) {
      if (typeof node === 'string') continue;
      if ('stop' in node && node.body.length > 0 && !defaults.has(node.stop)) defaults.set(node.stop, node.body);
      if (node.body) collect(node.body);
    }
  };
  collect(nodes);

  let text = '';
  let lineStart = false;
  const stops: Stop[] = [];
  const write = (part: string) => {
    for (const char of part) {
      if (char === '\n') {
        text += `\n${base}`;
        lineStart = true;
      } else if (char === '\t' && lineStart) {
        text += unit;
      } else {
        text += char;
        lineStart = false;
      }
    }
  };
  const render = (list: Node[], within: number[]) => {
    for (const node of list) {
      if (typeof node === 'string') {
        write(node);
      } else if ('stop' in node) {
        const from = text.length;
        const content = node.body.length > 0 ? node.body : (defaults.get(node.stop) ?? []);
        if (!within.includes(node.stop)) render(content, [...within, node.stop]);
        if (within.length === 0) stops.push({ stop: node.stop, from, to: text.length });
      } else {
        const value = variables(node.variable);
        if (value) {
          const line = text.slice(text.lastIndexOf('\n') + 1);
          const indent = text.includes('\n') ? (/^\s*/.exec(line)?.[0] ?? '') : base;
          text += reindented(node.transform ? transformed(value, node.transform) : value, indent);
          lineStart = false;
        } else if (node.transform) {
          write(transformed('', node.transform));
        } else if (node.body) {
          render(node.body, within);
        } else if (value === undefined) {
          write(node.variable);
        }
      }
    }
  };
  render(nodes, []);
  if (!stops.some((s) => s.stop === 0)) stops.push({ stop: 0, from: text.length, to: text.length });
  return { text, stops };
}

/** Characters no source uses, in place of those CodeMirror's template reads as its own. */
const MARKS: Record<string, string> = { '{': '', '}': '', '\n': '' };
const UNMARK: Record<string, string> = Object.fromEntries(Object.entries(MARKS).map(([char, mark]) => [mark, char]));

/**
 * An expanded snippet as a template for CodeMirror's `snippet()`. Its fields cannot hold a brace or a new line and its
 * indentation is done already, so those are marked; `unmarked` puts them back, one character for one, as it goes in.
 */
export function templateOf({ text, stops }: Expanded): string {
  const mark = (part: string) => part.replace(/[{}\n]/g, (char) => MARKS[char] ?? char);
  let out = '';
  let at = 0;
  for (const { stop, from, to } of stops) {
    out += mark(text.slice(at, from));
    out += from === to ? `\${${stop}}` : `\${${stop}:${mark(text.slice(from, to))}}`;
    at = to;
  }
  return out + mark(text.slice(at));
}

export const unmarked = (text: string) => text.replace(/[-]/g, (mark) => UNMARK[mark] ?? mark);
