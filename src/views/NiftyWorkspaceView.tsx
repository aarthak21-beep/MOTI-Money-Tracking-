import React, { Component, Suspense, lazy } from 'react';

const NiftyOptionsScannerView = lazy(() => import('./NiftyOptionsScannerView').then(module => ({ default: module.NiftyOptionsScannerView })));
const MotiTradexView = lazy(() => import('./MotiTradexView').then(module => ({ default: module.MotiTradexView })));

type WorkspaceBoundaryState = { error: Error | null };
class WorkspaceSectionBoundary extends Component<{ title: string; children: React.ReactNode }, WorkspaceBoundaryState> {
  state: WorkspaceBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): WorkspaceBoundaryState {
    return { error };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo) {
    console.error(`[MOTI ${this.props.title} render failure]`, error, info.componentStack);
  }

  render() {
    if (this.state.error) {
      return (
        <section role="alert" className="rounded-2xl border border-rose-400/40 bg-rose-950/30 p-5 text-slate-100">
          <h2 className="text-sm font-bold text-rose-300">{this.props.title} मध्ये runtime error</h2>
          <p className="mt-2 break-words font-mono text-xs text-rose-100">{this.state.error.message || String(this.state.error)}</p>
          <p className="mt-3 text-xs text-slate-400">हा error या section पुरता पकडला आहे. बाकी MOTI workspace चालू राहील.</p>
        </section>
      );
    }
    return this.props.children;
  }
}

const SectionLoading = ({ title }: { title: string }) => (
  <div className="rounded-2xl border border-slate-700/60 bg-slate-900/40 p-5 text-sm text-slate-400">{title} load होत आहे…</div>
);

export const NiftyWorkspaceView: React.FC = () => <div className="space-y-8">
  <section className="rounded-2xl border border-cyan-300/25 bg-gradient-to-r from-[#10243b] to-[#0d1527] p-4 sm:p-5">
    <p className="text-[10px] font-bold uppercase tracking-[0.2em] text-cyan-300">MOTI · UNIFIED NIFTY WORKSPACE</p>
    <h1 className="mt-1 text-2xl font-black text-white">NIFTY + TRADEX</h1>
    <p className="mt-2 text-xs text-slate-300">Live quotes आणि automatic 4:40 PM EOD cron बंद आहेत. NIFTY Option Chain CSV आणि NSE F&O Bhavcopy स्वतः upload करा. CSV/EOD data live नाही.</p>
  </section>
  <WorkspaceSectionBoundary title="NIFTY Options Scanner">
    <Suspense fallback={<SectionLoading title="NIFTY Options Scanner" />}>
      <NiftyOptionsScannerView />
    </Suspense>
  </WorkspaceSectionBoundary>
  <WorkspaceSectionBoundary title="MOTI TRADEX">
    <Suspense fallback={<SectionLoading title="MOTI TRADEX" />}>
      <MotiTradexView />
    </Suspense>
  </WorkspaceSectionBoundary>
</div>;
