import type { ElementFacts as Facts } from '@/lib/design/protocol';

const px = (n: number) => Math.round(n);

/** The computed layout worth reading for the element: flex and grid details only when it is one. */
function layoutRows(facts: Facts): [string, string][] {
  const l = facts.layout;
  const flex = l.display.includes('flex');
  const grid = l.display.includes('grid');
  const rows: [string, string][] = [
    ['Display', l.display],
    ['Position', l.position],
  ];
  if (flex) rows.push(['Direction', l.flexDirection]);
  if (grid) rows.push(['Columns', l.gridTemplateColumns]);
  if (flex || grid) {
    rows.push(['Gap', l.gap], ['Justify', l.justifyContent], ['Align', l.alignItems]);
  }
  rows.push(['Padding', l.padding], ['Margin', l.margin]);
  return rows;
}

/** A label and its value on one line, the value in mono when it is code. */
function Row({ label, value, mono = false }: { label: string; value: string; mono?: boolean }) {
  return (
    <div className="flex min-h-6 items-baseline gap-2">
      <dt className="w-[72px] shrink-0 text-[12px] text-faint">{label}</dt>
      <dd className={`min-w-0 flex-1 truncate ${mono ? 'font-mono text-[11.5px]' : ''}`} title={value}>
        {value}
      </dd>
    </div>
  );
}

/**
 * What the frame agent says of the selected element, read only (phase 3 makes the layout editable): its component and
 * the ones it sits in, its source when the page says, its selector, size, text, classes and computed layout. A page
 * that names no component (not React, or a plain element) shows its tag instead.
 */
export function ElementFacts({ facts }: { facts: Facts }) {
  const rows = layoutRows(facts);
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-col gap-0.5">
        <p className="truncate text-[14px] font-semibold" title={facts.component ?? facts.tag}>
          {facts.component ?? <span className="font-mono text-[13px]">&lt;{facts.tag}&gt;</span>}
        </p>
        {facts.owners.length > 0 && (
          <p className="truncate text-[12px] text-muted" title={facts.owners.join(' › ')}>
            in {facts.owners.join(' › ')}
          </p>
        )}
        {!facts.component && <p className="text-[12px] text-faint">The page doesn’t name a component here.</p>}
      </div>
      <dl className="flex flex-col">
        {facts.source && <Row label="Source" value={facts.source} mono />}
        <Row label="Selector" value={facts.path} mono />
        <Row label="Size" value={`${px(facts.rect.width)} × ${px(facts.rect.height)}`} />
        {facts.text && <Row label="Text" value={facts.text} />}
      </dl>
      {facts.classes.length > 0 && (
        <div className="flex flex-col gap-1.5">
          <h3 className="text-[11px] font-medium text-faint">Classes</h3>
          <ul className="flex flex-wrap gap-1">
            {facts.classes.slice(0, 40).map((c) => (
              <li key={c} className="max-w-full truncate rounded-chip bg-hover px-1.5 font-mono text-[11px] leading-5">
                {c}
              </li>
            ))}
          </ul>
        </div>
      )}
      <div className="flex flex-col gap-1">
        <h3 className="text-[11px] font-medium text-faint">Layout</h3>
        <dl className="flex flex-col">
          {rows.map(([label, value]) => (
            <Row key={label} label={label} value={value} mono />
          ))}
        </dl>
      </div>
    </div>
  );
}
