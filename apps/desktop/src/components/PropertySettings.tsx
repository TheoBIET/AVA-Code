import { PlusIcon, TrashIcon, XIcon } from '@getnothing/icons';
import { type MouseEvent, useState } from 'react';

import { type Project, type Property, type PropertyOption, api } from '@/lib/api';
import { optimistic } from '@/lib/optimistic';
import { OPTION_COLOURS, optionColour, propertiesOf, propertyLabel, uniqueName } from '@/lib/properties';

import { useOverlay } from './Overlay';
import { PropertyTypeIcon } from './PropertyFields';
import { Card, Section } from './SettingsParts';
import { Button, IconButton, Input } from './ui';

/**
 * Saves the project's properties. The values of a property or an option that goes are dropped from its tasks and
 * services; the views follow through `project-changed`.
 */
function saveProperties(project: Pick<Project, 'id'>, properties: Property[]): Promise<boolean> {
  return optimistic({
    call: () => api.setProperties(project.id, properties),
    error: 'Couldn’t change the properties',
    id: `properties:${project.id}`,
  });
}

const TYPES: { id: Property['type']; label: string }[] = [
  { id: 'select', label: 'Single select' },
  { id: 'multiSelect', label: 'Multi-select' },
];

/**
 * The project's own properties of tasks and services, Notion-style: each a name, a type (single or multi-select) and
 * options with a colour. Tasks set theirs in their modal, services on the overview; a task shows its services' values
 * too, read-only. A shared board's go to the team.
 */
export function PropertySettings({ project }: { project: Project }) {
  const { openMenu, confirm } = useOverlay();
  const properties = propertiesOf(project);
  const save = (next: Property[]) => void saveProperties(project, next);
  const change = (id: string, patch: Partial<Property>) =>
    save(properties.map((p) => (p.id === id ? { ...p, ...patch } : p)));
  // How many tasks and services have a value of it, for the question before deleting.
  const uses = (id: string, option?: string) => {
    const has = (values: Record<string, string[]> | undefined) =>
      option ? Boolean(values?.[id]?.includes(option)) : Boolean(values?.[id]?.length);
    return (
      project.tasks.filter((t) => has(t.properties)).length + project.services.filter((s) => has(s.properties)).length
    );
  };

  function addMenu(event: MouseEvent) {
    openMenu(
      event,
      TYPES.map((t) => ({
        label: t.label,
        mark: <PropertyTypeIcon property={{ type: t.id }} className="size-4" />,
        onSelect: () =>
          save([
            ...properties,
            { id: '', name: uniqueName(t.id === 'select' ? 'Status' : 'Labels', properties), type: t.id, options: [] },
          ]),
      })),
    );
  }

  async function remove(property: Property) {
    const n = uses(property.id);
    const ok =
      n === 0 ||
      (await confirm({
        title: `Delete ${property.name}?`,
        body: `${n} of the project’s tasks and services ${n === 1 ? 'has' : 'have'} a value of it: they lose it.`,
        confirmLabel: 'Delete the property',
        danger: true,
      }));
    if (ok) save(properties.filter((p) => p.id !== property.id));
  }

  // A multi-select made single keeps each task's and service's first option only: asked first when that loses some.
  async function retype(property: Property, type: Property['type']) {
    if (type === property.type) return;
    const known = new Set(property.options.map((o) => o.id));
    const several = (values: Record<string, string[]> | undefined) =>
      (values?.[property.id] ?? []).filter((id) => known.has(id)).length > 1;
    const n =
      type === 'select'
        ? project.tasks.filter((t) => several(t.properties)).length +
          project.services.filter((s) => several(s.properties)).length
        : 0;
    const ok =
      n === 0 ||
      (await confirm({
        title: `Make ${property.name} a single select?`,
        body: `${n} of the project’s tasks and services ${n === 1 ? 'has' : 'have'} several options of it: they keep only the first.`,
        confirmLabel: 'Make it single',
        danger: true,
      }));
    if (ok) change(property.id, { type });
  }

  async function removeOption(property: Property, option: PropertyOption) {
    const n = uses(property.id, option.id);
    const ok =
      n === 0 ||
      (await confirm({
        title: `Delete ${option.name}?`,
        body: `${n} of the project’s tasks and services ${n === 1 ? 'has' : 'have'} it: they lose it.`,
        confirmLabel: 'Delete the option',
        danger: true,
      }));
    if (ok) change(property.id, { options: property.options.filter((o) => o.id !== option.id) });
  }

  return (
    <Section
      wide
      title="Properties"
      detail={
        <>
          Fields of your own on tasks and services, as in Notion: a single or a multi-select. A task shows its services’
          values too, read-only, as “Name (via services)”. Filter, group and save views by them on the board; agents
          read and set them.
          {project.shared ? ' The team’s boards change too.' : ''}
        </>
      }
      action={
        <Button variant="ghost" onClick={addMenu}>
          <PlusIcon /> Add a property
        </Button>
      }
    >
      {properties.length > 0 ? (
        <Card>
          {properties.map((property) => (
            <PropertyRow
              key={property.id}
              property={property}
              onType={(event) =>
                openMenu(
                  event,
                  TYPES.map((t) => ({
                    label: t.label,
                    checked: property.type === t.id,
                    onSelect: () => void retype(property, t.id),
                  })),
                )
              }
              onRename={(name) => change(property.id, { name })}
              onOptions={(options) => change(property.id, { options })}
              onRemoveOption={(option) => void removeOption(property, option)}
              onColour={(event, option) =>
                openMenu(event, [
                  {
                    label: 'Grey',
                    checked: !option.colour,
                    onSelect: () =>
                      change(property.id, {
                        options: property.options.map((o) => (o.id === option.id ? { ...o, colour: null } : o)),
                      }),
                  },
                  ...OPTION_COLOURS.filter((c) => c.id !== 'faint').map((c) => ({
                    label: c.label,
                    mark: <span aria-hidden className={`size-2.5 rounded-full bg-current ${c.className}`} />,
                    checked: option.colour === c.id,
                    onSelect: () =>
                      change(property.id, {
                        options: property.options.map((o) => (o.id === option.id ? { ...o, colour: c.id } : o)),
                      }),
                  })),
                ])
              }
              onRemove={() => void remove(property)}
            />
          ))}
        </Card>
      ) : (
        <p className="text-[13px] text-muted">
          None yet. A property such as “Client” (ODP, DAE…) or “Tier” (2, 3) groups and filters the board; set it on a
          service and its tasks show it as “{propertyLabel({ name: 'Client' }, true)}”.
        </p>
      )}
    </Section>
  );
}

