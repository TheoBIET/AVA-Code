import {
  autocompletion,
  type Completion,
  type CompletionSource,
  insertCompletionText,
  pickedCompletion,
} from '@codemirror/autocomplete';
import { type LSPClient, LSPPlugin, serverCompletionSource } from '@codemirror/lsp-client';
import { EditorState, type Extension } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';

import type { TextEdit } from './lspProtocol';

/** A completion item as the server sends it, the fields used here. */
type ServerItem = {
  label: string;
  insertTextFormat?: number;
  additionalTextEdits?: TextEdit[];
  data?: unknown;
};

/** The items of a completion answer: a list, or a list object. */
function itemsOf(result: unknown): ServerItem[] {
  let list: unknown = result;
  if (!Array.isArray(result) && typeof result === 'object' && result !== null && 'items' in result) list = result.items;
  if (!Array.isArray(list)) return [];
  return list.filter((i): i is ServerItem => typeof i === 'object' && i !== null && 'label' in i);
}

/** The last completion list each client got, as the server sent it: CodeMirror's source keeps only what it shows. */
const lastLists = new WeakMap<LSPClient, ServerItem[]>();

/** Keeps each completion list the client receives (once per client). */
export function rememberCompletions(client: LSPClient) {
  const request = client.request.bind(client) as (method: string, params: unknown) => Promise<unknown>;
  const remembering = (method: string, params: unknown): Promise<unknown> => {
    const answer = request(method, params);
    if (method !== 'textDocument/completion') return answer;
    return answer.then((result) => {
      lastLists.set(client, itemsOf(result));
      return result;
    });
  };
  Object.assign(client, { request: remembering });
}

/** The server's extra edits (an import at the top) placed in the editor's current text. */
function applyExtraEdits(view: EditorView, edits: TextEdit[]) {
  const plugin = LSPPlugin.get(view);
  if (!plugin || edits.length === 0) return;
  const doc = plugin.syncedDoc;
  const changes = edits.map((e) => ({
    from: plugin.unsyncedChanges.mapPos(plugin.fromPosition(e.range.start, doc)),
    to: plugin.unsyncedChanges.mapPos(plugin.fromPosition(e.range.end, doc)),
    insert: e.newText,
  }));
  view.dispatch({ changes, userEvent: 'input.complete' });
}

/**
 * Accepting a completion also makes the server's `additionalTextEdits`, asked with `completionItem/resolve` when the
 * list left them out (TypeScript's auto-imports, Pyright's), or dropped by CodeMirror for snippets.
 */
export function withExtraEdits(option: Completion, item: ServerItem, plugin: LSPPlugin): Completion {
  const snippet = item.insertTextFormat === 2;
  // CodeMirror already makes a plain item's edits.
  if (item.additionalTextEdits?.length && !snippet) return option;
  const canResolve = Boolean(plugin.client.serverCapabilities?.completionProvider?.resolveProvider);
  if (!item.additionalTextEdits?.length && !canResolve) return option;
  const original = option.apply;
  return {
    ...option,
    apply: (view, completion, from, to) => {
      if (typeof original === 'function') original(view, completion, from, to);
      else {
        view.dispatch({
          ...insertCompletionText(view.state, original ?? completion.label, from, to),
          annotations: pickedCompletion.of(completion),
        });
      }
      if (item.additionalTextEdits?.length) {
        applyExtraEdits(view, item.additionalTextEdits);
        return;
      }
      void plugin.client
        .request<ServerItem, ServerItem>('completionItem/resolve', item)
        .then((resolved) => applyExtraEdits(view, resolved.additionalTextEdits ?? []))
        .catch(() => {});
    },
  };
}

const resolvingSource: CompletionSource = async (context) => {
  const result = await serverCompletionSource(context);
  const plugin = context.view && LSPPlugin.get(context.view);
  if (!result || !plugin) return result;
  // Read right after the answer CodeMirror's source turned into this list: its items line up with the options.
  const items = lastLists.get(plugin.client);
  if (!items || items.length !== result.options.length) return result;
  return {
    ...result,
    options: result.options.map((option, i) => {
      const item = items[i];
      return item ? withExtraEdits(option, item, plugin) : option;
    }),
  };
};

/** The language server's completions, with auto-imports: `serverCompletion()` with extra edits on accept. */
export function serverCompletionWithImports(): Extension {
  const data = [{ autocomplete: resolvingSource }];
  return [autocompletion(), EditorState.languageData.of(() => data)];
}
