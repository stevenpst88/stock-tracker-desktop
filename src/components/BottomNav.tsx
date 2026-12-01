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
        <div className="md:hidden fixed inset-0 z-40 bg-black/50" onClick={() => setMoreOpen(false)}>
          <div
            className="absolute inset-x-0 bottom-[calc(4rem+env(safe-area-inset-bottom))] bg-slate-900 border-t border-slate-800 rounded-t-2xl p-3 space-y-1"
            onClick={e => e.stopPropagation()}
          >
            {more.map(l => (
              <NavLink
                key={l.to}
                to={l.to}
                className={({ isActive }) => clsx('flex items-center gap-3 px-4 py-3 rounded-xl text-sm',
                  isActive ? 'bg-blue-600 text-white' : 'text-slate-300 active:bg-slate-800')}
              >
                <span className="text-base w-5 text-center">{l.icon}</span>
                {l.label}
              </NavLink>
            ))}
            {isWeb && (
              <button
                className="w-full flex items-center gap-3 px-4 py-3 rounded-xl text-sm text-slate-400 active:bg-slate-800"
                onClick={async () => { try { await webAuth.logout(); } finally { window.location.reload(); } }}
              >
                <span className="text-base w-5 text-center">⎋</span>
                登出
              </button>
            )}
          </div>
        </div>
      )}
      <nav className="md:hidden fixed inset-x-0 bottom-0 z-40 bg-slate-900/95 backdrop-blur border-t border-slate-800 pb-[env(safe-area-inset-bottom)]">
        <div className="flex h-16">
          {primary.map(l => (
            <NavLink
              key={l.to}
              to={l.to}
              end={l.to === '/'}
              className={({ isActive }) => clsx(item, isActive && !moreOpen ? 'text-blue-400' : 'text-slate-400')}
            >
              <span className="text-lg leading-none">{l.icon}</span>
              {SHORT_LABEL[l.to] ?? l.label}
            </NavLink>
          ))}
          <button className={clsx(item, moreOpen || moreActive ? 'text-blue-400' : 'text-slate-400')} onClick={() => setMoreOpen(o => !o)}>
            <span className="text-lg leading-none">⋯</span>
            更多
          </button>
        </div>
      </nav>
    </>
  );
}
