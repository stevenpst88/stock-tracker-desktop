import { useState } from 'react';
import { webAuth } from '../../api/httpClient';

export default function Login({ onSuccess }: { onSuccess: () => void }) {
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!password || busy) return;
    setBusy(true);
    setError(null);
    try {
      await webAuth.login(password);
      setPassword('');
      onSuccess();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex items-center justify-center h-screen bg-slate-950 text-slate-100">
      <form onSubmit={submit} className="w-80 bg-slate-900 border border-slate-800 rounded-xl p-6 space-y-4">
        <h1 className="text-lg font-semibold">Stock Tracker 登入</h1>
        <input
          type="password"
          autoFocus
          autoComplete="current-password"
          placeholder="密碼"
          value={password}
          onChange={e => setPassword(e.target.value)}
          className="w-full bg-slate-800 border border-slate-700 text-slate-200 text-sm rounded-lg px-3 py-2 focus:outline-none focus:ring-1 focus:ring-blue-500"
        />
        {error && <p className="text-sm text-red-400">{error}</p>}
        <button
          type="submit"
          disabled={busy || !password}
          className="w-full text-sm px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 text-white transition-colors disabled:opacity-50"
        >
          {busy ? '登入中...' : '登入'}
        </button>
      </form>
    </div>
  );
}
