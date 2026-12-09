import { Check, Plus } from 'lucide-react';
import { useState } from 'react';

import type { ProfileBlock, ProfileBlockKind } from '@/lib/api';
import { BLOCKS, BLOCK_KINDS, GROUPS, newBlock, sizesOf } from '@/lib/profile';

import { type TabOption, Tabs } from '../Tabs';
import { Button } from '../ui';
import { type BlockProps, BlockBody } from './ProfileBlocks';
import { SizeGlyph } from './ProfileKit';
import { Sheet } from './Sheet';

const COL = 172;
const GAP = 12;

type Props = {
  columns: number;
  blocks: ProfileBlock[];
  cards: string;
  /** What the previews are drawn with: the page's own data, so they look like what will be added. */
  preview: Omit<BlockProps, 'block' | 'editing' | 'selected' | 'onUpdate'>;
  onAdd: (kind: ProfileBlockKind, w: number, h: number) => void;
  onShow: (id: string) => void;
  onClose: () => void;
};

/** The widget gallery, as iOS's: every widget drawn live, at the sizes it comes in. */
export function WidgetGallery({ columns, blocks, cards, preview, onAdd, onShow, onClose }: Props) {
  const [group, setGroup] = useState<'all' | (typeof GROUPS)[number]>('all');
  const tabs: TabOption<'all' | (typeof GROUPS)[number]>[] = [
    { id: 'all', label: 'All' },
    ...GROUPS.map((g) => ({ id: g, label: g })),
  ];
  const kinds = BLOCK_KINDS.filter((k) => group === 'all' || BLOCKS[k].group === group);
  return (
    <Sheet title="Add a widget" subtitle="Pick a size, then add it to the page." wide onClose={onClose}>
      <div className="sticky top-0 z-10 border-b border-border bg-panel px-4 py-2.5">
        <Tabs label="Kind of widget" value={group} options={tabs} onChange={setGroup} />
      </div>
      <ul className="grid grid-cols-1 gap-4 p-4 sm:grid-cols-2 lg:grid-cols-3">
        {kinds.map((kind) => (
          <GalleryCard
            key={kind}
            kind={kind}
            columns={columns}
            cards={cards}
            there={BLOCKS[kind].single ? blocks.find((b) => b.kind === kind) : undefined}
            preview={preview}
            onAdd={onAdd}
            onShow={onShow}
          />
        ))}
      </ul>
    </Sheet>
  );
}

function GalleryCard({
  kind,
  columns,
  cards,
  there,
  preview,
  onAdd,
  onShow,
}: {
  kind: ProfileBlockKind;
  columns: number;
  cards: string;
  there: ProfileBlock | undefined;
  preview: Props['preview'];
  onAdd: Props['onAdd'];
  onShow: Props['onShow'];
}) {
  const spec = BLOCKS[kind];
  const sizes = sizesOf(kind, columns);
  const first = sizes.find((s) => s.w === Math.min(spec.w, columns) && s.h === spec.h) ?? sizes[0];
  const [size, setSize] = useState(first ?? { w: 1, h: 1 });
  const block = newBlock(kind, { w: size.w, h: size.h });
  const Icon = spec.icon;
  const bare = kind === 'heading' || kind === 'image';
  const realW = size.w * COL + (size.w - 1) * GAP;
  const realH = kind === 'heading' ? 68 : size.h * 148 + (size.h - 1) * GAP;
  const scale = Math.min(1, 272 / realW, 188 / realH);
  const present = there !== undefined && !there.hidden;
  return (
    <li className="flex min-w-0 flex-col gap-3 rounded-xl border border-border p-3">
      <div className="grid h-[212px] place-items-center overflow-hidden rounded-lg bg-hover/50">
        <div style={{ width: realW * scale, height: realH * scale }}>
          <div
            aria-hidden="true"
            className={`pointer-events-none origin-top-left select-none ${
              cards === 'filled' ? 'bg-hover/70' : 'border border-border bg-panel'
            } ${kind === 'heading' ? '' : 'rounded-xl'}`}
            style={{ width: realW, height: realH, transform: `scale(${scale})` }}
          >
            <div
              className={`h-full overflow-hidden rounded-xl ${bare ? '' : 'p-4'} ${kind === 'heading' ? 'px-1' : ''}`}
            >
              <BlockBody {...preview} block={block} editing selected={false} onUpdate={() => {}} />
            </div>
          </div>
        </div>
      </div>
      <div className="flex items-start gap-2.5">
        <span className="grid size-7 shrink-0 place-items-center rounded-md border border-border text-muted">
          <Icon className="size-3.5" />
        </span>
        <div className="flex min-w-0 flex-col">
          <span className="font-medium">{spec.label}</span>
          <span className="line-clamp-2 text-xs text-muted">{spec.description}</span>
        </div>
      </div>
      <div className="mt-auto flex items-center gap-1.5">
        {kind !== 'heading' &&
          sizes.map((s) => {
            const active = s.w === size.w && s.h === size.h;
            return (
              <button
                key={`${s.w}x${s.h}`}
                type="button"
                title={`${s.w} × ${s.h}`}
                aria-label={`${s.w} by ${s.h}`}
                aria-pressed={active}
                onClick={() => setSize(s)}
                className={`grid size-7 place-items-center rounded-md border transition-colors duration-100 ${
                  active
                    ? 'border-border-strong bg-active text-foreground'
                    : 'border-transparent text-muted hover:bg-hover hover:text-foreground'
                }`}
              >
                <SizeGlyph w={s.w} h={s.h} />
              </button>
            );
          })}
        <Button
          variant="secondary"
          className="ml-auto"
          disabled={present}
          onClick={() => (there ? onShow(there.id) : onAdd(kind, size.w, size.h))}
        >
          {present ? (
            <>
              <Check /> On the page
            </>
          ) : (
            <>
              <Plus /> {there ? 'Show' : 'Add'}
            </>
          )}
        </Button>
      </div>
    </li>
  );
}
