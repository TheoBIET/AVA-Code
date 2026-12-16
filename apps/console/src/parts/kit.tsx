import { inkFor, PLATE, Skeleton, type TaskStatus } from '@ava/ui';
import type { LucideIcon } from 'lucide-react';
import {
  type ReactNode,
  type SelectHTMLAttributes,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';

import type { ByStatus } from '../api';
import { formatAgo, formatDateTime, STATUS_FILL, STATUSES } from '../format';

/** A selected row or segment: a lifted chip (DESIGN.md › Components). */
export const SELECTED =
  'bg-selected text-foreground shadow-[0_1px_2px_var(--ava-sel-drop),inset_0_0.5px_0_var(--ava-sel-rim)]';

/** A person, by their GitHub avatar, on a squircle; their initial when GitHub has no picture. */
export function Avatar({ login, size = 24, className = '' }: { login: string; size?: number; className?: string }) {
  const [failed, setFailed] = useState(false);
  const style = { width: size, height: size };
  // A GitLab account (`dana@gitlab.com`) has no GitHub avatar: its initial.
  if (failed || login === '' || login === '-' || login === 'dev' || login.includes('@')) {
    const ink = inkFor('auto', login);
    return (
      <span
        aria-hidden="true"
        style={{ ...style, background: ink(30), fontSize: Math.round(size * 0.42) }}
        className={`inline-grid shrink-0 place-items-center squircle font-semibold text-foreground/80 uppercase ${className}`}
      >
        {login === '-' ? '?' : login.slice(0, 1)}
      </span>
    );
  }
  return (
    <img
      src={`https://avatars.githubusercontent.com/${encodeURIComponent(login)}?size=64`}
      alt=""
      aria-hidden="true"
      width={size}
      height={size}
      loading="lazy"
      draggable={false}
      onError={() => setFailed(true)}
      style={style}
      className={`shrink-0 bg-hover squircle object-cover ${className}`}
    />
  );
}

/** A few people, overlapping, then "+3". */
export function AvatarStack({ logins, max = 4, size = 22 }: { logins: string[]; max?: number; size?: number }) {
  const shown = logins.slice(0, max);
  const rest = logins.length - shown.length;
  return (
    <span className="flex items-center" title={logins.join(', ')}>
      {shown.map((login, i) => (
        <span
          key={login}
          className="grid place-items-center bg-panel squircle p-[2px]"
          style={{ marginLeft: i === 0 ? 0 : -7, zIndex: shown.length - i }}
        >
          <Avatar login={login} size={size} />
        </span>
      ))}
      {rest > 0 && <span className="num ml-1.5 text-xs text-faint">+{rest}</span>}
    </span>
  );
}

/** A shared project's mark: its initial on a squircle in a colour drawn from its id, as AVA's covers. */
export function ProjectMark({ id, name, size = 28 }: { id: string; name: string; size?: number }) {
  const ink = inkFor('auto', id);
  return (
    <span
      aria-hidden="true"
      style={{
        width: size,
        height: size,
        fontSize: Math.round(size * 0.46),
        background: `linear-gradient(155deg, ${ink(62)}, ${ink(38)})`,
      }}
      className="inline-grid shrink-0 place-items-center squircle font-semibold text-foreground"
    >
      {name.trim().slice(0, 1).toUpperCase()}
    </span>
  );
}

/** A plate holding a block of a page: its quiet head (title, count, actions), then its content. */
export function Plate({
  title,
  count,
  actions,
  children,
  className = '',
  flush = false,
}: {
  title?: ReactNode;
  count?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
  /** Content edge to edge (a list of rows), the head padded alone. */
  flush?: boolean;
}) {
  return (
    <section className={`${PLATE} flex min-w-0 flex-col ${className}`}>
      {title !== undefined && (
        <header
          className={`flex min-h-11 items-center gap-2 px-4 ${flush ? 'shadow-[0_1px_0_var(--color-border)]' : 'pt-1'}`}
        >
          <h2 className="text-[13px] font-semibold">{title}</h2>
          {count !== undefined && count !== null && <span className="num text-xs text-faint">{count}</span>}
          {actions && <div className="ml-auto flex items-center gap-1">{actions}</div>}
        </header>
      )}
      <div className={flush ? 'flex min-w-0 flex-col' : 'min-w-0 px-4 pb-4'}>{children}</div>
    </section>
  );
}

export type Tone = 'accent' | 'success' | 'warning' | 'danger' | 'neutral';

const TONES: Record<Tone, string> = {
  accent: 'bg-accent-soft text-accent-text',
  success: 'bg-success/12 text-success',
  warning: 'bg-warning/14 text-warning',
  danger: 'bg-danger/12 text-danger',
  neutral: 'bg-hover text-muted',
};

/** A small word in a tinted chip: a role, a state. */
export function Badge({ tone = 'neutral', children }: { tone?: Tone; children: ReactNode }) {
  return (
    <span
      className={`inline-flex h-[18px] shrink-0 items-center rounded-[5px] px-1.5 text-[11px] font-medium whitespace-nowrap ${TONES[tone]}`}
    >
      {children}
    </span>
  );
}

/** What is live: an iris dot that breathes. */
export function LiveDot({ on = true, className = '' }: { on?: boolean; className?: string }) {
  return (
    <span
      aria-hidden="true"
      className={`inline-block size-1.5 shrink-0 rounded-full ${on ? 'live-dot bg-accent text-accent' : 'bg-faint'} ${className}`}
    />
  );
}

/** A view with nothing to show yet, and what to do about it. */
export function Empty({
  icon: Icon,
  title,
  children,
  action,
  compact = false,
}: {
  icon: LucideIcon;
  title: string;
  children?: ReactNode;
  action?: ReactNode;
  compact?: boolean;
}) {
  return (
    <div className={`flex flex-col items-center text-center ${compact ? 'gap-2 px-4 py-7' : 'gap-3 px-6 py-14'}`}>
      <span
        className={`grid place-items-center bg-hover squircle text-muted ${compact ? 'size-9' : 'size-11'} shadow-[inset_0_0_0_1px_var(--color-border)]`}
      >
        <Icon className={compact ? 'size-4' : 'size-5'} />
      </span>
      <div className="flex flex-col items-center gap-1">
        <p className="font-medium">{title}</p>
        {children && <p className="max-w-[46ch] text-xs leading-[18px] text-muted">{children}</p>}
      </div>
      {action}
    </div>
  );
}

/** A page's head: its title, a line under it, and what acts on the whole page at the right. */
export function PageHeader({
  title,
  subtitle,
  actions,
  leading,
}: {
  title: ReactNode;
  subtitle?: ReactNode;
  actions?: ReactNode;
  leading?: ReactNode;
}) {
  return (
    <header className="flex flex-wrap items-end gap-x-6 gap-y-3 pb-6">
      <div className="flex min-w-0 flex-1 items-center gap-3.5">
        {leading}
        <div className="flex min-w-0 flex-col gap-1">
          <h1 className="truncate text-title font-semibold">{title}</h1>
          {subtitle && <p className="max-w-[86ch] text-muted">{subtitle}</p>}
        </div>
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </header>
  );
}

/** A figure that matters, large, with its name and a line of context. */
export function Kpi({
  icon: Icon,
  label,
  value,
  detail,
  live = false,
  children,
}: {
  icon: LucideIcon;
  label: string;
  value: ReactNode;
  detail?: ReactNode;
  live?: boolean;
  children?: ReactNode;
}) {
  return (
    <div className={`${PLATE} relative flex h-full min-w-0 flex-col gap-3 overflow-hidden p-4`}>
      <div className="flex items-center gap-2 text-muted">
        <Icon className="size-4 shrink-0 text-faint" aria-hidden="true" />
        <span className="truncate text-xs font-medium">{label}</span>
        {live && <LiveDot className="ml-auto" />}
      </div>
      <div className="flex min-w-0 flex-col gap-0.5">
        <span className="num truncate text-display font-semibold">{value}</span>
        {detail && <span className="truncate text-xs text-muted">{detail}</span>}
      </div>
      {children}
    </div>
  );
}

export function KpiSkeleton() {
  return (
    <div className={`${PLATE} flex flex-col gap-4 p-4`} aria-hidden="true">
      <Skeleton className="h-3 w-24" />
      <Skeleton className="h-7 w-20" />
      <Skeleton className="h-2.5 w-28 opacity-70" />
    </div>
  );
}

/** A plate of skeleton rows, in the shape of a list that loads. */
export function RowsSkeleton({ rows = 5, label }: { rows?: number; label: string }) {
  return (
    <div aria-busy="true" aria-label={label} className="flex flex-col">
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="flex min-h-11 items-center gap-3 px-4 py-2 [&+&]:shadow-[0_-1px_0_var(--color-border)]">
          <Skeleton className="size-6 rounded-lg" />
          <Skeleton className="h-2.5" style={{ width: `${32 - ((i * 7) % 14)}%` }} />
          <Skeleton className="ml-auto h-2.5 w-14 opacity-70" />
        </div>
      ))}
    </div>
  );
}

