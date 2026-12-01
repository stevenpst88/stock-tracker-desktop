import React from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import App from './App';

const root = document.getElementById('root')!;
// 網頁版（非 Electron）正式建置才註冊 service worker：讓手機可「加入主畫面」以 App 方式開啟
if (!(window as { electronAPI?: unknown }).electronAPI && 'serviceWorker' in navigator && import.meta.env.PROD) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(err => console.warn('[sw] 註冊失敗', err));
  });
}

createRoot(root).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
