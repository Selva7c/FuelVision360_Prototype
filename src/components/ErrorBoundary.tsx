import React from 'react';
import { RotateCcw } from 'lucide-react';
import { resolveGuidedError, type GuidedError } from '../utils/errorCatalog';
import { recordSystemError } from '../services/firestoreService';
import { GuidedErrorAlert } from './GuidedErrorAlert';

interface ErrorBoundaryState {
  hasError: boolean;
  guidedError: GuidedError | null;
}

export class ErrorBoundary extends React.Component<
  { children: React.ReactNode },
  ErrorBoundaryState
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, guidedError: null };
  }

  static getDerivedStateFromError(error: unknown): ErrorBoundaryState {
    const guided = resolveGuidedError(error, {
      explicitCode: 'FV_SYS_UNEXPECTED',
      screen: 'global',
      operation: 'react_error_boundary',
    });
    return {
      hasError: true,
      guidedError: guided,
    };
  }

  componentDidCatch(error: unknown): void {
    const guided = this.state.guidedError || resolveGuidedError(error, {
      explicitCode: 'FV_SYS_UNEXPECTED',
      screen: 'global',
      operation: 'react_error_boundary',
    });
    recordSystemError({
      screen: 'global',
      operation: 'react_error_boundary',
      severity: 'critical',
      message: `[${guided.refId}] ${guided.diagnosticSummary}`,
    });
    console.error('Application error caught by ErrorBoundary:', guided.refId);
  }

  render() {
    if (this.state.hasError && this.state.guidedError) {
      return (
        <div className="min-h-screen bg-slate-50 dark:bg-slate-950 flex items-center justify-center p-6">
          <div className="max-w-2xl w-full space-y-4">
            <GuidedErrorAlert error={this.state.guidedError} />
            <div className="flex justify-end">
              <button
                type="button"
                onClick={() => {
                  this.setState({ hasError: false, guidedError: null });
                  window.location.reload();
                }}
                className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-white bg-slate-900 rounded-md hover:bg-slate-800 transition-colors"
              >
                <RotateCcw className="w-4 h-4" aria-hidden="true" />
                Reload Application
              </button>
            </div>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
