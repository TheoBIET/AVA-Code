import { openUrl } from '@tauri-apps/plugin-opener';
import { TaskItem, TaskList } from '@tiptap/extension-list';
import { TableKit } from '@tiptap/extension-table';
import { Placeholder } from '@tiptap/extensions';
import { Markdown } from '@tiptap/markdown';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import { type Editor, EditorContent, useEditor } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import { useEffect, useRef } from 'react';

import { modKey } from '@/lib/platform';
import { wikilinkAt } from '@/lib/vaultLinks';

type Props = {
  /** Markdown. */
  value: string;
  /**
   * Called with the new Markdown when the editor loses focus, if it changed. Resolving to false (the save was refused)
   * puts the value back.
   */
  onSave?: (markdown: string) => Promise<boolean> | void;
  /** Called with the Markdown as it is typed. */
  onChange?: (markdown: string) => void;
  /** ⌘↵. */
  onSubmit?: () => void;
  /** A chat's composer: Enter submits too, Shift+Enter makes a new line. */
  submitOnEnter?: boolean;
  label: string;
  placeholder?: string;
  /** Makes `[[wikilinks]]` clickable: called with the note they name. */
  onWikilink?: (target: string) => void;
  /** Shows the text without letting it change. */
  readOnly?: boolean;
  /** Whether a `[[wikilink]]` names a note that exists: the others are drawn dimmed. */
  wikilinkExists?: (target: string) => boolean;
  /** Sees a key before the editor does (a completion list open over it); true when it took the key. */
  onKeyDown?: (event: KeyboardEvent) => boolean;
  /** The text typed before the caret in its paragraph, and whether that paragraph is the first: for completions. */
  onCaret?: (before: string, first: boolean) => void;
  /** The editor, for a caller that inserts into it (a completion picked). */
  editorRef?: { current: Editor | null };
};

/**
 * Every multi-line text field: rich text typed with Markdown shortcuts (`# `, `- `, `[ ] `, `**`, `` ` ``), stored
 * as Markdown. ⌘-click opens a link in the browser.
 */
