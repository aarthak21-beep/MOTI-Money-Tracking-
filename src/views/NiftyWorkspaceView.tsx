import React from 'react';
import { NiftyOptionsScannerView } from './NiftyOptionsScannerView';
import { NiftyOptionsSnapshotView } from './NiftyOptionsSnapshotView';
import { MotiTradexView } from './MotiTradexView';

export const NiftyWorkspaceView: React.FC = () => <div className="space-y-8">
  <section className="rounded-2xl border border-cyan-300/25 bg-gradient-to-r from-[#10243b] to-[#0d1527] p-4 sm:p-5">
    <p className="text-[10px] font-bold uppercase tracking-[0.2em] text-cyan-300">MOTI · UNIFIED NIFTY WORKSPACE</p>
    <h1 className="mt-1 text-2xl font-black text-white">NIFTY + SNAPSHOT + TRADEX</h1>
    <p className="mt-2 text-xs text-slate-300">Live quotes आणि automatic 4:40 PM EOD cron बंद आहेत. NIFTY Option Chain CSV आणि NSE F&O Bhavcopy स्वतः upload करा. CSV/EOD data live नाही.</p>
  </section>
  <NiftyOptionsScannerView />
  <NiftyOptionsSnapshotView />
  <MotiTradexView />
</div>;
