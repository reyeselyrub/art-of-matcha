import { Component, type ErrorInfo, type ReactNode } from 'react';

interface Props {
  children: ReactNode;
  onReset?: () => void;
}

interface State {
  hasError: boolean;
}

/**
 * Lightweight route-level ErrorBoundary so lazy-loaded chunk failures or unexpected
 * render errors present a calm recovery screen instead of a blank page.
 */
export class RouteErrorBoundary extends Component<Props, State> {
  state: State = { hasError: false };

  static getDerivedStateFromError(): State {
    return { hasError: true };
  }

  componentDidCatch(_error: Error, _info: ErrorInfo): void {
    // Error UI is shown cleanly below; no silent crash.
  }

  render() {
    if (!this.state.hasError) return this.props.children;
    return (
      <main
        style={{
          minHeight: '60vh',
          display: 'grid',
          placeItems: 'center',
          padding: '32px 20px',
          background: 'var(--aom-cream)',
          color: 'var(--aom-ink)',
          textAlign: 'center',
        }}
      >
        <div style={{ maxWidth: '460px', display: 'grid', gap: '12px' }}>
          <h1 style={{ margin: 0, fontFamily: 'var(--aom-font-display)', fontSize: '34px', fontWeight: 500 }}>
            Something interrupted this page.
          </h1>
          <p style={{ margin: 0, fontSize: '14.5px', lineHeight: 1.55, opacity: 0.78 }}>
            A page module could not finish loading. Reload to try again without losing your basket.
          </p>
          <div style={{ display: 'flex', justifyContent: 'center', gap: '10px', marginTop: '6px' }}>
            <button
              type="button"
              onClick={() => {
                this.setState({ hasError: false });
                this.props.onReset?.();
                window.location.reload();
              }}
              style={{
                height: '42px',
                padding: '0 20px',
                borderRadius: '999px',
                border: 0,
                background: 'var(--aom-matcha)',
                color: 'var(--aom-cream)',
                cursor: 'pointer',
                fontSize: '14px',
                fontWeight: 500,
              }}
            >
              Reload Page
            </button>
          </div>
        </div>
      </main>
    );
  }
}
