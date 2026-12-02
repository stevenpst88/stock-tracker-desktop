// 手機版底部導覽列（md 以上隱藏，改用左側欄）。常用 4 項＋「更多」。
import { useEffect, useState } from 'react';
import { NavLink, useLocation } from 'react-router-dom';
import clsx from 'clsx';
import { isWeb } from '../api';
import { webAuth } from '../api/httpClient';
import { NAV_LINKS } from './Sidebar';

const PRIMARY = ['/', '/holdings', '/market', '/transactions'];
const SHORT_LABEL: Record<string, string> = { '/transactions': '交易' };

export default function BottomNav() {
  const [moreOpen, setMoreOpen] = useState(false);
  const location = useLocation();
  const primary = NAV_LINKS.filter(l => PRIMARY.includes(l.to));
  const more = NAV_LINKS.filter(l => !PRIMARY.includes(l.to));
  const moreActive = more.some(l => l.to === location.pathname);

  // 換頁就收起「更多」
  useEffect(() => { setMoreOpen(false); }, [location.pathname]);

  const item = 'flex-1 flex flex-col items-center justify-center gap-0.5 py-2 text-[11px] transition-colors';

  return (
    <>
      {moreOpen && (
        <div className="desk:hidden fixed inset-0 z-40 bg-[var(--scrim)]" onClick={() => setMoreOpen(false)}>
          <div
            className="absolute inset-x-3 bottom-[calc(5.25rem+env(safe-area-inset-bottom))] glass-strong rounded-3xl p-3 space-y-1"
            onClick={e => e.stopPropagation()}
          >
            {more.map(l => (
              <NavLink
                key={l.to}
                to={l.to}
                className={({ isActive }) => clsx('flex items-center gap-3 px-4 py-3 rounded-xl text-sm',
                  isActive ? 'bg-accent text-accent-fg' : 'text-fg-2 active:bg-glass-hover')}
              >
                <span className="text-base w-5 text-center">{l.icon}</span>
                {l.label}
              </NavLink>
            ))}
            {isWeb && (
              <button
                className="w-full flex items-center gap-3 px-4 py-3 rounded-xl text-sm text-fg-2 active:bg-glass-hover"
                onClick={async () => { try { await webAuth.logout(); } finally { window.location.reload(); } }}
              >
                <span className="text-base w-5 text-center">⎋</span>
                登出
              </button>
            )}
          </div>
        </div>
      )}
      <nav className="desk:hidden fixed inset-x-3 bottom-[calc(0.5rem+env(safe-area-inset-bottom))] z-40 glass-strong rounded-3xl">
        <div className="flex h-16">
          {primary.map(l => (
            <NavLink
              key={l.to}
              to={l.to}
              end={l.to === '/'}
              className={({ isActive }) => clsx(item, isActive && !moreOpen ? 'text-accent-text font-medium' : 'text-fg-2')}
            >
              <span className="text-lg leading-none">{l.icon}</span>
              {SHORT_LABEL[l.to] ?? l.label}
            </NavLink>
          ))}
          <button className={clsx(item, moreOpen || moreActive ? 'text-accent-text font-medium' : 'text-fg-2')} onClick={() => setMoreOpen(o => !o)}>
            <span className="text-lg leading-none">⋯</span>
            更多
          </button>
        </div>
      </nav>
    </>
  );
}