const MINUTE = 30_000;
let clock = Date.now();
const clockListeners = new Set<() => void>();
setInterval(() => {
  clock = Date.now();
  for (const listener of clockListeners) listener();
}, MINUTE);

/** Now, updated every half minute: relative times stay right while the page is open. */
export function useNow(): number {
  return useSyncExternalStore(
    (listener) => {
      clockListeners.add(listener);
      return () => clockListeners.delete(listener);
    },
    () => clock,
  );
}

/** "4 min ago", the exact time in its tooltip. */
export function Ago({ ms, className = '' }: { ms: number | null | undefined; className?: string }) {
  const now = useNow();
  if (!ms) return <span className={`text-faint ${className}`}>—</span>;
  return (
    <time
      dateTime={new Date(ms).toISOString()}
      title={formatDateTime(ms)}
      className={`num whitespace-nowrap ${className}`}
    >
      {formatAgo(ms, now)}
    </time>
  );
}

/** Tasks by status as one thin bar, each status its share, in its colour. */
export function StatusBar({
  byStatus,
  className = 'h-1.5',
  label = 'Tasks by status',
}: {
  byStatus: ByStatus;
  className?: string;
  label?: string;
}) {
  const parts = STATUSES.map((s) => ({ ...s, count: byStatus[s.id] ?? 0 })).filter((s) => s.count > 0);
  const total = parts.reduce((sum, p) => sum + p.count, 0);
  if (total === 0) return <div className={`rounded-full bg-hover ${className}`} aria-label="No tasks" />;
  return (
    <div
      role="img"
      aria-label={`${label}: ${parts.map((p) => `${p.count} ${p.label.toLowerCase()}`).join(', ')}`}
      className={`flex gap-[2px] overflow-hidden rounded-full ${className}`}
    >
      {parts.map((p) => (
        <span
          key={p.id}
          title={`${p.label}: ${p.count}`}
          className="draw-x h-full first:rounded-l-full last:rounded-r-full"
          style={{ flexGrow: p.count, flexBasis: 0, background: STATUS_FILL[p.id] }}
        />
      ))}
    </div>
  );
}

