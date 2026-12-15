import { Component, type ReactNode } from 'react';

interface ErrorBoundaryProps {
  readonly children: ReactNode;
}

interface ErrorBoundaryState {
  readonly hasError: boolean;
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  override state: ErrorBoundaryState = { hasError: false };

  static getDerivedStateFromError(): ErrorBoundaryState {
    return { hasError: true };
  }

  override render(): ReactNode {
    if (this.state.hasError) {
      return <PageRecovery/>;
    }

    return this.props.children;
  }
}

export function PageRecovery(){
  return (
        <main className="page-container recovery-page" aria-labelledby="error-title">
          <p className="eyebrow">Something went wrong</p>
          <h1 id="error-title">This page couldn’t load.</h1>
          <p>Your next step is to reload the page or return to projects.</p>
          <div className="actions">
            <button className="button button-primary" type="button" onClick={() => { window.location.reload(); }}>
              Reload page
            </button>
            <a className="text-link" href="/">Back to projects</a>
          </div>
        </main>
  );
}
