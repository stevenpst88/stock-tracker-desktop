import { useEffect, useState } from 'react';
import { webAuth } from '../../api/httpClient';

const LOGIN_ERRORS: Record<string, string> = {
  not_allowed: '這個 Google 帳號沒有使用權限。',
  denied: '已取消 Google 登入。',
  state: '登入流程逾時或不一致，請再試一次。',
  exchange: '無法向 Google 完成登入，請稍後再試。',
  token: 'Google 回傳的登入資料無效，請再試一次。',
};

export default function Login({ onSuccess }: { onSuccess: () => void }) {
  const [methods, setMethods] = useState<{ google: boolean; password: boolean } | null>(null);
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    // Google 登入失敗會導回 /?login_error=...；顯示後把網址清乾淨
    const params = new URLSearchParams(window.location.search);
    const code = params.get('login_error');
    if (code) {
      setError(LOGIN_ERRORS[code] ?? '登入失敗，請再試一次。');
      params.delete('login_error');
      const qs = params.toString();
      window.history.replaceState(null, '', `${window.location.pathname}${qs ? `?${qs}` : ''}${window.location.hash}`);
    }
    webAuth.config()
      .then(setMethods)
      .catch(e => setError(`無法取得登入設定：${(e as Error).message}`));
  }, []);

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

  const inputClass =
    'w-full bg-slate-800 border border-slate-700 text-slate-200 text-sm rounded-lg px-3 py-2 focus:outline-none focus:ring-1 focus:ring-blue-500';

  return (
    <div className="flex items-center justify-center h-screen bg-slate-950 text-slate-100">
      <div className="w-80 bg-slate-900 border border-slate-800 rounded-xl p-6 space-y-4">
        <h1 className="text-lg font-semibold">Stock Tracker 登入</h1>

        {methods?.google && (
          <button
            type="button"
            onClick={() => { setBusy(true); webAuth.googleLogin(); }}
            disabled={busy}
            className="w-full flex items-center justify-center gap-2 text-sm px-4 py-2 rounded-lg bg-white hover:bg-slate-100 text-slate-800 font-medium transition-colors disabled:opacity-50"
          >
            <svg width="18" height="18" viewBox="0 0 48 48" aria-hidden="true">
              <path fill="#EA4335" d="M24 9.5c3.5 0 6.6 1.2 9.1 3.6l6.8-6.8C35.8 2.4 30.3 0 24 0 14.6 0 6.6 5.4 2.7 13.3l7.9 6.1C12.5 13.6 17.8 9.5 24 9.5z" />
              <path fill="#4285F4" d="M46.1 24.5c0-1.6-.1-3.1-.4-4.5H24v9h12.4c-.5 2.9-2.2 5.3-4.6 6.9l7.4 5.7c4.3-4 6.9-9.9 6.9-17.1z" />
              <path fill="#FBBC05" d="M10.6 28.6c-.5-1.4-.8-3-.8-4.6s.3-3.2.8-4.6l-7.9-6.1C1 16.6 0 20.2 0 24s1 7.4 2.7 10.7l7.9-6.1z" />
              <path fill="#34A853" d="M24 48c6.5 0 11.9-2.1 15.9-5.8l-7.4-5.7c-2.1 1.4-4.8 2.3-8.5 2.3-6.2 0-11.5-4.1-13.4-9.9l-7.9 6.1C6.6 42.6 14.6 48 24 48z" />
            </svg>
            使用 Google 帳號登入
          </button>
        )}

        {methods?.password && (
          <form onSubmit={submit} className="space-y-3">
            {methods.google && <p className="text-xs text-slate-500 text-center">或使用密碼</p>}
            <input
              type="password"
              autoFocus={!methods.google}
              autoComplete="current-password"
              placeholder="密碼"
              value={password}
              onChange={e => setPassword(e.target.value)}
              className={inputClass}
            />
            <button
              type="submit"
              disabled={busy || !password}
              className="w-full text-sm px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 text-white transition-colors disabled:opacity-50"
            >
              {busy ? '登入中...' : '登入'}
            </button>
          </form>
        )}

        {methods && !methods.google && !methods.password && (
          <p className="text-sm text-slate-400">伺服器尚未設定登入方式。</p>
        )}
        {!methods && !error && <p className="text-sm text-slate-500">載入中...</p>}
        {error && <p className="text-sm text-red-400">{error}</p>}
      </div>
    </div>
  );
}
