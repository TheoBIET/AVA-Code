import { Component, type ErrorInfo, type ReactNode } from 'react';

import { logUiError } from '@/lib/api';

type Props = {
  /** What broke, in the fallback's first line: "The profile". */
  label: string;
  /** A smaller fallback, for a widget in a grid. */
  compact?: boolean;
  /** Shown instead of the standard fallback (`null` shows nothing). */
  fallback?: ReactNode;
  /** Told of the error, once it is caught. */
  onError?: (error: Error) => void;
  /** The compact fallback's size, where filling its parent would not do (a side panel): `size-full` by default. */
  size?: string;
  /** The whole window's last resort: nothing else is left on screen, so the fallback fills it and offers a reload. */
  root?: boolean;
  /** False while the part is mounted but hidden (a tab kept alive in the background): its fallback hides with it. */
  shown?: boolean;
  children: ReactNode;
};

type State = { error: Error | null };

/** The line written to AVA's log for a render error: what broke, the error and where in the component tree. */
export function renderErrorReport(label: string, error: unknown, componentStack?: string | null): string {
  const detail = error instanceof Error ? (error.stack ?? `${error.name}: ${error.message}`) : String(error);
  const where = componentStack?.trim();
  return `${label} failed to render: ${detail}${where ? `\nComponent stack:\n${where}` : ''}`;
}

/**
 * Keeps a render error inside the part that threw: the rest of the app stays usable, and the part says what went wrong
 * with a way to try again, instead of the whole window going blank. The error goes to AVA's log file too.
 */
export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error(`${this.props.label} failed to render`, error, info.componentStack);
    logUiError(renderErrorReport(this.props.label, error, info.componentStack));
    this.props.onError?.(error);
  }

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    if (this.props.shown === false) return null;
    if (this.props.fallback !== undefined) return this.props.fallback;
    const retry = () => this.setState({ error: null });
    if (this.props.compact)
      return (
        <div
          className={`flex flex-col items-center justify-center gap-1 p-3 text-center text-xs text-muted ${
            this.props.size ?? 'size-full'
          }`}
        >
          <span>{this.props.label} couldn’t show.</span>
          <button type="button" onClick={retry} className="text-accent hover:underline">
            Try again
          </button>
        </div>
      );
    const button = 'h-8 rounded-md border border-border px-3 text-[13px] hover:bg-hover';
    return (
      <div
        role="alert"
        className={`flex flex-col items-center justify-center gap-3 p-8 text-center ${
          this.props.root ? 'fixed inset-0 bg-window text-foreground' : 'flex-1'
        }`}
      >
        <p className="text-sm font-medium">{this.props.label} couldn’t show.</p>
        <p className="max-w-md font-mono text-xs break-words text-muted">{error.message}</p>
        <div className="flex gap-2">
          <button type="button" onClick={retry} className={button}>
            Try again
          </button>
          {this.props.root && (
            <button type="button" onClick={() => window.location.reload()} className={button}>
              Reload AVA
            </button>
          )}
        </div>
      </div>
    );
  }
}
