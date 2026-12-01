// 桌面版用 preload 注入的 window.electronAPI；網頁版（沒有 electronAPI）改走 HTTP。
import type { ElectronAPI } from '../../electron/preload';
import { httpClient } from './httpClient';

// window.electronAPI 在網頁版不存在（型別宣告成必有，這裡用可選讀取）
const injected = (window as { electronAPI?: ElectronAPI }).electronAPI;

export const isWeb = !injected;
export const api: ElectronAPI = injected ?? httpClient;
