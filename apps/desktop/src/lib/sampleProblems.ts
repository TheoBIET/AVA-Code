import type { Diagnostic } from './diagnostics';
import type { ProjectProblems } from './projectProblems';

const problem = (
  line: number,
  column: number,
  length: number,
  severity: Diagnostic['severity'],
  message: string,
  source: string,
): Diagnostic => ({ line, column, endLine: line, endColumn: column + length, severity, message, source });

/** The demo store's problems, as its linters would find them over the whole folder. */
export function sampleProblems(): ProjectProblems {
  const files = [
    {
      path: 'apps/web/src/checkout/CheckoutForm.tsx',
      diagnostics: [
        problem(
          5,
          9,
          3,
          'warning',
          "Variable 'key' is declared but never used. Unused variables should start with a '_'.",
          'oxlint eslint(no-unused-vars)',
        ),
        problem(6, 54, 6, 'error', "Type 'string' is not assignable to type 'number'.", 'typescript TS2322'),
      ],
    },
    {
      path: 'apps/web/src/checkout/pay.ts',
      diagnostics: [
        problem(
          1,
          10,
          19,
          'error',
          "Module '\"@halden/checkout\"' has no exported member 'createPaymentIntent'.",
          'typescript TS2305',
        ),
        problem(7, 3, 4, 'warning', "Unexpected 'todo' comment.", 'oxlint eslint(no-warning-comments)'),
      ],
    },
    {
      path: 'packages/ui/src/button.tsx',
      diagnostics: [
        problem(
          4,
          8,
          5,
          'warning',
          'Async function without a promise: nothing here is awaited.',
          'oxlint typescript(require-await)',
        ),
      ],
    },
  ];
  return { linters: ['oxlint', 'TypeScript'], files, total: 5, failures: [], ms: 4200 };
}
