import { type LSPClient, LSPPlugin } from '@codemirror/lsp-client';

import { logFailure } from './api';
import { applyTextEdits, type FileOperation, operations, uriPath, type WorkspaceEdit } from './lspProtocol';

/**
 * Where edits go that no editor view holds: the editor's open buffers (a tab not on screen, unsaved changes kept),
 * else the backend, which writes the files (`lsp_apply_edit`). Set by the Code tab.
 */
export type EditTarget = {
  /** The text of an open buffer for the file, null when it is not open. */
  text: (path: string) => string | null;
  setText: (path: string, text: string) => void;
  /** Applies the steps to the files on disk. */
  apply: (operations: FileOperation[]) => Promise<void>;
};

let target: EditTarget | null = null;
export function setEditTarget(next: EditTarget | null) {
  target = next;
}

/**
 * Applies a server's edit: files in an editor change there (undoable, saved by the user), open buffers change in
 * memory, the rest on disk through the backend. False when something could not be applied.
 */
export async function applyWorkspaceEdit(client: LSPClient, edit: WorkspaceEdit): Promise<boolean> {
  const pending: FileOperation[] = [];
  const flush = async () => {
    if (pending.length === 0) return;
    if (!target) throw new Error('No editor to apply the edit');
    await target.apply(pending.splice(0));
  };
  try {
    for (const op of operations(edit)) {
      if (op.kind !== 'edit') {
        pending.push(op);
        continue;
      }
      const uri = `file://${op.path}`;
      const file = client.workspace.files.find((f) => uriPath(f.uri) === op.path) ?? client.workspace.getFile(uri);
      const view = file?.getView() ?? null;
      const plugin = view && LSPPlugin.get(view);
      if (view && plugin) {
        // The server's positions are in the text it last got; edits typed since move them along.
        const doc = plugin.syncedDoc;
        view.dispatch({
          changes: op.edits.map((e) => ({
            from: plugin.unsyncedChanges.mapPos(plugin.fromPosition(e.range.start, doc)),
            to: plugin.unsyncedChanges.mapPos(plugin.fromPosition(e.range.end, doc)),
            insert: e.newText,
          })),
          userEvent: 'input.lsp',
        });
        continue;
      }
      const open = target?.text(op.path) ?? null;
      if (open !== null && target) {
        await flush();
        target.setText(op.path, applyTextEdits(open, op.edits));
        continue;
      }
      pending.push(op);
    }
    await flush();
    return true;
  } catch (error) {
    logFailure('Couldn’t apply the language server’s edit')(error);
    return false;
  }
}
