import { Component, type ReactNode } from "react";

interface Props {
  routeKey: string;
  children: ReactNode;
}

interface State {
  routeKey: string;
  failed: boolean;
}

export class ErrorBoundary extends Component<Props, State> {
  state: State = { routeKey: this.props.routeKey, failed: false };

  static getDerivedStateFromProps({ routeKey }: Props, state: State): State | null {
    return state.routeKey === routeKey ? null : { routeKey, failed: false };
  }

  static getDerivedStateFromError(): Pick<State, "failed"> {
    return { failed: true };
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <>
        <h2 className="error repo-summary" tabIndex={-1}><span role="alert">This view could not be displayed.</span></h2>
        <button type="button" className="more" onClick={() => this.setState({ failed: false })}>Retry</button>
      </>
    );
  }
}
