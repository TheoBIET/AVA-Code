/*
 * The browser backend's samples for the Code tab's VS Code-style features: the tests of Halden's store and how a run
 * of them goes, the themes VS Code and Cursor have installed on Jules's Mac, and VS Code's keybindings.json there.
 */
import type {
  EditorKeybindings,
  InstalledTheme,
  Snippet,
  TestNode,
  TestRunner,
  TestRunOutput,
  TestTarget,
  VsCodeTheme,
} from './api';

const ROOT = '/Users/jules/dev/halden-store';

export const SAMPLE_TEST_FILES: Record<string, string> = {
  'apps/web/src/checkout/pay.test.ts': `import { describe, expect, it, vi } from 'vitest';

import { charge, totalOf } from './pay';
import { stripe } from './stripe';

vi.mock('./stripe');

describe('pay', () => {
  describe('totals', () => {
    it('adds VAT for the delivery country', () => {
      expect(totalOf({ items: [{ price: 4200, qty: 1 }], country: 'FR' })).toBe(5040);
    });

    it('rounds to the cent', () => {
      expect(totalOf({ items: [{ price: 1666, qty: 1 }], country: 'DE' })).toBe(1983);
    });

    it('applies the coupon before tax', () => {
      expect(totalOf({ items: [{ price: 5000, qty: 2 }], country: 'FR', coupon: 'SPRING10' })).toBe(10800);
    });
  });

  describe('charge', () => {
    it('sends the amount in cents to Stripe', async () => {
      await charge({ amount: 5040, currency: 'eur' });
      expect(stripe.paymentIntents.create).toHaveBeenCalledWith(expect.objectContaining({ amount: 5040 }));
    });

    it('retries once when the card network times out', async () => {
      vi.mocked(stripe.paymentIntents.create).mockRejectedValueOnce(new Error('ETIMEDOUT'));
      await charge({ amount: 5040, currency: 'eur' });
      expect(stripe.paymentIntents.create).toHaveBeenCalledTimes(2);
    });
  });
});
`,
  'apps/web/src/checkout/CouponField.test.tsx': `import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';

import { CouponField } from './CouponField';

describe('CouponField', () => {
  it('shows the discount once a code applies', async () => {
    render(<CouponField subtotal={10000} />);
    await userEvent.type(screen.getByLabelText('Coupon'), 'SPRING10{enter}');
    expect(screen.getByText('−€10.00')).toBeInTheDocument();
  });

  it('says why an expired code is refused', async () => {
    render(<CouponField subtotal={10000} />);
    await userEvent.type(screen.getByLabelText('Coupon'), 'WINTER24{enter}');
    expect(screen.getByRole('alert')).toHaveTextContent('This code expired on 31 March.');
  });
});
`,
  'services/recommender/tests/test_ranking.py': `import pytest

from recommender.ranking import SAMPLE, rank


def test_scores_sorted():
    scores = [item.score for item in rank(SAMPLE, 5)]
    assert scores == sorted(scores, reverse=True)


class TestDiversity:
    @pytest.mark.parametrize("k", [2, 3])
    def test_no_duplicates(self, k):
        ids = [item.product_id for item in rank(SAMPLE, k)]
        assert len(set(ids)) == k

    def test_one_per_brand(self):
        brands = [item.brand for item in rank(SAMPLE, 4)]
        assert len(brands) == len(set(brands))
`,
};

const lineOf = (file: string, needle: string) =>
  (SAMPLE_TEST_FILES[file] ?? '').split('\n').findIndex((l) => l.includes(needle)) + 1 || null;

/** `describe` and `it` as the backend finds them: ids, names and lines. */
function jsTree(runner: string, file: string, tree: [string, ([string, string[]] | string)[]][]): TestNode {
  const node = (titles: string[], kind: TestNode['kind'], children: TestNode[]): TestNode => ({
    id: `${runner}::${file}::${titles.join(' › ')}`,
    label: titles.at(-1) ?? '',
    kind,
    file,
    line: lineOf(file, `'${titles.at(-1) ?? ''}'`),
    name: titles.join(' '),
    group: null,
    children,
  });
  const children = tree.map(([suite, items]) =>
    node(
      [suite],
      'suite',
      items.map((item) =>
        typeof item === 'string'
          ? node([suite, item], 'test', [])
          : node(
              [suite, item[0]],
              'suite',
              item[1].map((t) => node([suite, item[0], t], 'test', [])),
            ),
      ),
    ),
  );
  return {
    id: `${runner}::${file}`,
    label: file.split('/').pop() ?? file,
    kind: 'file',
    file,
    line: null,
    name: '',
    group: null,
    children,
  };
}

