import { HashRouter, Routes, Route, Navigate } from 'react-router-dom';
import Sidebar from './components/Sidebar';
import BottomNav from './components/BottomNav';
import Dashboard from './screens/Dashboard';
import Holdings from './screens/Holdings';
import Transactions from './screens/Transactions';
import Analysis from './screens/Analysis';
import Radar from './screens/Radar';
import Rules from './screens/Rules';
import Settings from './screens/Settings';
import Market from './screens/Market';
import AuthGate from './components/AuthGate';
import DesktopOnly from './components/DesktopOnly';
import { isWeb } from './api';
import { UpDownProvider } from './theme/UpDownColors';
import { ThemeProvider } from './theme/ThemeProvider';

export default function App() {
  return (
    <ThemeProvider>
    <AuthGate>
    <UpDownProvider>
    <HashRouter>
      {/* h-dvh：手機瀏覽器網址列伸縮時高度正確；pt-safe：iPhone 瀏海／狀態列 */}
      <div className="flex flex-col h-dvh text-fg overflow-hidden pt-[env(safe-area-inset-top)]">

        {/* ── 全寬 Title Bar（三指拖動在此生效）；網頁版手機上隱藏，省空間 ── */}
        <div
          className={`h-11 shrink-0 items-center ${isWeb ? 'hidden desk:flex' : 'flex'}`}
          style={{ WebkitAppRegion: 'drag' } as React.CSSProperties}
        >
          {/* 桌面版左側留 80px 給紅黃綠按鈕 */}
          <span
            className={`${isWeb ? 'pl-5' : 'pl-20'} text-xs font-semibold text-fg-3 tracking-widest uppercase select-none`}
          >
            Stock Tracker
          </span>
        </div>

        {/* ── 主要內容區 ── */}
        <div className="flex flex-1 overflow-hidden">
          <Sidebar />
          {/* 手機：底部導覽列佔的高度（含 iPhone 底部安全區）要留白 */}
          <main className="flex-1 overflow-y-auto pb-[calc(5.5rem+env(safe-area-inset-bottom))] desk:pb-0">
            <div className="max-w-3xl mx-auto desk:max-w-none">
            <Routes>
              <Route path="/" element={<Dashboard />} />
              <Route path="/holdings" element={<Holdings />} />
              <Route path="/market" element={<Market />} />
              <Route path="/transactions" element={<Transactions />} />
              <Route path="/analysis" element={<Analysis />} />
              <Route path="/radar" element={isWeb ? <DesktopOnly feature="雷達" /> : <Radar />} />
              <Route path="/rules" element={<Rules />} />
              <Route path="/settings" element={<Settings />} />
              <Route path="*" element={<Navigate to="/" replace />} />
            </Routes>
            </div>
          </main>
        </div>
        <BottomNav />

      </div>
    </HashRouter>
    </UpDownProvider>
    </AuthGate>
    </ThemeProvider>
  );
}
