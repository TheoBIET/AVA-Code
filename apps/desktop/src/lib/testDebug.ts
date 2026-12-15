import { type DebugAdapterId, type TestNode, type TestRunnerKind, api } from './api';
import { runCommand } from './commands';
import { startDebugging } from './debug';
import { editorPath } from './editorCommands';
import { notify } from './notify';
import { focusedEditor } from './symbols';
import { loadTests, runnerOf, targetOf, testAt } from './testing';

const ADAPTERS: Record<TestRunnerKind, DebugAdapterId> = {
  vitest: 'node',
  jest: 'node',
  pytest: 'python',
  cargo: 'lldb',
};

/** Debugs a test, a suite or a file's tests alone, from the gutter or the Testing view. */
export async function debugTest(projectId: string, node: TestNode): Promise<void> {
  const runner = runnerOf(projectId, node);
  if (!runner) return;
  try {
    const config = await api.testDebugConfig(projectId, runner.id, targetOf(runner, node));
    // Its variables and, when it is missing, the adapter to install are in the Run and Debug view.
    runCommand('showDebug');
    await startDebugging(
      projectId,
      {
        name: String(config.name),
        type: String(config.type),
        request: 'launch',
        adapter: ADAPTERS[runner.kind],
        source: 'generated',
        config,
      },
      null,
    );
  } catch (e) {
    notify.error('Couldn’t debug the test', e);
  }
}

/** ⌘; ⌘C: the test the cursor is in, in the focused editor. */
export async function debugTestAtCursor(projectId: string): Promise<void> {
  const view = focusedEditor();
  const path = view ? editorPath(view) : null;
  if (!view || !path) {
    notify.info('No file open', 'Open a test file in the editor first.');
    return;
  }
  await loadTests(projectId);
  const node = testAt(projectId, path, view.state.doc.lineAt(view.state.selection.main.head).number);
  if (node) await debugTest(projectId, node);
  else notify.info('No test here', 'Put the cursor in a test.');
}