function pytestTree(): TestNode {
  const runner = 'pytest:services/recommender';
  const file = 'services/recommender/tests/test_ranking.py';
  const rel = 'tests/test_ranking.py';
  const test = (path: string, label: string, needle: string): TestNode => ({
    id: `${runner}::${rel}::${path}`,
    label,
    kind: 'test',
    file,
    line: lineOf(file, needle),
    name: `${rel}::${path}`,
    group: null,
    children: [],
  });
  return {
    id: `${runner}::${rel}`,
    label: 'test_ranking.py',
    kind: 'file',
    file,
    line: null,
    name: rel,
    group: null,
    children: [
      test('test_scores_sorted', 'test_scores_sorted', 'def test_scores_sorted'),
      {
        id: `${runner}::${rel}::TestDiversity`,
        label: 'TestDiversity',
        kind: 'suite',
        file,
        line: lineOf(file, 'class TestDiversity'),
        name: `${rel}::TestDiversity`,
        group: null,
        children: [
          test('TestDiversity::test_no_duplicates[2]', 'test_no_duplicates[2]', 'def test_no_duplicates'),
          test('TestDiversity::test_no_duplicates[3]', 'test_no_duplicates[3]', 'def test_no_duplicates'),
          test('TestDiversity::test_one_per_brand', 'test_one_per_brand', 'def test_one_per_brand'),
        ],
      },
    ],
  };
}

export function sampleTestRunners(): TestRunner[] {
  const web = 'vitest:apps/web';
  return [
    {
      id: web,
      kind: 'vitest',
      dir: 'apps/web',
      error: null,
      items: [
        jsTree(web, 'apps/web/src/checkout/CouponField.test.tsx', [
          ['CouponField', ['shows the discount once a code applies', 'says why an expired code is refused']],
        ]),
        jsTree(web, 'apps/web/src/checkout/pay.test.ts', [
          [
            'pay',
            [
              ['totals', ['adds VAT for the delivery country', 'rounds to the cent', 'applies the coupon before tax']],
              ['charge', ['sends the amount in cents to Stripe', 'retries once when the card network times out']],
            ],
          ],
        ]),
      ],
    },
    {
      id: 'pytest:services/recommender',
      kind: 'pytest',
      dir: 'services/recommender',
      error: null,
      items: [pytestTree()],
    },
  ];
}

const FAILING = 'pay totals rounds to the cent';

/** A Vitest JSON report for every test of the sample: one fails, on a rounding error. */
function vitestReport(): string {
  const runner = sampleTestRunners()[0];
  const leaves = (n: TestNode): TestNode[] => (n.kind === 'test' ? [n] : n.children.flatMap(leaves));
  return JSON.stringify({
    testResults: (runner?.items ?? []).map((file) => ({
      name: `${ROOT}/${file.file}`,
      status: 'passed',
      message: '',
      assertionResults: leaves(file).map((t, i) => {
        const titles = t.id.split('::').pop()?.split(' › ') ?? [];
        const failed = t.name === FAILING;
        return {
          ancestorTitles: titles.slice(0, -1),
          title: titles.at(-1),
          status: failed ? 'failed' : 'passed',
          duration: [4, 11, 3, 27, 9, 61, 18][i % 7],
          failureMessages: failed
            ? [
                `AssertionError: expected 1982 to be 1983 // Object.is equality\n\n- Expected\n+ Received\n\n- 1983\n+ 1982\n\n ❯ ${ROOT}/${t.file}:15:76`,
              ]
            : [],
        };
      }),
    })),
  });
}

