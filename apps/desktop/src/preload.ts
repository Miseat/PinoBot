/**
 * Electron Preload 安全桥（contextIsolation: true, nodeIntegration: false）。
 */

try {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { contextBridge } = require('electron');
  contextBridge.exposeInMainWorld('pinobotDesktop', {
    platform: process.platform,
    version: '0.4.0',
  });
} catch {
  // 非 Electron 环境忽略
}
