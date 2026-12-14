import { Component, type ErrorInfo, type ReactNode, useState } from "react";
import { LoadError } from "@/components/ui/load-state";
import { cn } from "@/lib/utils";

type BoundaryProps = {
  children: ReactNode;
  className?: string;
  message: string;
  onRetry: () => void;
};

type BoundaryState = {
  hasError: boolean;
};

class LocalErrorBoundary extends Component<BoundaryProps, BoundaryState> {
  override state: BoundaryState = { hasError: false };

  static getDerivedStateFromError(): BoundaryState {
    return { hasError: true };
  }

  override componentDidCatch(_error: Error, _info: ErrorInfo) {
    // Error is contained to this lazy block; the surrounding route stays mounted.
  }

  private handleRetry = () => {
    this.setState({ hasError: false });
    this.props.onRetry();
  };

  override render() {
    if (this.state.hasError) {
      return (
        <div
          className={cn(
            "flex items-center justify-center rounded-md border border-border/60 p-4",
            this.props.className,
          )}
        >
          <LoadError message={this.props.message} onRetry={this.handleRetry} />
        </div>
      );
    }
    return this.props.children;
  }
}

/**
 * Local error boundary for React.lazy heavy blocks (charts, collaborative board, routine flow).
 * Keeps a chunk load or render failure contained to that block with a local Retry action instead
 * of crashing the whole route.
 */
export function LazyBlockErrorBoundary({
  children,
  className,
  message,
  onRetry,
}: {
  children: ReactNode;
  className?: string;
  message: string;
  onRetry?: () => void;
}) {
  const [attempt, setAttempt] = useState(0);
  const handleRetry = () => {
    setAttempt((current) => current + 1);
    onRetry?.();
  };
  return (
    <LocalErrorBoundary
      className={className}
      key={attempt}
      message={message}
      onRetry={handleRetry}
    >
      {children}
    </LocalErrorBoundary>
  );
}
