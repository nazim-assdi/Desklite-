import { Component, type ErrorInfo, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App.tsx';
import './index.css';

type BoundaryState = { hasError: boolean; message: string };

class AppErrorBoundary extends Component<{ children: ReactNode }, BoundaryState> {
  state: BoundaryState = { hasError: false, message: '' };

  static getDerivedStateFromError(error: unknown): BoundaryState {
    return {
      hasError: true,
      message: error instanceof Error ? error.message : 'An unexpected rendering error occurred.',
    };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('DeskLite UI render failed:', error, info.componentStack);
  }

  render() {
    if (this.state.hasError) {
      return (
        <main style={{minHeight: '100vh', display: 'grid', placeItems: 'center', padding: 24, background: '#f8fafc', color: '#0f172a', fontFamily: 'system-ui, sans-serif'}}>
          <section style={{maxWidth: 520, padding: 28, border: '1px solid #e2e8f0', borderRadius: 16, background: '#fff', boxShadow: '0 12px 40px rgba(15,23,42,.08)'}}>
            <h1 style={{fontSize: 22, fontWeight: 700, margin: '0 0 8px'}}>DeskLite could not load</h1>
            <p style={{fontSize: 14, lineHeight: 1.6, color: '#475569', margin: '0 0 12px'}}>The interface encountered an error while starting. Please close and reopen DeskLite. Error details:</p>
            <pre style={{whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', fontSize: 12, color: '#b91c1c', background: '#fff1f2', borderRadius: 8, padding: 12}}>{this.state.message}</pre>
          </section>
        </main>
      );
    }
    return this.props.children;
  }
}

const mount = document.getElementById('root');
if (!mount) throw new Error('DeskLite root element is missing.');

createRoot(mount).render(<AppErrorBoundary><App /></AppErrorBoundary>);
document.getElementById('desklite-boot')?.remove();
