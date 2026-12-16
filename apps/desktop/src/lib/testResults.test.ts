import { describe, expect, it } from 'vitest';

import { parseCargo, parseJestReport, parsePytest, stripAnsi } from './testResults';

describe('parseJestReport', () => {
  it('reads Vitest’s JSON report: outcomes, durations, failures and where they happened', () => {
    const report = JSON.stringify({
      numFailedTests: 1,
      testResults: [
        {
          name: '/Users/jules/dev/halden-store/apps/web/src/checkout/pay.test.ts',
          status: 'failed',
          message: '',
          assertionResults: [
            {
              ancestorTitles: ['pay', 'totals'],
              title: 'adds VAT',
              status: 'passed',
              duration: 3.4,
              failureMessages: [],
            },
            {
              ancestorTitles: ['pay', 'totals'],
              title: 'rounds to the cent',
              status: 'failed',
              duration: 12,
              failureMessages: [
                'AssertionError: expected 1999 to be 2000\n    at /Users/jules/dev/halden-store/apps/web/src/checkout/pay.test.ts:31:24\n    at file:///node_modules/vitest/dist/runner.js:1:1',
              ],
              location: { line: 29, column: 5 },
            },
            { ancestorTitles: [], title: 'later', status: 'todo', failureMessages: [] },
          ],
        },
      ],
    });
    const { results, fileFailures } = parseJestReport(report);
    expect(fileFailures).toEqual([]);
    expect(results.map((r) => [r.name, r.status, r.durationMs])).toEqual([
      ['pay totals adds VAT', 'passed', 3],
      ['pay totals rounds to the cent', 'failed', 12],
      ['later', 'skipped', null],
    ]);
    expect(results[1]?.message).toContain('expected 1999 to be 2000');
    expect(results[1]?.location).toEqual({
      file: '/Users/jules/dev/halden-store/apps/web/src/checkout/pay.test.ts',
      line: 31,
    });
  });

  it('reports a file that failed before its tests ran', () => {
    const report = JSON.stringify({
      testResults: [
        {
          name: '/p/a.test.ts',
          status: 'failed',
          message: '\u001b[31mSyntaxError: Unexpected token\u001b[39m',
          assertionResults: [],
        },
      ],
    });
    expect(parseJestReport(report).fileFailures).toEqual([
      { file: '/p/a.test.ts', message: 'SyntaxError: Unexpected token' },
    ]);
    expect(parseJestReport('not json').results).toEqual([]);
  });
});

describe('parsePytest', () => {
  it('reads -rA’s summary and the failures’ tracebacks', () => {
    const output = `============================= test session starts ==============================
collected 4 items

tests/test_ranking.py .F.s                                               [100%]

=================================== FAILURES ===================================
____________________ TestDiversity.test_no_duplicates[3] _____________________

self = <tests.test_ranking.TestDiversity object at 0x1046d2f90>, k = 3

    def test_no_duplicates(self, k):
        ids = rank(SAMPLE, k)
>       assert len(set(ids)) == k
E       assert 2 == 3

tests/test_ranking.py:27: AssertionError
=========================== short test summary info ============================
PASSED tests/test_ranking.py::test_scores_sorted
PASSED tests/test_ranking.py::TestDiversity::test_no_duplicates[2]
FAILED tests/test_ranking.py::TestDiversity::test_no_duplicates[3] - assert 2 == 3
SKIPPED [1] tests/test_ranking.py:40: needs a GPU
==================== 1 failed, 2 passed, 1 skipped in 0.41s ====================
`;
    const { results } = parsePytest(output);
    expect(results.map((r) => [r.name, r.status])).toEqual([
      ['tests/test_ranking.py::test_scores_sorted', 'passed'],
      ['tests/test_ranking.py::TestDiversity::test_no_duplicates[2]', 'passed'],
      ['tests/test_ranking.py::TestDiversity::test_no_duplicates[3]', 'failed'],
    ]);
    expect(results[2]?.message).toContain('E       assert 2 == 3');
    expect(results[2]?.location).toEqual({ file: 'tests/test_ranking.py', line: 27 });
  });

  it('counts errors as failures', () => {
    const { results } = parsePytest("ERROR tests/test_db.py::test_reads - fixture 'db' not found\n");
    expect(results).toEqual([
      {
        file: null,
        name: 'tests/test_db.py::test_reads',
        status: 'failed',
        durationMs: null,
        message: "fixture 'db' not found",
        location: null,
      },
    ]);
  });
});

describe('parseCargo', () => {
  it('reads libtest’s lines, captured output and panics', () => {
    const output = `   Compiling halden-pricing v0.3.0 (/Users/jules/dev/halden-store/services/pricing)
    Finished \`test\` profile [unoptimized + debuginfo] target(s) in 4.12s
     Running unittests src/lib.rs (target/debug/deps/halden_pricing-1f2e3d4c)

running 3 tests
test rules::tests::applies_coupon ... ok
test rules::tests::caps_discount ... FAILED
test rules::tests::slow_rates ... ignored, needs the rates API

failures:

---- rules::tests::caps_discount stdout ----

thread 'rules::tests::caps_discount' panicked at services/pricing/src/rules.rs:88:9:
assertion \`left == right\` failed
  left: 1500
 right: 1000
note: run with \`RUST_BACKTRACE=1\` environment variable to display a backtrace


failures:
    rules::tests::caps_discount

test result: FAILED. 1 passed; 1 failed; 1 ignored; 0 measured; 0 filtered out; finished in 0.00s
`;
    const { results } = parseCargo(output);
    expect(results.map((r) => [r.name, r.status])).toEqual([
      ['rules::tests::applies_coupon', 'passed'],
      ['rules::tests::caps_discount', 'failed'],
      ['rules::tests::slow_rates', 'skipped'],
    ]);
    expect(results[1]?.message).toContain('left: 1500');
    expect(results[1]?.message).not.toContain('RUST_BACKTRACE');
    expect(results[1]?.location).toEqual({ file: 'services/pricing/src/rules.rs', line: 88 });
  });
});

describe('stripAnsi', () => {
  it('takes colours out', () => {
    expect(stripAnsi('\u001b[32m✓\u001b[39m ok \u001b[1;31mFAIL\u001b[0m')).toBe('✓ ok FAIL');
  });
});