const VITEST_OUTPUT = [
  '\n RUN  v3.2.4 /Users/jules/dev/halden-store/apps/web\n\n',
  ' ✓ src/checkout/CouponField.test.tsx (2 tests) 212ms\n',
  ' ❯ src/checkout/pay.test.ts (5 tests | 1 failed) 38ms\n',
  '   × pay > totals > rounds to the cent 11ms\n     → expected 1982 to be 1983 // Object.is equality\n',
  '\n Test Files  1 failed | 1 passed (2)\n      Tests  1 failed | 6 passed (7)\n   Duration  1.48s\n',
];

const PYTEST_OUTPUT = [
  '============================= test session starts ==============================\nplatform darwin -- Python 3.13.1, pytest-8.3.4\ncollected 4 items\n\n',
  'tests/test_ranking.py ....                                               [100%]\n\n',
  '=========================== short test summary info ============================\nPASSED tests/test_ranking.py::test_scores_sorted\nPASSED tests/test_ranking.py::TestDiversity::test_no_duplicates[2]\nPASSED tests/test_ranking.py::TestDiversity::test_no_duplicates[3]\nPASSED tests/test_ranking.py::TestDiversity::test_one_per_brand\n============================== 4 passed in 0.36s ===============================\n',
];

/** A run, as the backend streams it: the output in a few chunks, then the report. */
export async function sampleTestRun(
  runnerId: string,
  _targets: TestTarget[],
  onOutput: (chunk: string) => void,
): Promise<TestRunOutput> {
  const chunks = runnerId.startsWith('pytest') ? PYTEST_OUTPUT : VITEST_OUTPUT;
  for (const chunk of chunks) {
    await new Promise((resolve) => setTimeout(resolve, 260));
    onOutput(chunk);
  }
  const output = chunks.join('');
  return {
    code: runnerId.startsWith('pytest') ? 0 : 1,
    output,
    report: runnerId.startsWith('vitest') ? vitestReport() : null,
    stopped: false,
  };
}

export const SAMPLE_INSTALLED_THEMES: InstalledTheme[] = [
  {
    editor: 'VS Code',
    extension: 'Ayu',
    label: 'Ayu Mirage',
    uiTheme: 'vs-dark',
    path: '/Users/jules/.vscode/extensions/teabyii.ayu-1.0.5/themes/ayu-mirage.json',
  },
  {
    editor: 'VS Code',
    extension: 'Theme - Monokai Dimmed',
    label: 'Monokai Dimmed',
    uiTheme: 'vs-dark',
    path: '/Applications/Visual Studio Code.app/Contents/Resources/app/extensions/theme-monokai-dimmed/themes/dimmed-monokai-color-theme.json',
  },
  {
    editor: 'Cursor',
    extension: 'Night Owl',
    label: 'Night Owl',
    uiTheme: 'vs-dark',
    path: '/Users/jules/.cursor/extensions/sdras.night-owl-2.1.1/themes/Night Owl-color-theme.json',
  },
  {
    editor: 'Cursor',
    extension: 'Night Owl',
    label: 'Night Owl Light',
    uiTheme: 'vs',
    path: '/Users/jules/.cursor/extensions/sdras.night-owl-2.1.1/themes/Night Owl-Light-color-theme.json',
  },
  {
    editor: 'VS Code',
    extension: 'Theme - Quiet Light',
    label: 'Quiet Light',
    uiTheme: 'vs',
    path: '/Applications/Visual Studio Code.app/Contents/Resources/app/extensions/theme-quietlight/themes/quietlight-color-theme.json',
  },
];

