import { CaretCircleDownIcon, ListChecksIcon, TreeStructureIcon } from '@getnothing/icons';
import type { MouseEvent, ReactNode } from 'react';

import type { Project, Property, PropertyOption, PropertyValues, Service, Task } from '@/lib/api';
import {
  optionColour,
  optionsOf,
  propertiesOf,
  propertyLabel,
  rollupOf,
  toggled,
  valuesOf,
  withValue,
} from '@/lib/properties';

import { type MenuItem, useOverlay } from './Overlay';

/** A row of the task's properties column, as `TaskModal`'s own: a label above its value. */
function PropertyRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-0.5 rounded-md px-2 py-1.5">
      <span className="text-xs text-faint">{label}</span>
      <div className="flex min-w-0 items-center gap-1.5">{children}</div>
    </div>
  );
}

/** An option as a small chip: its colour's dot and its name. */
export function OptionChip({ option }: { option: PropertyOption }) {
  return (
    <span className="inline-flex h-5 max-w-full items-center gap-1.5 rounded-full border border-border pr-2 pl-1.5 text-[11.5px] text-muted">
      <span aria-hidden className={`size-1.5 shrink-0 rounded-full bg-current ${optionColour(option)}`} />
      <span className="truncate text-foreground">{option.name}</span>
    </span>
  );
}

/** The options picked, as chips; `empty` when none. */
export function OptionChips({ options, empty }: { options: PropertyOption[]; empty: string }) {
  if (!options.length) return <span className="truncate text-[13px] text-muted">{empty}</span>;
  return (
    <span className="flex min-w-0 flex-wrap items-center gap-1">
      {options.map((o) => (
        <OptionChip key={o.id} option={o} />
      ))}
    </span>
  );
}

/** The menu of a property's options: each ticked when picked; a click picks (or lets go), Clear empties it. */
export function optionItems(property: Property, current: string[], onChange: (ids: string[]) => void): MenuItem[] {
  return [
    ...property.options.map((o) => ({
      label: o.name,
      mark: <span aria-hidden className={`size-2.5 rounded-full bg-current ${optionColour(o)}`} />,
      checked: current.includes(o.id),
      onSelect: () => onChange(toggled(property, current, o.id)),
    })),
    ...(property.options.length === 0 ? [{ label: 'No options yet: add them in Settings', disabled: true }] : []),
    ...(current.length ? ['separator' as const, { label: 'Clear', onSelect: () => onChange([]) }] : []),
  ];
}

/** A property's kind as an icon: one option, or a list of them. */
export function PropertyTypeIcon({
  property,
  className = 'size-3.5 shrink-0 text-muted',
}: {
  property: Pick<Property, 'type'>;
  className?: string;
}) {
  return property.type === 'select' ? (
    <CaretCircleDownIcon className={className} />
  ) : (
    <ListChecksIcon className={className} />
  );
}

/** A property's value as a button that opens its options. */
function ValueButton({
  property,
  current,
  readOnly,
  onChange,
}: {
  property: Property;
  current: string[];
  readOnly: boolean;
  onChange: (ids: string[]) => void;
}) {
  const { openMenu } = useOverlay();
  return (
    <button
      type="button"
      aria-label={property.name}
      disabled={readOnly}
      onClick={(e: MouseEvent) => openMenu(e, optionItems(property, current, onChange))}
      className="flex min-h-7 min-w-0 flex-1 items-center rounded px-1.5 py-1 text-left outline-none hover:bg-hover focus-visible:bg-hover disabled:hover:bg-transparent"
    >
      <OptionChips options={optionsOf(property, current)} empty="Empty" />
    </button>
  );
}

/**
 * The task's own properties, each editable, then what its services have, read-only: "Project (via services)". Nothing
 * when the project has no properties.
 */
export function TaskPropertyRows({
  project,
  task,
  readOnly,
  onSave,
}: {
  project: Project;
  task: Task;
  readOnly: boolean;
  onSave: (values: PropertyValues) => void;
}) {
  const properties = propertiesOf(project);
  if (!properties.length) return null;
  const own = valuesOf(project, task);
  const via = rollupOf(project, task);
  return (
    <>
      {properties.map((property) => (
        <PropertyRow key={property.id} label={property.name}>
          <PropertyTypeIcon property={property} />
          <ValueButton
            property={property}
            current={own[property.id] ?? []}
            readOnly={readOnly}
            onChange={(ids) => onSave(withValue(own, property.id, ids))}
          />
        </PropertyRow>
      ))}
      {properties
        .filter((property) => via[property.id]?.length)
        .map((property) => (
          <PropertyRow key={`via:${property.id}`} label={propertyLabel(property, true)}>
            <TreeStructureIcon className="size-3.5 shrink-0 text-faint" />
            <span
              className="flex min-h-7 min-w-0 flex-1 items-center px-1.5 py-1"
              title="What the task’s services have: set it on each service, in the overview"
            >
              <OptionChips options={optionsOf({ ...property, type: 'multiSelect' }, via[property.id])} empty="" />
            </span>
          </PropertyRow>
        ))}
    </>
  );
}

/** A service's values of the project's properties, as chips; each opens its options. Nothing without properties. */
export function ServicePropertyChips({
  project,
  service,
  onChange,
}: {
  project: Pick<Project, 'properties'>;
  service: Service;
  onChange: (values: PropertyValues) => void;
}) {
  const { openMenu } = useOverlay();
  const properties = propertiesOf(project);
  if (!properties.length) return null;
  const values = service.properties ?? {};
  return (
    <span className="flex min-w-0 flex-wrap items-center gap-1">
      {properties.map((property) => {
        const current = optionsOf(property, values[property.id]).map((o) => o.id);
        const picked = optionsOf(property, current);
        return (
          <button
            key={property.id}
            type="button"
            title={`${property.name} of ${service.name}: its tasks show it as “${propertyLabel(property, true)}”`}
            onClick={(e) =>
              openMenu(
                e,
                optionItems(property, current, (ids) => onChange(withValue(values, property.id, ids))),
              )
            }
            className="inline-flex h-5 max-w-full items-center gap-1 rounded-full border border-border pr-2 pl-1.5 text-[11.5px] text-muted hover:bg-hover"
          >
            <span className="text-faint">{property.name}</span>
            {picked.length ? (
              picked.map((o) => (
                <span key={o.id} className="inline-flex min-w-0 items-center gap-1">
                  <span aria-hidden className={`size-1.5 shrink-0 rounded-full bg-current ${optionColour(o)}`} />
                  <span className="truncate text-foreground">{o.name}</span>
                </span>
              ))
            ) : (
              <span>Empty</span>
            )}
          </button>
        );
      })}
    </span>
  );
}
