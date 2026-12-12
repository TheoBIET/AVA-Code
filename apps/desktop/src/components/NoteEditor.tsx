import { MarkdownEditor } from '@/components/MarkdownEditor';
import { joinNote, splitNote } from '@/lib/vaultLinks';

type Props = {
  path: string;
  /** The whole file, its YAML properties included. */
  text: string;
  onSave: (text: string) => void;
  onWikilink: (target: string) => void;
  wikilinkExists: (target: string) => boolean;
};

/** A note of the vault: its text in the Markdown editor, which would break the YAML properties above it. */
export function NoteEditor({ path, text, onSave, onWikilink, wikilinkExists }: Props) {
  return (
    <MarkdownEditor
      label={path}
      value={splitNote(text).body}
      onWikilink={onWikilink}
      wikilinkExists={wikilinkExists}
      onSave={(body) => onSave(joinNote(text, body))}
    />
  );
}
