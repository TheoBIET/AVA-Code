import { useCallback, useEffect, useState } from 'react';

import { api, errorMessage } from '@/lib/api';
import { notify } from '@/lib/notify';
import { reloadSnippets } from '@/lib/snippets';

import { Card, Row, Section } from './SettingsParts';
import { Button } from './ui';

const counted = (n: number, what: string) => `${n} ${what}${n === 1 ? '' : 's'}`;

function ownDetail(state: { count: number } | null): string {
  if (!state) return 'Reading…';
  return state.count === 0 ? 'None yet: the file starts with an example.' : counted(state.count, 'snippet');
}

function importDetail(imported: number | null): string {
  if (imported === null) return 'Copies their snippet files; those AVA already has stay as they are.';
  return imported === 0 ? 'Nothing new to import.' : `${counted(imported, 'file')} came in.`;
}

/** Settings › Editor › Snippets: the user's own, the files that could not be read, and those of other editors. */
export function SnippetSettings() {
  const [state, setState] = useState<{ count: number; errors: string[] } | null>(null);
  const [importing, setImporting] = useState(false);
  const [imported, setImported] = useState<number | null>(null);

  const read = useCallback(() => {
    void api.snippets(null).then(
      ({ snippets, errors }) => setState({ count: snippets.length, errors }),
      (e: unknown) => setState({ count: 0, errors: [errorMessage(e)] }),
    );
  }, []);
  // Back from the editor the file was opened in.
  useEffect(() => {
    read();
    window.addEventListener('focus', read);
    return () => window.removeEventListener('focus', read);
  }, [read]);

  async function importAll() {
    setImporting(true);
    try {
      setImported(await api.importSnippets());
      read();
      reloadSnippets();
    } catch (e) {
      notify.error('Couldn’t import the snippets', e);
    } finally {
      setImporting(false);
    }
  }

  const open = () => void api.openSnippets().catch((e: unknown) => notify.error('Couldn’t open your snippets', e));

  return (
    <Section
      title="Snippets"
      detail="In VS Code's format. A project's own, in .vscode/*.code-snippets, are offered in its files too."
    >
      <Card>
        <Row label="Your snippets" detail={ownDetail(state)}>
          <Button onClick={open}>Open snippets file</Button>
        </Row>
        {state?.errors.map((error) => (
          <p key={error} role="alert" className="border-b border-border py-2 text-xs text-danger last:border-b-0">
            Not read: {error}
          </p>
        ))}
        <Row label="Import from VS Code, Cursor and Windsurf" detail={importDetail(imported)}>
          <Button disabled={importing} onClick={() => void importAll()}>
            Import
          </Button>
        </Row>
      </Card>
    </Section>
  );
}