export function MarkdownEditor({
  value,
  onSave,
  onChange,
  onSubmit,
  submitOnEnter = false,
  label,
  placeholder = '',
  onWikilink,
  readOnly = false,
  wikilinkExists,
  onKeyDown,
  onCaret,
  editorRef,
}: Props) {
  // The editor is created once; its callbacks read the latest props through this ref.
  const latest = useRef({
    value,
    onSave,
    onChange,
    onSubmit,
    submitOnEnter,
    onWikilink,
    wikilinkExists,
    onKeyDown,
    onCaret,
  });
  useEffect(() => {
    latest.current = {
      value,
      onSave,
      onChange,
      onSubmit,
      submitOnEnter,
      onWikilink,
      wikilinkExists,
      onKeyDown,
      onCaret,
    };
  }, [value, onSave, onChange, onSubmit, submitOnEnter, onWikilink, wikilinkExists, onKeyDown, onCaret]);

  // What the editor makes of the value it was given, which is not always written the same way (list indents, escapes):
  // a field left as it was is not saved, so reading a note never rewrites it.
  const untouched = useRef<string | null>(null);

  const editor = useEditor({
    extensions: [
      StarterKit.configure({
        heading: { levels: [1, 2, 3] },
        link: { openOnClick: false, autolink: true },
      }),
      TaskList,
      TaskItem.configure({ nested: true }),
      // Without it the editor drops the tables of what it opens, and saves the text without them.
      TableKit,
      Placeholder.configure({ placeholder }),
      Markdown,
    ],
    content: value,
    contentType: 'markdown',
    editable: !readOnly,
    editorProps: {
      attributes: { class: 'markdown', 'aria-label': label, 'aria-multiline': 'true', role: 'textbox' },
      handleKeyDown: (_view, event) => {
        if (!event.isComposing && latest.current.onKeyDown?.(event)) return true;
        if (event.key !== 'Enter' || !latest.current.onSubmit || event.isComposing) return false;
        if (!event.metaKey && !(latest.current.submitOnEnter && !event.shiftKey)) return false;
        latest.current.onSubmit();
        return true;
      },
      decorations: (state) => {
        if (!latest.current.onWikilink) return null;
        const marks: Decoration[] = [];
        state.doc.descendants((node, pos) => {
          if (!node.isText || node.marks.some((m) => m.type.name === 'code')) return;
          const exists = latest.current.wikilinkExists;
          for (const m of (node.text ?? '').matchAll(/\[\[([^\]\n]+)\]\]/g)) {
            const target = (m[1] ?? '').split(/[|#]/)[0]?.trim() ?? '';
            const missing = exists !== undefined && !exists(target);
            marks.push(
              Decoration.inline(pos + m.index, pos + m.index + m[0].length, {
                class: missing ? 'wikilink wikilink-missing' : 'wikilink',
              }),
            );
          }
        });
        return DecorationSet.create(state.doc, marks);
      },
      handleDOMEvents: {
        // A [[wikilink]] opens its note on a click; read from the DOM as ProseMirror's own click hook skips decorations.
        click: (view, event) => {
          const open = latest.current.onWikilink;
          const target = event.target instanceof Element ? event.target.closest('.wikilink') : null;
          if (!open || !target) return false;
          const at = view.posAtCoords({ left: event.clientX, top: event.clientY });
          if (!at) return false;
          const $pos = view.state.doc.resolve(at.pos);
          const link = wikilinkAt($pos.parent.textContent, $pos.parentOffset);
          if (!link) return false;
          event.preventDefault();
          open(link.target);
          return true;
        },
      },
      handleClick: (_view, _pos, event) => {
        const link = event.target instanceof Element ? event.target.closest('a') : null;
        if (!link || !modKey(event)) return false;
        void openUrl(link.href);
        return true;
      },
    },
    onCreate: ({ editor: current }) => {
      untouched.current = stored(current);
    },
    onUpdate: ({ editor: current }) => latest.current.onChange?.(stored(current)),
    onTransaction: ({ editor: current }) => {
      const report = latest.current.onCaret;
      if (!report) return;
      const { $from } = current.state.selection;
      report($from.parent.textBetween(0, $from.parentOffset, undefined, '\ufffc'), $from.index(0) === 0);
    },
    onBlur: ({ editor: current }) => {
      const markdown = stored(current);
      if (markdown === latest.current.value.trim() || markdown === untouched.current) return;
      untouched.current = markdown;
      void Promise.resolve(latest.current.onSave?.(markdown)).then((saved) => {
        if (saved === false) {
          current.commands.setContent(latest.current.value, { contentType: 'markdown', emitUpdate: false });
          untouched.current = stored(current);
        }
      });
    },
  });

  useEffect(() => {
    if (editor.isEditable === readOnly) editor.setEditable(!readOnly, false);
  }, [editor, readOnly]);

  // A value set from outside (a message written by an agent, a field cleared): shown, unless it is what is typed.
  useEffect(() => {
    if (stored(editor) === value.trim()) return;
    editor.commands.setContent(value, { contentType: 'markdown', emitUpdate: false });
    untouched.current = stored(editor);
  }, [editor, value]);

  useEffect(() => {
    if (!editorRef) return;
    editorRef.current = editor;
    return () => {
      editorRef.current = null;
    };
  }, [editor, editorRef]);

  return <EditorContent editor={editor} />;
}

const stored = (editor: Editor) => withoutEmptyTasks(editor.getMarkdown()).trim();

/**
 * The editor's Markdown as it should be stored. An empty task item serialises as `- [ ]`, which reads back as a bullet
 * holding the text "[ ]": dropped. A `[[wikilink]]` is written with its brackets escaped, which Obsidian does not read
 * as a link: unescaped.
 */
function withoutEmptyTasks(markdown: string): string {
  return markdown
    .replace(/^[ \t]*[-*] \[[ xX]\][ \t]*$\n?/gm, '')
    .replace(/\\\[\\\[([^\n\]]*?)\\\]\\\]/g, (_all, inner: string) => `[[${inner.replace(/\\([_*])/g, '$1')}]]`);
}

/**
 * Markdown as plain text, for what is not read as Markdown (a commit message): the escapes and entities the editor
 * writes for literal characters (`snake\_case`, `&lt;`) taken out; lists and paragraphs stay as they read.
 */
export function plainText(markdown: string): string {
  return markdown
    .replace(/\\([\\`*_[\]~])/g, '$1')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}
