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
    <aside className="hidden desk:flex w-52 flex-col glass rounded-2xl m-3 mt-1 mr-0 shrink-0">
      <nav className="flex-1 px-2 py-2 space-y-1">
        {NAV_LINKS.map(l => (
          <NavLink
            key={l.to}
            to={l.to}
            end={l.to === '/'}
            className={({ isActive }) =>
              clsx(
                'flex items-center gap-3 px-3 py-2 rounded-xl text-sm transition-colors',
                isActive
                  ? 'bg-accent text-accent-fg font-medium shadow-sm'
                  : 'text-fg-2 hover:bg-glass-hover hover:text-fg'
              )
            }
          >
            <span className="text-base leading-none">{l.icon}</span>
            {l.label}
          </NavLink>
        ))}
      </nav>
      {isWeb && (
        <div className="px-2 py-3 border-t border-line">
          {user && <p className="px-3 pb-1 text-xs text-fg-3 truncate" title={user}>{user}</p>}
          <button
            className="w-full text-left px-3 py-2 rounded-xl text-sm text-fg-2 hover:bg-glass-hover hover:text-fg transition-colors"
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