/** A status's swatch, for legends. */
export function StatusSwatch({ status }: { status: TaskStatus }) {
  return <span className="size-2 shrink-0 rounded-[2px]" style={{ background: STATUS_FILL[status] }} />;
}

export type SegmentOption<T extends string> = { id: T; label: string };

/** A segmented control whose lifted pill slides to the chosen segment (AVA's `Tabs`). Arrow keys move. */
export function Segmented<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: SegmentOption<T>[];
  onChange: (value: T) => void;
}) {
  const list = useRef<HTMLDivElement>(null);
  const [pill, setPill] = useState<{ left: number; width: number } | null>(null);
  const [placed, setPlaced] = useState(false);

  useLayoutEffect(() => {
    const element = list.current;
    if (!element) return;
    const measure = () => {
      const active = element.querySelector<HTMLElement>('[aria-checked="true"]');
      setPill(active ? { left: active.offsetLeft, width: active.offsetWidth } : null);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [value, options.length]);

  useEffect(() => {
    if (pill && !placed) requestAnimationFrame(() => setPlaced(true));
  }, [pill, placed]);

  function onKeyDown(event: React.KeyboardEvent) {
    const step = { ArrowRight: 1, ArrowLeft: -1 }[event.key];
    if (!step) return;
    event.preventDefault();
    const at = options.findIndex((o) => o.id === value);
    const next = options[(at + step + options.length) % options.length];
    if (!next) return;
    onChange(next.id);
    list.current?.querySelector<HTMLElement>(`[data-segment="${next.id}"]`)?.focus();
  }

  return (
    <div
      ref={list}
      role="radiogroup"
      aria-label={label}
      onKeyDown={onKeyDown}
      className="relative flex h-7 shrink-0 items-center gap-0.5 rounded-[9px] bg-hover p-0.5"
    >
      {pill && (
        <span
          aria-hidden="true"
          style={{ transform: `translateX(${pill.left - 2}px)`, width: pill.width }}
          className={`absolute top-0.5 bottom-0.5 left-0.5 rounded-[7px] ${SELECTED} ${
            placed ? 'transition-[transform,width] duration-[260ms] ease-[cubic-bezier(0.34,1.25,0.5,1)]' : ''
          }`}
        />
      )}
      {options.map((option) => {
        const selected = option.id === value;
        return (
          <button
            key={option.id}
            type="button"
            role="radio"
            data-segment={option.id}
            aria-checked={selected}
            tabIndex={selected ? 0 : -1}
            onClick={() => onChange(option.id)}
            className={`relative z-10 flex h-6 items-center rounded-[7px] px-2.5 text-[13px] font-medium whitespace-nowrap transition-colors duration-150 ${
              selected ? 'text-foreground' : 'text-muted hover:text-foreground'
            }`}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}

/** A switch, 30 × 18, the knob on a spring. */
export function Switch({
  on,
  onChange,
  label,
  disabled = false,
}: {
  on: boolean;
  onChange: (on: boolean) => void;
  label: string;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!on)}
      className={`relative h-[18px] w-[30px] shrink-0 press rounded-full transition-colors duration-200 disabled:opacity-40 ${
        on ? 'bg-accent' : 'bg-border-strong'
      }`}
    >
      <span
        aria-hidden="true"
        className={`absolute top-[2px] left-[2px] size-[14px] rounded-full bg-white shadow-[0_1px_2px_rgb(0_0_0/0.3)] transition-transform duration-[260ms] ease-[cubic-bezier(0.34,1.32,0.64,1)] ${
          on ? 'translate-x-3' : ''
        }`}
      />
    </button>
  );
}

/**
 * A filter as a raised chip holding a native select: keyboard and screen readers get the platform's own menu. Its
 * name stays in front of the value; `active` marks a value that filters.
 */
export function FilterSelect({
  label,
  icon: Icon,
  active = false,
  className = '',
  ...props
}: SelectHTMLAttributes<HTMLSelectElement> & { label: string; icon?: LucideIcon; active?: boolean }) {
  return (
    <label
      className={`relative inline-flex h-7 shrink-0 press items-center gap-1.5 rounded-control pr-2 pl-2.5 text-[13px] font-medium focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-accent ${
        active
          ? 'bg-accent-soft text-accent-text shadow-[inset_0_0_0_1px_color-mix(in_oklab,var(--color-accent)_35%,transparent)]'
          : 'bg-raised text-foreground shadow-[inset_0_0_0_1px_var(--color-border-strong),0_1px_2px_var(--ava-sel-drop)] hover:bg-raised-hover'
      } ${className}`}
    >
      {Icon && <Icon className={`size-4 shrink-0 ${active ? '' : 'text-faint'}`} aria-hidden="true" />}
      <span className="sr-only">{label}</span>
      <select
        className="[field-sizing:content] max-w-[180px] cursor-pointer appearance-none truncate bg-transparent pr-4 outline-none [&>option]:bg-panel [&>option]:text-foreground"
        {...props}
      />
      <svg
        viewBox="0 0 10 6"
        aria-hidden="true"
        className="pointer-events-none absolute right-2 h-1.5 w-2.5 opacity-60"
      >
        <path d="m1 1 4 4 4-4" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
      </svg>
    </label>
  );
}

/** A failure to load, said plainly, with Retry. */
export function ErrorNote({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div
      role="alert"
      className="flex items-center gap-3 rounded-plate bg-danger/8 px-4 py-3 text-[13px] shadow-[inset_0_0_0_1px_color-mix(in_oklab,var(--color-danger)_25%,transparent)]"
    >
      <span className="size-1.5 shrink-0 rounded-full bg-danger" aria-hidden="true" />
      <span className="min-w-0 flex-1">{message}</span>
      {onRetry && (
        <button
          type="button"
          onClick={onRetry}
          className="press rounded-control px-2 py-1 font-medium text-danger hover:bg-danger/10"
        >
          Retry
        </button>
      )}
    </div>
  );
}

/** Column heads over a plate's rows, in faint 11 px. */
export function ColumnHead({ children, className = '' }: { children: ReactNode; className?: string }) {
  return <span className={`text-[11px] font-medium tracking-[0.01em] text-faint ${className}`}>{children}</span>;
}
