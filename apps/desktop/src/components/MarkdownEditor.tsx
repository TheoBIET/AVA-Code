import { openUrl } from '@tauri-apps/plugin-opener';
import { TaskItem, TaskList } from '@tiptap/extension-list';
import { Placeholder } from '@tiptap/extensions';
import { Markdown } from '@tiptap/markdown';
import { EditorContent, useEditor } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import { useEffect, useRef } from 'react';

type Props = {
  /** Markdown. */
  value: string;
  /** Called with the new Markdown when the editor loses focus, if it changed. */
  onSave?: (markdown: string) => void;
  /** Called with the Markdown as it is typed. */
  onChange?: (markdown: string) => void;
  /** ⌘↵. */
  onSubmit?: () => void;
  label: string;
  placeholder?: string;
};

/**
 * Every multi-line text field: rich text typed with Markdown shortcuts (`# `, `- `, `[ ] `, `**`, `` ` ``), stored
 * as Markdown. ⌘-click opens a link in the browser.
 */
export function MarkdownEditor({ value, onSave, onChange, onSubmit, label, placeholder = '' }: Props) {
  // The editor is created once; its callbacks read the latest props through this ref.
  const latest = useRef({ value, onSave, onChange, onSubmit });
  useEffect(() => {
    latest.current = { value, onSave, onChange, onSubmit };
  }, [value, onSave, onChange, onSubmit]);

  const editor = useEditor({
    extensions: [
      StarterKit.configure({
        heading: { levels: [1, 2, 3] },
        link: { openOnClick: false, autolink: true },
      }),
      TaskList,
      TaskItem.configure({ nested: true }),
      Placeholder.configure({ placeholder }),
      Markdown,
    ],
    content: value,
    contentType: 'markdown',
    editorProps: {
      attributes: { class: 'markdown', 'aria-label': label, 'aria-multiline': 'true', role: 'textbox' },
      handleKeyDown: (_view, event) => {
        if (event.key !== 'Enter' || !event.metaKey || !latest.current.onSubmit) return false;
        latest.current.onSubmit();
        return true;
      },
      handleClick: (_view, _pos, event) => {
        const link = event.target instanceof Element ? event.target.closest('a') : null;
        if (!link || !event.metaKey) return false;
        void openUrl(link.href);
        return true;
      },
    },
    onUpdate: ({ editor: current }) => latest.current.onChange?.(withoutEmptyTasks(current.getMarkdown()).trim()),
    onBlur: ({ editor: current }) => {
      const markdown = withoutEmptyTasks(current.getMarkdown()).trim();
      if (markdown !== latest.current.value.trim()) latest.current.onSave?.(markdown);
    },
  });

  // A value set from outside (a message written by an agent, a field cleared): shown, unless it is what is typed.
  useEffect(() => {
    if (withoutEmptyTasks(editor.getMarkdown()).trim() === value.trim()) return;
    editor.commands.setContent(value, { contentType: 'markdown', emitUpdate: false });
  }, [editor, value]);

  return <EditorContent editor={editor} />;
}

/** An empty task item serialises as `- [ ]`, which reads back as a bullet holding the text "[ ]": drop it. */
function withoutEmptyTasks(markdown: string): string {
  return markdown.replace(/^[ \t]*[-*] \[[ xX]\][ \t]*$\n?/gm, '');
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
