// 漲跌顏色（可在設定頁客製化）：預設台股慣例「紅漲綠跌」。
// - CSS 變數 --up / --down（Tailwind 的 text-up、text-down、bg-up/15…）
// - SVG 圖表用 useUpDown() 拿實際色碼
// 存在 DB settings（color_up / color_down），桌面與網頁各自的資料庫各記一份。
import { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { api } from '../api';

export interface UpDown { up: string; down: string }

export const UPDOWN_PRESETS: { key: string; label: string; colors: UpDown }[] = [
  { key: 'tw', label: '紅漲綠跌（台股慣例）', colors: { up: '#f87171', down: '#34d399' } },
  { key: 'us', label: '綠漲紅跌（美股慣例）', colors: { up: '#34d399', down: '#f87171' } },
];
export const DEFAULT_UPDOWN: UpDown = UPDOWN_PRESETS[0].colors;
export const COLOR_UP_KEY = 'color_up';
export const COLOR_DOWN_KEY = 'color_down';

const HEX_RE = /^#[0-9a-fA-F]{6}$/;
export const isHexColor = (v: unknown): v is string => typeof v === 'string' && HEX_RE.test(v);

function applyCss(c: UpDown) {
  const root = document.documentElement.style;
  root.setProperty('--up', c.up);
  root.setProperty('--down', c.down);
}

const Ctx = createContext<{ colors: UpDown; save: (c: UpDown) => Promise<void> }>({
  colors: DEFAULT_UPDOWN,
  save: async () => {},
});

export function UpDownProvider({ children }: { children: React.ReactNode }) {
  const [colors, setColors] = useState<UpDown>(DEFAULT_UPDOWN);

  useEffect(() => {
    applyCss(DEFAULT_UPDOWN);
    let alive = true;
    Promise.all([api.settings.get(COLOR_UP_KEY), api.settings.get(COLOR_DOWN_KEY)])
      .then(([up, down]) => {
        if (!alive) return;
        const c = { up: isHexColor(up) ? up : DEFAULT_UPDOWN.up, down: isHexColor(down) ? down : DEFAULT_UPDOWN.down };
        setColors(c);
        applyCss(c);
      })
      .catch(() => { /* 讀不到就用預設 */ });
    return () => { alive = false; };
  }, []);

  const save = useCallback(async (c: UpDown) => {
    if (!isHexColor(c.up) || !isHexColor(c.down)) throw new Error('顏色格式錯誤');
    setColors(c);
    applyCss(c);
    await api.settings.set(COLOR_UP_KEY, c.up);
    await api.settings.set(COLOR_DOWN_KEY, c.down);
  }, []);

  return <Ctx.Provider value={{ colors, save }}>{children}</Ctx.Provider>;
}

export function useUpDown(): UpDown {
  return useContext(Ctx).colors;
}

export function useUpDownSettings() {
  return useContext(Ctx);
}
