import { NavLink } from 'react-router-dom';
import clsx from 'clsx';
import { isWeb } from '../api';
import { useEffect, useState } from 'react';
import { webAuth } from '../api/httpClient';

export const NAV_LINKS = [
  { to: '/',             label: '總覽',     icon: '◈' },
  { to: '/holdings',    label: '持倉',     icon: '⊞' },
  { to: '/market',      label: '行情',     icon: '↗' },
  { to: '/transactions',label: '交易紀錄', icon: '≡' },
  { to: '/analysis',    label: '分析',     icon: '◉' },
  // 雷達（含 AI 分析）網頁版第一版不提供
  ...(isWeb ? [] : [{ to: '/radar', label: '雷達', icon: '⊕' }]),
  { to: '/rules',       label: '規則檢查', icon: '☑' },
  { to: '/settings',    label: '設定',     icon: '⚙' },
];

export default function Sidebar() {
  const [user, setUser] = useState<string | null>(null);
  useEffect(() => {
    if (isWeb) webAuth.me().then(m => setUser(m.user)).catch(() => {});
  }, []);
  return (
    <aside className="hidden md:flex w-52 flex-col bg-slate-900 border-r border-slate-800 shrink-0">
      <nav className="flex-1 px-2 py-2 space-y-1">
        {NAV_LINKS.map(l => (
          <NavLink
            key={l.to}
            to={l.to}
            end={l.to === '/'}
            className={({ isActive }) =>
              clsx(
                'flex items-center gap-3 px-3 py-2 rounded-lg text-sm transition-colors',
                isActive
                  ? 'bg-blue-600 text-white font-medium'
                  : 'text-slate-400 hover:bg-slate-800 hover:text-slate-100'
              )
            }
          >
            <span className="text-base leading-none">{l.icon}</span>
            {l.label}
          </NavLink>
        ))}
      </nav>
      {isWeb && (
        <div className="px-2 py-3 border-t border-slate-800">
          {user && <p className="px-3 pb-1 text-xs text-slate-500 truncate" title={user}>{user}</p>}
          <button
            className="w-full text-left px-3 py-2 rounded-lg text-sm text-slate-400 hover:bg-slate-800 hover:text-slate-100 transition-colors"
            onClick={async () => {
              try { await webAuth.logout(); } finally { window.location.reload(); }
            }}
          >
            登出
          </button>
        </div>
      )}
    </aside>
  );
}