/** The colours of each sample theme, as its file has them (the main ones). */
const SAMPLE_THEME_COLORS: Record<string, Pick<VsCodeTheme, 'colors' | 'tokenColors' | 'type'>> = {
  'Night Owl': {
    type: 'dark',
    colors: {
      'editor.background': '#011627',
      'editor.foreground': '#d6deeb',
      'editor.selectionBackground': '#1d3b53',
      'editor.lineHighlightBackground': '#0003',
      'editorCursor.foreground': '#80a4c2',
      'editorLineNumber.foreground': '#4b6479',
      'editorLineNumber.activeForeground': '#c5e4fd',
      'sideBar.background': '#011627',
      'activityBar.background': '#011627',
      'titleBar.activeBackground': '#011627',
      'list.hoverBackground': '#011627',
      'list.activeSelectionBackground': '#234d708c',
      'button.background': '#7e57c2cc',
      'button.foreground': '#ffffffcc',
      focusBorder: '#122d42',
      'panel.border': '#5f7e97',
      'input.border': '#5f7e97',
      descriptionForeground: '#ffffffb3',
      errorForeground: '#ef5350',
      'editorWarning.foreground': '#b39554',
      'gitDecoration.addedResourceForeground': '#9ccc65ff',
    },
    tokenColors: [
      {
        scope: ['comment', 'punctuation.definition.comment'],
        settings: { foreground: '#637777', fontStyle: 'italic' },
      },
      { scope: ['string', 'string.quoted'], settings: { foreground: '#ecc48d' } },
      { scope: ['constant.numeric'], settings: { foreground: '#f78c6c' } },
      { scope: ['constant.language.boolean', 'constant.language'], settings: { foreground: '#ff5874' } },
      {
        scope: ['keyword', 'storage.type', 'storage.modifier'],
        settings: { foreground: '#c792ea', fontStyle: 'italic' },
      },
      { scope: ['keyword.operator'], settings: { foreground: '#c792ea' } },
      {
        scope: ['entity.name.function', 'support.function', 'meta.function-call'],
        settings: { foreground: '#82aaff', fontStyle: 'italic' },
      },
      { scope: ['entity.name.type', 'entity.name.class', 'support.class'], settings: { foreground: '#ffcb8b' } },
      { scope: ['entity.name.tag'], settings: { foreground: '#caece6' } },
      { scope: ['entity.other.attribute-name'], settings: { foreground: '#addb67', fontStyle: 'italic' } },
      { scope: ['variable.other.property', 'meta.object-literal.key'], settings: { foreground: '#7fdbca' } },
      { scope: ['variable', 'variable.other.readwrite'], settings: { foreground: '#d6deeb' } },
      { scope: ['punctuation'], settings: { foreground: '#d9f5dd' } },
      { scope: ['markup.heading'], settings: { foreground: '#82b1ff' } },
    ],
  },
  'Ayu Mirage': {
    type: 'dark',
    colors: {
      'editor.background': '#1f2430',
      'editor.foreground': '#cccac2',
      'editor.selectionBackground': '#409fff40',
      'editor.lineHighlightBackground': '#1a1f29',
      'editorCursor.foreground': '#ffcc66',
      'editorLineNumber.foreground': '#8a919966',
      'sideBar.background': '#1f2430',
      'titleBar.activeBackground': '#1f2430',
      'button.background': '#ffcc66',
      'button.foreground': '#805500',
      'panel.border': '#171b24',
      errorForeground: '#ff6666',
    },
    tokenColors: [
      { scope: 'comment', settings: { foreground: '#b8cfe680', fontStyle: 'italic' } },
      { scope: 'string', settings: { foreground: '#d5ff80' } },
      { scope: 'constant.numeric', settings: { foreground: '#dfbfff' } },
      { scope: 'keyword', settings: { foreground: '#ffad66' } },
      { scope: 'entity.name.function', settings: { foreground: '#ffd173' } },
      { scope: ['entity.name.type', 'entity.name.class'], settings: { foreground: '#73d0ff' } },
      { scope: 'entity.name.tag', settings: { foreground: '#5ccfe6' } },
      { scope: 'entity.other.attribute-name', settings: { foreground: '#ffd173' } },
      { scope: 'variable.other.property', settings: { foreground: '#f28779' } },
    ],
  },
  'Night Owl Light': {
    type: 'light',
    colors: {
      'editor.background': '#fbfbfb',
      'editor.foreground': '#403f53',
      'editor.selectionBackground': '#e0e0e0',
      'editor.lineHighlightBackground': '#f0f0f0',
      'editorLineNumber.foreground': '#90a7b2',
      'sideBar.background': '#f0f0f0',
      'button.background': '#2aa298',
      'button.foreground': '#f0f0f0',
    },
    tokenColors: [
      { scope: 'comment', settings: { foreground: '#989fb1', fontStyle: 'italic' } },
      { scope: 'string', settings: { foreground: '#c96765' } },
      { scope: 'keyword', settings: { foreground: '#994cc3' } },
      { scope: 'entity.name.function', settings: { foreground: '#4876d6' } },
      { scope: 'entity.name.type', settings: { foreground: '#111111' } },
    ],
  },
};

