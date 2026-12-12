/**
 * The runners' results, read: Vitest's and Jest's JSON report, pytest's `-rA` summary and failure sections, libtest's
 * plain output (`cargo test`'s JSON needs a nightly toolchain). Each result names its test as discovery does
 * (`testing.rs`): the file and the titles joined by spaces, pytest's node id, the Rust path.
 */

export type ResultStatus = 'passed' | 'failed' | 'skipped';

export type TestLocation = { file: string; line: number };

export type ParsedResult = {
  /** Vitest and Jest: the test file, absolute as the report writes it. */
  file: string | null;
  name: string;
  status: ResultStatus;
  durationMs: number | null;
  message: string | null;
  /** Where it failed; the path as the runner wrote it (absolute, or from the runner's folder). */
  location: TestLocation | null;
};

/** A whole file that failed before its tests ran (a syntax error, an import that throws). */
export type FileFailure = { file: string; message: string };

export type ParsedRun = { results: ParsedResult[]; fileFailures: FileFailure[] };

// oxlint-disable-next-line no-control-regex -- ANSI escapes are control characters.
const ANSI = /\u001b\[[0-9;?]*[ -/]*[@-~]/g;

/** A runner's output without its terminal colours. */
export function stripAnsi(text: string): string {
  return text.replace(ANSI, '');
}

function statusOf(value: unknown): ResultStatus {
  if (value === 'passed') return 'passed';
  if (value === 'failed') return 'failed';
  return 'skipped';
}

/** The first `path:line:column` in a stack, the test's own file first. */
function stackLocation(message: string, file: string | null): TestLocation | null {
  const found = [...message.matchAll(/(?:\(|\s|❯ |^)((?:\/|[A-Za-z]:\\)?[^\s():]+\.[a-z]{1,4}):(\d+):\d+/gm)];
  const hits = found.map((m) => ({ file: m[1] ?? '', line: Number(m[2]) }));
  const own = file ? hits.find((h) => file.endsWith(h.file) || h.file.endsWith(file)) : undefined;
  return own ?? hits.find((h) => !h.file.includes('node_modules')) ?? null;
}

/** Vitest's `--reporter=json` and Jest's `--json`: the same shape. */
export function parseJestReport(report: string): ParsedRun {
  let json: unknown;
  try {
    json = JSON.parse(report);
  } catch {
    return { results: [], fileFailures: [] };
  }
  const files = isObject(json) && Array.isArray(json.testResults) ? json.testResults : [];
  const results: ParsedResult[] = [];
  const fileFailures: FileFailure[] = [];
  for (const entry of files) {
    if (!isObject(entry)) continue;
    const file = typeof entry.name === 'string' ? entry.name : null;
    const assertions = Array.isArray(entry.assertionResults) ? entry.assertionResults : [];
    if (file && assertions.length === 0 && entry.status === 'failed') {
      fileFailures.push({ file, message: stripAnsi(typeof entry.message === 'string' ? entry.message : '') });
    }
    for (const a of assertions) {
      if (!isObject(a)) continue;
      const titles = [
        ...(Array.isArray(a.ancestorTitles) ? a.ancestorTitles.filter((t) => typeof t === 'string') : []),
        typeof a.title === 'string' ? a.title : '',
      ];
      const failures = Array.isArray(a.failureMessages)
        ? a.failureMessages.filter((m): m is string => typeof m === 'string')
        : [];
      const message = failures.length ? stripAnsi(failures.join('\n\n')) : null;
      const declared =
        isObject(a.location) && typeof a.location.line === 'number' && file ? { file, line: a.location.line } : null;
      results.push({
        file,
        name: titles.join(' '),
        status: statusOf(a.status),
        durationMs: typeof a.duration === 'number' ? Math.round(a.duration) : null,
        message,
        location: (message && stackLocation(message, file)) || declared,
      });
    }
  }
  return { results, fileFailures };
}

/**
 * pytest with `-rA`: the short summary gives each test's outcome by node id; the FAILURES and ERRORS sections the
 * traceback, ending in `path:line: Error`.
 */
export function parsePytest(output: string): ParsedRun {
  const text = stripAnsi(output);
  const lines = text.split('\n');
  const results: ParsedResult[] = [];
  const sections = new Map<string, string>();
  let section: string | null = null;
  let body: string[] = [];
  const flush = () => {
    if (section) sections.set(section, body.join('\n').trim());
    section = null;
    body = [];
  };
  let inDetails = false;
  for (const line of lines) {
    if (/^=+ (FAILURES|ERRORS) =+$/.test(line)) {
      flush();
      inDetails = true;
      continue;
    }
    if (/^=+ .* =+$/.test(line)) {
      flush();
      inDetails = false;
      continue;
    }
    const header = /^_{3,} (?:ERROR at \w+ of )?(.+?) _{3,}$/.exec(line);
    if (inDetails && header?.[1]) {
      flush();
      section = header[1];
      continue;
    }
    if (section) body.push(line);
    const outcome = /^(PASSED|FAILED|ERROR|XFAIL|XPASS) (\S+::\S+)(?: - (.*))?$/.exec(line);
    const word = outcome?.[1];
    const nodeid = outcome?.[2];
    if (word && nodeid) {
      const reason = outcome[3];
      const status = PYTEST_STATUS[word] ?? 'failed';
      results.push({ file: null, name: nodeid, status, durationMs: null, message: reason ?? null, location: null });
    }
  }
  flush();
  for (const result of results) {
    if (result.status !== 'failed') continue;
    // Sections are headed `TestClass.test_name[param]`; node ids `file::TestClass::test_name[param]`.
    const tail = result.name.split('::').slice(1).join('.');
    const detail = sections.get(tail);
    if (!detail) continue;
    result.message = detail;
    const where = [...detail.matchAll(/^(\S+\.py):(\d+): /gm)].at(-1);
    if (where?.[1]) result.location = { file: where[1], line: Number(where[2]) };
  }
  return { results, fileFailures: [] };
}

const PYTEST_STATUS: Record<string, ResultStatus> = { PASSED: 'passed', XPASS: 'passed', XFAIL: 'skipped' };

const CARGO_STATUS: Record<string, ResultStatus> = { ok: 'passed', FAILED: 'failed', ignored: 'skipped' };

/** libtest's plain output: `test path ... ok`, then each failure's captured output and panic. */
export function parseCargo(output: string): ParsedRun {
  const text = stripAnsi(output);
  const results = new Map<string, ParsedResult>();
  for (const match of text.matchAll(/^test (\S+) \.\.\. (ok|FAILED|ignored)(?:,.*)?$/gm)) {
    const [, name, word] = match;
    if (!name) continue;
    results.set(name, {
      file: null,
      name,
      status: CARGO_STATUS[word ?? ''] ?? 'skipped',
      durationMs: null,
      message: null,
      location: null,
    });
  }
  // `---- path stdout ----` up to the next one or the list of failures.
  const blocks = text.split(/^---- (\S+) stdout ----$/m);
  for (let i = 1; i < blocks.length; i += 2) {
    const name = blocks[i];
    const block = (blocks[i + 1] ?? '').split(/^failures:$/m)[0]?.trim() ?? '';
    const result = name ? results.get(name) : undefined;
    if (!result) continue;
    result.message = block.replace(/^note: run with `RUST_BACKTRACE=1`.*$/m, '').trim();
    const panic = /panicked at ([^\s:]+):(\d+):\d+/.exec(block);
    if (panic?.[1]) result.location = { file: panic[1], line: Number(panic[2]) };
  }
  return { results: [...results.values()], fileFailures: [] };
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}
