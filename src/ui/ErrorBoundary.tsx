import { Component, type ErrorInfo, type ReactNode } from 'react';

interface Props {
  children: ReactNode;
  onReset?: () => void;
}
interface State {
  error: Error | null;
}

/** Catches render errors and shows a friendly recovery screen. */
export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('Guitar Zero crashed:', error, info.componentStack);
  }

  private reset = () => {
    this.setState({ error: null });
    this.props.onReset?.();
  };

  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div className="gz-screen gz-crash" role="alert">
        <h1 className="gz-heading">Broken string!</h1>
        <p>Something went wrong. Your saved songs are safe on this device.</p>
        <pre className="gz-crash__detail">{this.state.error.message}</pre>
        <div className="gz-row">
          <button className="gz-btn" onClick={this.reset} autoFocus>
            Back to title
          </button>
          <button className="gz-btn gz-btn--ghost" onClick={() => location.reload()}>
            Reload
          </button>
        </div>
      </div>
    );
  }
}
