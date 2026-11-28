import React, { FormEvent, ReactNode, useEffect, useState } from 'react';
import { clearPinSession, getPinSession, loginWithPin } from '../services/pinAuth';
import { LockKeyhole, LogOut, ShieldCheck } from 'lucide-react';

interface Props { children: ReactNode; }

export const AppwriteLoginGate: React.FC<Props> = ({ children }) => {
  const [token, setToken] = useState<string | null>(null);
  const [checking, setChecking] = useState(true);
  const [pin, setPin] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    setToken(getPinSession());
    setChecking(false);
    const handleExpired = () => setToken(null);
    window.addEventListener('moti-cloud-session-expired', handleExpired);
    return () => window.removeEventListener('moti-cloud-session-expired', handleExpired);
  }, []);

  const handleLogin = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      const session = await loginWithPin(pin);
      setToken(session);
      setPin('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'PIN verification failed.');
    } finally {
      setBusy(false);
    }
  };

  const handleLogout = () => {
    clearPinSession();
    setToken(null);
    setPin('');
  };

  if (checking) {
    return <div className="min-h-screen flex items-center justify-center bg-[#070d18] text-slate-300 text-sm">Checking secure session…</div>;
  }

  if (!token) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[#070d18] px-4 py-10 text-slate-100">
        <form onSubmit={handleLogin} className="w-full max-w-sm rounded-3xl border border-amber-500/30 bg-[#0d1527] p-7 shadow-2xl">
          <div className="mx-auto mb-5 flex h-14 w-14 items-center justify-center rounded-2xl border border-amber-500/30 bg-amber-500/10 text-amber-300">
            <LockKeyhole className="h-7 w-7" />
          </div>
          <h1 className="text-center text-2xl font-black text-white">MOTI FINOVA</h1>
          <p className="mt-1 text-center text-xs text-slate-400">Enter your secure access PIN</p>
          <label className="mt-7 block text-xs font-semibold text-slate-300">Access PIN</label>
          <input type="password" inputMode="numeric" pattern="[0-9]*" maxLength={12} required autoComplete="current-password" value={pin} onChange={e => setPin(e.target.value.replace(/\D/g, ''))} className="mt-1 w-full rounded-xl border border-[#1e2e4f] bg-[#070d18] px-3.5 py-3 text-center text-lg tracking-[0.5em] text-white outline-none focus:border-amber-400" />
          {error && <p role="alert" className="mt-3 text-xs text-rose-400">{error}</p>}
          <button type="submit" disabled={busy || !pin} className="mt-6 w-full rounded-xl bg-amber-500 py-3 text-sm font-bold text-slate-950 disabled:opacity-60">{busy ? 'Verifying…' : 'Unlock MOTI Finova'}</button>
          <div className="mt-5 flex items-center justify-center gap-2 text-[11px] text-slate-500"><ShieldCheck className="h-4 w-4 text-emerald-400" /> Protected by Cloudflare session security</div>
        </form>
      </div>
    );
  }

  return (
    <>
      <div className="fixed right-3 top-3 z-[60] flex items-center gap-2 rounded-full border border-slate-700 bg-[#0d1527]/95 px-3 py-2 text-[11px] text-slate-300 shadow-lg">
        <span className="max-w-[150px] truncate">Secure session</span>
        <button onClick={handleLogout} title="Lock app" aria-label="Lock app" className="text-slate-400 hover:text-white"><LogOut className="h-4 w-4" /></button>
      </div>
      {children}
    </>
  );
};
