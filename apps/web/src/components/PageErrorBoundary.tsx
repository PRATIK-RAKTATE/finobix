import { Component, type ReactNode } from 'react';
import { boot } from '../lib/boot';
import { ErrorBanner } from './ui';

interface Props {
  /** Opening another page clears the error. */
  resetKey: string;
  children: ReactNode;
  /** For a part of a page. */
  fallback?: ReactNode;
}

/** A page that fails to load or crashes shows a message; the navigation keeps working. */
export class PageErrorBoundary extends Component<Props, { failedKey: string | null }> {
  override state = { failedKey: null as string | null };

  static getDerivedStateFromError() {
    return { failedKey: '' };
  }

  static getDerivedStateFromProps(props: Props, state: { failedKey: string | null }) {
    if (state.failedKey === null || state.failedKey === props.resetKey) return null;
    return state.failedKey === '' ? { failedKey: props.resetKey } : { failedKey: null };
  }

  override componentDidCatch() {
    if (this.props.fallback === undefined) boot.done();
  }

  override render() {
    if (this.state.failedKey === null) return this.props.children;
    if (this.props.fallback !== undefined) return this.props.fallback;
    return (
      <div className="mx-auto w-full max-w-2xl px-4 py-10">
        <ErrorBanner
          title="This page could not be shown"
          message="Check your connection and reload. If it keeps happening, try again in a few minutes."
          retryLabel="Reload"
          onRetry={() => window.location.reload()}
        />
      </div>
    );
  }
}
