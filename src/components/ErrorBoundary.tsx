import React from 'react';

interface State {
  hasError: boolean;
  message: string;
}

export class ErrorBoundary extends React.Component<{ children: React.ReactNode }, State> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, message: '' };
  }

  static getDerivedStateFromError(error: Error): State {
    return { hasError: true, message: error.message || 'Unexpected application error' };
  }

  componentDidCatch(error: Error): void {
    console.error('CineMax ErrorBoundary caught:', error);
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="min-h-screen bg-[#080808] text-white flex items-center justify-center p-6">
          <div className="max-w-lg w-full bg-[#121212] border border-white/10 rounded-xl p-8 text-center space-y-4">
            <div className="w-12 h-12 mx-auto rounded-full bg-[#E50914]/15 text-[#E50914] flex items-center justify-center text-xl font-bold">
              !
            </div>
            <h1 className="text-xl font-bold">حدث خطأ غير متوقع / Application Error</h1>
            <p className="text-sm text-neutral-400 break-words">{this.state.message}</p>
            <button
              onClick={() => window.location.reload()}
              className="px-6 py-2.5 bg-[#E50914] hover:bg-[#c80812] text-white text-sm font-semibold rounded-lg transition-colors"
            >
              إعادة تحميل الصفحة / Reload
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
