import { app, BrowserWindow, dialog, nativeTheme } from 'electron';
import path from 'path';
import { initDatabase } from './database/index';
import { registerHandlers } from './ipc/handlers';
import { TwQuoteProvider } from '../server/providers/twQuoteProvider.ts';
import { PriceService } from '../server/services/prices.ts';
import { MarketService } from '../server/services/market.ts';
import { RiskService } from '../server/services/risk.ts';

declare const MAIN_WINDOW_VITE_DEV_SERVER_URL: string;
declare const MAIN_WINDOW_VITE_NAME: string;

// Fix GPU process crash on some macOS configurations
app.commandLine.appendSwitch('disable-gpu-sandbox');
app.commandLine.appendSwitch('no-sandbox');

process.on('uncaughtException', (err) => {
  console.error('[Main] uncaughtException:', err);
  dialog.showErrorBox('啟動錯誤', err.stack ?? err.message);
});

function createWindow(): void {
  const win = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 900,
    minHeight: 600,
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 12, y: 16 },
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#0b0b1a' : '#eef1f8', // 首次繪製前的底色，跟玻璃主題的 canvas 一致
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  win.once('ready-to-show', () => {
    win.show();
    console.log('[Main] Window ready-to-show');
  });

  win.webContents.on('did-fail-load', (_e, code, desc) => {
    console.error('[Main] did-fail-load:', code, desc);
  });

  win.webContents.on('render-process-gone', (_e, details) => {
    console.error('[Main] render-process-gone:', details);
  });


  console.log('[Main] Loading URL:', MAIN_WINDOW_VITE_DEV_SERVER_URL ?? 'file');

  if (MAIN_WINDOW_VITE_DEV_SERVER_URL) {
    win.loadURL(MAIN_WINDOW_VITE_DEV_SERVER_URL);
    win.webContents.openDevTools();
  } else {
    win.loadFile(
      path.join(__dirname, `../renderer/${MAIN_WINDOW_VITE_NAME}/index.html`)
    );
  }
}

app.whenReady().then(async () => {
  try {
    console.log('[Main] Initializing database...');
    const db = await initDatabase();
    console.log('[Main] Database initialized');
    const provider = new TwQuoteProvider();
    const priceService = new PriceService(db, provider);
    registerHandlers(priceService, new MarketService(provider), new RiskService(provider));
    console.log('[Main] Handlers registered');
    createWindow();
  } catch (err) {
    console.error('[Main] startup error:', err);
    dialog.showErrorBox('啟動失敗', String(err));
  }
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) createWindow();
});
