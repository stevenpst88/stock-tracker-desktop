// 外觀主題：自動（跟隨系統）／淺色／深色。
// - 偏好存 localStorage（同步讀取，避免首次繪製閃白）；index.html 的 inline script 會先套一次。
// - 解析後的主題寫在 <html data-theme="light|dark">，CSS 只認這個屬性（見 index.css）。
import { createContext, useCallback, useContext, useEffect, useState } from 'react';

export type ThemeMode = 'auto' | 'light' | 'dark';
export type ResolvedTheme = 'light' | 'dark';

export const THEME_STORAGE_KEY = 'st-theme';
export const THEME_MODES: { key: ThemeMode; label: string }[] = [
  { key: 'auto', label: '自動' },
  { key: 'light', label: '淺色' },
  { key: 'dark', label: '深色' },
];

const isMode = (v: unknown): v is ThemeMode => v === 'auto' || v === 'light' || v === 'dark';

function readMode(): ThemeMode {
  try {
    const v = localStorage.getItem(THEME_STORAGE_KEY);
    if (isMode(v)) return v;
  } catch { /* 無法讀 localStorage 就用自動 */ }
  return 'auto';
}

const systemDark = () => window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? true;

export function resolveTheme(mode: ThemeMode): ResolvedTheme {
  return mode === 'auto' ? (systemDark() ? 'dark' : 'light') : mode;
}

function applyTheme(theme: ResolvedTheme) {
  const root = document.documentElement;
  root.setAttribute('data-theme', theme);
  // 讓手機狀態列／瀏覽器工具列顏色跟著主題
  const bg = getComputedStyle(root).getPropertyValue('--theme-color').trim();
  if (bg) document.querySelector('meta[name="theme-color"]')?.setAttribute('content', bg);
}

const Ctx = createContext<{ mode: ThemeMode; theme: ResolvedTheme; setMode: (m: ThemeMode) => void }>({
  mode: 'auto',
  theme: 'dark',
  setMode: () => {},
});

export function ThemeProvider({ children }: { children: React.ReactNode }) {
  const [mode, setModeState] = useState<ThemeMode>(readMode);
  const [theme, setTheme] = useState<ResolvedTheme>(() => resolveTheme(readMode()));

  useEffect(() => {
    const next = resolveTheme(mode);
    setTheme(next);
    applyTheme(next);
    if (mode !== 'auto') return;
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = () => { const t = resolveTheme('auto'); setTheme(t); applyTheme(t); };
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, [mode]);

  const setMode = useCallback((m: ThemeMode) => {
    try { localStorage.setItem(THEME_STORAGE_KEY, m); } catch { /* 存不了就只在本次有效 */ }
    setModeState(m);
  }, []);

  return <Ctx.Provider value={{ mode, theme, setMode }}>{children}</Ctx.Provider>;
}

export function useTheme() {
  return useContext(Ctx);
}
