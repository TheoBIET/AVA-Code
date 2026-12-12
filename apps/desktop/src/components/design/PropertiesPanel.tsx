import { useEffect, useState } from 'react';

import { api } from '@/lib/api';
import { isLocked } from '@/lib/design/edits';
import type { TokenSet } from '@/lib/design/tokens';
import type { Change, Doc, Mode } from '@/lib/design/types';

import { AppearanceSection } from './props/AppearanceSection';
import { LayoutSection, PositionSection } from './props/LayoutSection';
import { IconSection, ImageSection, TextSection } from './props/TextSection';
import type { SectionProps } from './props/types';

/** The Mac's font families, read once for the session. */
let fontsRead: Promise<string[]> | null = null;
function useFamilies(): string[] {
  const [families, setFamilies] = useState<string[]>([]);
  useEffect(() => {
    let live = true;
    fontsRead ??= api.listFonts().then(
      (list) => list.map((f) => f.name),
      () => [],
    );
    void fontsRead.then((list) => live && setFamilies(list));
    return () => {
      live = false;
    };
  }, []);
  return families;
}

/**
 * The Design tab of the right panel: the selected layers' position, layout, look and type. With several selected it
 * shows what they all have, "Mixed" where they differ, and an edit sets every one in a single batch.
 */
export function PropertiesPanel({
  doc,
  ids,
  tokens,
  mode,
  readOnly,
  apply,
}: {
  doc: Doc;
  ids: string[];
  tokens: TokenSet;
  mode: Mode;
  readOnly: boolean;
  apply: (label: string, changes: Change[]) => Promise<boolean>;
}) {
  const families = useFamilies();
  const nodes = ids.flatMap((id) => doc.nodes[id] ?? []);
  if (nodes.length === 0) return <p className="p-3 text-[13px] text-muted">Select a layer to edit it.</p>;
  const props: SectionProps = {
    doc,
    nodes,
    ids: nodes.map((n) => n.id),
    tokens,
    mode,
    // A locked layer, or one inside a locked frame, can be selected but not changed.
    disabled: readOnly || ids.some((id) => isLocked(doc, id)),
    commit: (label, changes) => void apply(label, changes),
  };
  const all = (type: string) => nodes.every((n) => n.type === type);
  return (
    <div className="flex flex-col">
      <PositionSection {...props} />
      {all('frame') && <LayoutSection {...props} />}
      {all('text') && <TextSection {...props} families={families} />}
      {all('image') && <ImageSection {...props} />}
      {all('icon') && <IconSection {...props} />}
      <AppearanceSection {...props} />
    </div>
  );
}