function PropertyRow({
  property,
  onType,
  onRename,
  onOptions,
  onRemoveOption,
  onColour,
  onRemove,
}: {
  property: Property;
  onType: (event: MouseEvent) => void;
  onRename: (name: string) => void;
  onOptions: (options: PropertyOption[]) => void;
  onRemoveOption: (option: PropertyOption) => void;
  onColour: (event: MouseEvent, option: PropertyOption) => void;
  onRemove: () => void;
}) {
  const [name, setName] = useState(property.name);
  // A new name from elsewhere (a teammate) shows, unless one is being typed.
  const [seen, setSeen] = useState(property.name);
  if (seen !== property.name) {
    setSeen(property.name);
    setName(property.name);
  }
  const [adding, setAdding] = useState('');
  const commit = () => {
    const next = name.trim();
    if (next && next !== property.name) onRename(next);
    else setName(property.name);
  };
  const add = () => {
    const next = adding.trim();
    if (!next) return;
    if (!property.options.some((o) => o.name.toLowerCase() === next.toLowerCase()))
      onOptions([...property.options, { id: '', name: next, colour: null }]);
    setAdding('');
  };
  return (
    <div data-setting={property.name} className="flex flex-col gap-2 border-b border-border py-2.5 last:border-b-0">
      <div className="flex items-center gap-2">
        <IconButton label={`Type of ${property.name}`} size="sm" onClick={onType}>
          <PropertyTypeIcon property={property} className="size-4" />
        </IconButton>
        <Input
          aria-label={`Name of ${property.name}`}
          value={name}
          onChange={(e) => setName(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === 'Enter') e.currentTarget.blur();
            if (e.key === 'Escape') setName(property.name);
          }}
          className="h-7 w-56"
        />
        <span className="text-xs text-faint">
          {property.type === 'select' ? 'Single select' : 'Multi-select'} · {property.options.length} option
          {property.options.length === 1 ? '' : 's'}
        </span>
        <span className="flex-1" />
        <IconButton label={`Delete ${property.name}`} size="sm" onClick={onRemove}>
          <TrashIcon />
        </IconButton>
      </div>
      <div className="flex flex-wrap items-center gap-1.5 pl-9">
        {property.options.map((option) => (
          <span
            key={option.id}
            className="inline-flex h-6 items-center gap-1 rounded-full border border-border pr-0.5 pl-1 text-xs"
          >
            <button
              type="button"
              aria-label={`Colour of ${option.name}`}
              onClick={(e) => onColour(e, option)}
              className="grid size-4 place-items-center rounded-full hover:bg-hover"
            >
              <span aria-hidden className={`size-2 rounded-full bg-current ${optionColour(option)}`} />
            </button>
            <OptionName
              option={option}
              onRename={(next) =>
                onOptions(property.options.map((o) => (o.id === option.id ? { ...o, name: next } : o)))
              }
            />
            <button
              type="button"
              aria-label={`Delete ${option.name}`}
              onClick={() => onRemoveOption(option)}
              className="grid size-5 place-items-center rounded-full text-faint hover:bg-hover hover:text-foreground"
            >
              <XIcon className="size-3" />
            </button>
          </span>
        ))}
        <input
          aria-label={`New option of ${property.name}`}
          placeholder="Add an option…"
          value={adding}
          onChange={(e) => setAdding(e.target.value)}
          onBlur={add}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ',') {
              e.preventDefault();
              add();
            }
            if (e.key === 'Escape') setAdding('');
          }}
          className="h-6 w-36 rounded-full bg-transparent px-2 text-xs outline-none placeholder:text-faint hover:bg-hover focus:bg-hover"
        />
      </div>
    </div>
  );
}

/** An option's name, renamed in place. */
function OptionName({ option, onRename }: { option: PropertyOption; onRename: (name: string) => void }) {
  const [name, setName] = useState(option.name);
  const [seen, setSeen] = useState(option.name);
  if (seen !== option.name) {
    setSeen(option.name);
    setName(option.name);
  }
  return (
    <input
      aria-label={`Name of ${option.name}`}
      value={name}
      size={Math.max(2, name.length)}
      onChange={(e) => setName(e.target.value)}
      onBlur={() => {
        const next = name.trim();
        if (next && next !== option.name) onRename(next);
        else setName(option.name);
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter') e.currentTarget.blur();
        if (e.key === 'Escape') setName(option.name);
      }}
      className="min-w-0 bg-transparent text-foreground outline-none"
    />
  );
}
