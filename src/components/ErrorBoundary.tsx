import React from 'react';
import { AlertTriangle, RotateCcw } from 'lucide-react';
import { parseFriendlyError } from '../firebase';

interface ErrorBoundaryState {
  hasError: boolean;
  message: string;
}

export class ErrorBoundary extends React.Component<
  { children: React.ReactNode },
  ErrorBoundaryState
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, message: '' };
  }

  static getDerivedStateFromError(error: unknown): ErrorBoundaryState {
    return {
      hasError: true,
      message: parseFriendlyError(error),
    };
  }

  componentDidCatch(error: unknown): void {
    console.error('Application error caught by ErrorBoundary:', error);
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="min-h-screen bg-slate-50 flex items-center justify-center p-6">
          <div className="max-w-lg w-full bg-white border border-slate-200 rounded-lg p-6">
            <div className="flex items-start gap-3">
              <AlertTriangle className="w-5 h-5 text-red-600 shrink-0 mt-0.5" aria-hidden="true" />
              <div className="space-y-2">
                <h1 className="text-lg font-semibold text-slate-900">
                  Something went wrong
                </h1>
                <p className="text-sm text-slate-600 leading-relaxed">
                  {this.state.message || 'An unexpected error occurred while processing your request.'}
                </p>
                <div className="pt-3">
                  <button
                    type="button"
                    onClick={() => {
                      this.setState({ hasError: false, message: '' });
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
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
