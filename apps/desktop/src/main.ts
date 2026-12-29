/**
 * PinoBot Electron 桌面端主进程入口。
 */

import * as path from 'node:path';
import { PinoDesktopController, type ElectronRuntimeBindings } from './desktop-shell';

let electron: any;
try {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  electron = require('electron');
} catch {
  console.error('[PinoBot Desktop] 未检测到 Electron 运行时。请先安装 electron 后使用 `npx electron dist/main.js` 启动，或使用 `@pinobot/server` 无头模式。');
  process.exit(1);
}

const { app, BrowserWindow, Menu, Tray, nativeImage } = electron;

const bindings: ElectronRuntimeBindings = {
  getUserDataPath: () => app.getPath('userData'),
  requestSingleInstanceLock: () => app.requestSingleInstanceLock(),
  onSecondInstance: (listener) => app.on('second-instance', listener),
  createBrowserWindow: (opts) => {
    const win = new BrowserWindow({
      width: opts.width,
      height: opts.height,
      title: opts.title,
      webPreferences: {
        preload: opts.preloadPath,
        contextIsolation: opts.contextIsolation,
        nodeIntegration: opts.nodeIntegration,
        sandbox: opts.sandbox,
      },
    });
    return win;
  },
  createTray: (tooltip) => {
    const tray = new Tray(nativeImage.createEmpty());
    tray.setToolTip(tooltip);
    return {
      setToolTip: (t) => tray.setToolTip(t),
      setContextMenu: (items) => tray.setContextMenu(Menu.buildFromTemplate(items)),
      on: (ev, fn) => tray.on(ev, fn),
      destroy: () => tray.destroy(),
    };
  },
  setLoginItemEnabled: (enabled) => app.setLoginItemSettings({ openAtLogin: enabled }),
  getLoginItemEnabled: () => Boolean(app.getLoginItemSettings().openAtLogin),
  quit: () => app.quit(),
};

const controller = new PinoDesktopController({
  bindings,
  version: '0.4.0',
  preloadPath: path.join(__dirname, 'preload.js'),
});

app.whenReady().then(() => controller.start());
app.on('window-all-closed', () => {
  // 托盘常驻模式，不自动退出
});
app.on('before-quit', () => {
  void controller.quit();
});
