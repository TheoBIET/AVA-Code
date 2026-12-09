import { openUrl } from '@tauri-apps/plugin-opener';
import { ChevronRight, Plug } from 'lucide-react';
import { useState } from 'react';

import { api, type Port, type Project } from '@/lib/api';
import { groupByProject } from '@/lib/folders';

import { useOverlay } from '../Overlay';
import { SkeletonList } from '../Skeleton';
import { PanelHeader, Segment, useInterval } from './Segment';

/** The TCP ports your processes listen on, by project; a click opens the port in the browser. */
export function PortsSegment({ projects }: { projects: Project[] }) {
  const [ports, setPorts] = useState<Port[] | null>(null);
  useInterval(() => void api.listeningPorts().then(setPorts, () => {}), 30_000);
  const yours = ports?.filter((p) => !p.external) ?? [];

  return (
    <Segment
      label="Ports"
      align="right"
      width={380}
      button={
        <>
          <Plug className="size-3.5" />
          {ports && <span className="tabular-nums">{yours.length}</span>}
        </>
      }
    >
      {() => <PortsPanel projects={projects} ports={ports} onUpdate={setPorts} />}
    </Segment>
  );
}

function PortsPanel({
  projects,
  ports: initial,
  onUpdate,
}: {
  projects: Project[];
  ports: Port[] | null;
  onUpdate: (p: Port[]) => void;
}) {
  const [ports, setPorts] = useState(initial);
  const [showExternal, setShowExternal] = useState(false);
  useInterval(
    () =>
      void api.listeningPorts().then(
        (p) => {
          setPorts(p);
          onUpdate(p);
        },
        () => {},
      ),
    5_000,
  );

  const yours = ports?.filter((p) => !p.external) ?? [];
  const external = ports?.filter((p) => p.external) ?? [];
  const groups = groupByProject(yours, (p) => p.folder, projects);

  return (
    <>
      <PanelHeader title="Ports">
        <span className="text-xs text-muted">
          {yours.length} yours · {external.length} other
        </span>
      </PanelHeader>
      <div className="overflow-y-auto pb-1">
        {ports === null && <SkeletonList dense rows={3} label="Looking for listening ports" />}
        {ports !== null && yours.length === 0 && (
          <p className="px-3 py-4 text-muted">Nothing you started is listening on a port.</p>
        )}
        {groups.map((group) => (
          <section key={group.label}>
            <h3 className="px-3 pt-2.5 pb-1 text-[11px] font-medium tracking-[0.04em] text-muted uppercase">
              {group.label}
            </h3>
            {group.items.map((port) => (
              <PortRow key={`${port.pid}-${port.port}`} port={port} />
            ))}
          </section>
        ))}
        {external.length > 0 && (
          <section className="mt-1 border-t border-border">
            <button
              type="button"
              aria-expanded={showExternal}
              onClick={() => setShowExternal((s) => !s)}
              className="flex w-full items-center gap-1.5 px-3 py-2 text-[11px] font-medium tracking-[0.04em] text-muted uppercase hover:text-foreground"
            >
              <ChevronRight className={`size-3 transition-transform ${showExternal ? 'rotate-90' : ''}`} />
              Other ports
              <span className="ml-auto tabular-nums">{external.length}</span>
            </button>
            {showExternal && external.map((port) => <PortRow key={`${port.pid}-${port.port}`} port={port} />)}
          </section>
        )}
      </div>
    </>
  );
}

function PortRow({ port }: { port: Port }) {
  const { openMenu } = useOverlay();
  const url = `http://localhost:${port.port}`;
  return (
    <button
      onContextMenu={(e) =>
        openMenu(e, [
          { label: 'Open in browser', hint: url, onSelect: () => void openUrl(url) },
          { label: 'Copy link', onSelect: () => void navigator.clipboard.writeText(url) },
          ...(port.cwd
            ? [{ label: 'Copy folder path', onSelect: () => void navigator.clipboard.writeText(port.cwd ?? '') }]
            : []),
          'separator',
          {
            label: 'Copy process ID',
            hint: String(port.pid),
            onSelect: () => void navigator.clipboard.writeText(String(port.pid)),
          },
        ])
      }
      type="button"
      title={`Open http://localhost:${port.port}${port.cwd ? `\n${port.cwd}` : ''}`}
      onClick={() => void openUrl(`http://localhost:${port.port}`)}
      className="grid w-full grid-cols-[56px_1fr_auto] items-baseline gap-2 px-3 py-1 text-left hover:bg-hover"
    >
      <span className="font-mono font-medium tabular-nums">{port.port}</span>
      <span className="truncate">{port.name}</span>
      <span className="truncate font-mono text-[11px] text-faint">{port.address}</span>
    </button>
  );
}
