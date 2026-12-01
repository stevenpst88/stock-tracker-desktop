// 網頁版：未登入顯示登入頁；任何 API 回 401 也會切回登入頁。桌面版直接放行。
import { useEffect, useState } from 'react';
import { isWeb } from '../api';
import { UNAUTHORIZED_EVENT, webAuth } from '../api/httpClient';
import Login from '../screens/Login';

type State = 'checking' | 'in' | 'out' | 'error';

export default function AuthGate({ children }: { children: React.ReactNode }) {
  const [state, setState] = useState<State>(isWeb ? 'checking' : 'in');
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!isWeb) return;
    webAuth.check()
      .then(okay => setState(okay ? 'in' : 'out'))
      .catch(e => { setError((e as Error).message); setState('error'); });
    const onUnauthorized = () => setState('out');
    window.addEventListener(UNAUTHORIZED_EVENT, onUnauthorized);
    return () => window.removeEventListener(UNAUTHORIZED_EVENT, onUnauthorized);
  }, []);

  if (state === 'in') return <>{children}</>;
  if (state === 'out') return <Login onSuccess={() => setState('in')} />;
  return (
    <div className="flex items-center justify-center h-screen bg-slate-950 text-slate-400 text-sm">
      {state === 'checking' ? '載入中...' : `無法連線到伺服器：${error}`}
    </div>
  );
}
