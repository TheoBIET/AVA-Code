import type { TokenSet } from '@/lib/design/tokens';
import type { Change, Doc, Mode, Node } from '@/lib/design/types';

/** What every section of the properties panel gets. `commit` applies one batch (one history entry, `label`). */
export type SectionProps = {
  doc: Doc;
  /** The selected nodes, all of them existing. */
  nodes: Node[];
  ids: string[];
  tokens: TokenSet;
  mode: Mode;
  disabled: boolean;
  commit: (label: string, changes: Change[]) => void;
};