export function sampleImportedTheme(label: string, path: string): VsCodeTheme {
  const known = SAMPLE_THEME_COLORS[label] ?? SAMPLE_THEME_COLORS['Night Owl'];
  return {
    id: label
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, ''),
    name: label,
    type: known?.type ?? 'dark',
    colors: known?.colors ?? {},
    tokenColors: known?.tokenColors ?? [],
    source: path,
  };
}

/** Jules's own snippets, and the project's (`.vscode/halden.code-snippets`). */
export const SAMPLE_SNIPPETS: Snippet[] = [
  {
    name: 'React component',
    prefixes: ['rfc'],
    body: 'type ${TM_FILENAME_BASE}Props = { ${1:children}: ${2:React.ReactNode} };\n\nexport function $TM_FILENAME_BASE({ $1 }: ${TM_FILENAME_BASE}Props) {\n\treturn <div>$0</div>;\n}',
    description: 'A component named after its file',
    languages: ['typescriptreact'],
  },
  {
    name: 'Log to the console',
    prefixes: ['log', 'cl'],
    body: "console.log('$1', $1);$0",
    description: 'Log a value with its name',
    languages: ['javascript', 'typescript', 'javascriptreact', 'typescriptreact'],
  },
  {
    name: 'Halden money',
    prefixes: ['money'],
    body: 'formatMoney(${1:amount}, ${2|"EUR","USD","GBP"|})$0',
    description: 'An amount in a currency',
    languages: ['typescript', 'typescriptreact'],
  },
  {
    name: 'Region',
    prefixes: ['#region'],
    body: '$LINE_COMMENT #region ${1:name}\n$TM_SELECTED_TEXT$0\n$LINE_COMMENT #endregion',
    description: 'Fold a part of the file',
    languages: [],
  },
];

/** What importing from VS Code adds. */
export const SAMPLE_IMPORTED_SNIPPETS: Snippet[] = [
  {
    name: 'useState',
    prefixes: ['us'],
    body: 'const [${1:value}, set${1/(.*)/${1:/capitalize}/}] = useState(${2:null});$0',
    description: 'A state and its setter',
    languages: ['typescriptreact', 'javascriptreact'],
  },
  {
    name: 'Flex centre',
    prefixes: ['centre'],
    body: 'display: flex;\nalign-items: center;\njustify-content: center;$0',
    description: null,
    languages: ['css', 'scss'],
  },
];

export const SAMPLE_EDITOR_KEYBINDINGS: EditorKeybindings[] = [
  {
    app: 'code',
    name: 'VS Code',
    path: '/Users/jules/Library/Application Support/Code/User/keybindings.json',
    error: null,
    entries: [
      { key: 'cmd+shift+d', command: 'editor.action.copyLinesDownAction', when: 'editorTextFocus && !editorReadonly' },
      { key: 'cmd+e', command: 'workbench.action.quickOpen' },
      { key: 'cmd+p', command: '-workbench.action.quickOpen' },
      { key: 'ctrl+shift+t', command: 'workbench.action.terminal.toggleTerminal' },
      { key: 'cmd+shift+u', command: 'workbench.action.togglePanel' },
      { key: 'cmd+k cmd+c', command: 'editor.action.addCommentLine', when: 'editorTextFocus' },
      { key: 'cmd+r', command: 'testing.runAtCursor', when: 'editorTextFocus' },
      { key: 'cmd+shift+r', command: 'testing.reRunFailTests' },
      { key: 'alt+cmd+l', command: 'editor.action.formatDocument', when: 'editorHasDocumentFormattingProvider' },
      { key: 'cmd+g', command: 'gitlens.showQuickCommitFileDetails' },
      { key: 'ctrl+alt+r', command: 'workbench.action.terminal.sendSequence', args: { text: 'pnpm dev\n' } },
    ],
  },
  {
    app: 'cursor',
    name: 'Cursor',
    path: '/Users/jules/Library/Application Support/Cursor/User/keybindings.json',
    error: null,
    entries: [
      { key: 'cmd+k', command: 'aipopup.action.modal.generate', when: 'editorFocus && !composerBarIsVisible' },
      { key: 'cmd+i', command: 'composer.startComposerPrompt' },
    ],
  },
];
