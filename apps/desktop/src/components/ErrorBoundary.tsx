import { Component, type ErrorInfo, type ReactNode } from 'react';

type Props = {
  /** What broke, in the fallback's first line: "The profile". */
  label: string;
  /** A smaller fallback, for a widget in a grid. */
  compact?: boolean;
  /** Shown instead of the standard fallback (`null` shows nothing). */
  fallback?: ReactNode;
  /** Told of the error, once it is caught. */
  onError?: (error: Error) => void;
  children: ReactNode;
};

type State = { error: Error | null };

/**
 * Keeps a render error inside the part that threw: the rest of the app stays usable, and the part says what went wrong
 * with a way to try again, instead of the whole window going blank.
 */
export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error(`${this.props.label} failed to render`, error, info.componentStack);
    this.props.onError?.(error);
  }

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    if (this.props.fallback !== undefined) return this.props.fallback;
    const retry = () => this.setState({ error: null });
    if (this.props.compact)
      return (
        <div className="flex size-full flex-col items-center justify-center gap-1 p-3 text-center text-xs text-muted">
          <span>{this.props.label} couldn’t show.</span>
          <button type="button" onClick={retry} className="text-accent hover:underline">
            Try again
          </button>
        </div>
      );
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-3 p-8 text-center">
        <p className="text-sm font-medium">{this.props.label} couldn’t show.</p>
        <p className="max-w-md font-mono text-xs break-words text-muted">{error.message}</p>
        <button
          type="button"
          onClick={retry}
          className="h-8 rounded-md border border-border px-3 text-[13px] hover:bg-hover"
        >
          Try again
        </button>
      </div>
    );
  }
}
