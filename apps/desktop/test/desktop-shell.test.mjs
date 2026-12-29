import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PinoDesktopController } from '../dist/desktop-shell.js';

function createMockBindings(userDataDir, allowLock = true) {
  let loginItem = false;
  let quitCalls = 0;
  let windowShown = 0;
  let windowHidden = 0;
  let closeHandler = null;
  let secondInstanceHandler = null;
  let trayMenu = [];
  let loadedUrl = '';
  let securityOpts = null;

  const bindings = {
    getUserDataPath: () => userDataDir,
    requestSingleInstanceLock: () => allowLock,
    onSecondInstance: (fn) => { secondInstanceHandler = fn; },
    createBrowserWindow: (opts) => {
      securityOpts = opts;
      return {
        loadURL: (u) => { loadedUrl = u; },
        show: () => { windowShown += 1; },
        focus: () => {},
        hide: () => { windowHidden += 1; },
        isMinimized: () => false,
        restore: () => {},
        destroy: () => {},
        on: (ev, fn) => { if (ev === 'close') closeHandler = fn; },
      };
    },
    createTray: () => ({
      setToolTip: () => {},
      setContextMenu: (items) => { trayMenu = items; },
      on: () => {},
      destroy: () => {},
    }),
    setLoginItemEnabled: (v) => { loginItem = v; },
    getLoginItemEnabled: () => loginItem,
    quit: () => { quitCalls += 1; },
  };

  return {
    bindings,
    getState: () => ({ loginItem, quitCalls, windowShown, windowHidden, loadedUrl, securityOpts, trayMenu }),
    triggerClose: () => {
      let prevented = false;
      closeHandler?.({ preventDefault: () => { prevented = true; } });
      return prevented;
    },
    triggerSecondInstance: () => secondInstanceHandler?.(),
  };
}

test('PinoDesktopController: 单实例锁 + 安全加固 BrowserWindow + 托盘驻留 + 开机自启 + 优雅停机', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pinobot-desk-'));
  try {
    // 1. 次实例自动退出
    const mock2 = createMockBindings(tmp, false);
    const secondCtrl = new PinoDesktopController({ bindings: mock2.bindings });
    const res2 = await secondCtrl.start();
    assert.equal(res2.started, false);
    assert.equal(mock2.getState().quitCalls, 1);

    // 2. 主实例启动并验证内嵌服务可用
    const mock = createMockBindings(tmp, true);
    const ctrl = new PinoDesktopController({ bindings: mock.bindings, version: '0.4.0' });
    const res = await ctrl.start();
    assert.equal(res.started, true);
    assert.ok(res.url.startsWith('http://127.0.0.1:'));
    assert.equal(mock.getState().securityOpts.contextIsolation, true);
    assert.equal(mock.getState().securityOpts.nodeIntegration, false);
    assert.equal(mock.getState().securityOpts.sandbox, true);

    const health = await (await fetch(`${res.url}/api/health`)).json();
    assert.equal(health.ok, true);
    assert.equal(health.version, '0.4.0');

    // 3. 关闭按钮最小化至托盘而不是退出
    const prevented = mock.triggerClose();
    assert.equal(prevented, true);
    assert.equal(mock.getState().windowHidden, 1);

    // 4. 第二次双击唤醒主窗口
    mock.triggerSecondInstance();
    assert.equal(mock.getState().windowShown, 1);

    // 5. 切换开机自启
    const autoItem = mock.getState().trayMenu.find((m) => m.label === '开机自动启动');
    assert.ok(autoItem);
    autoItem.click();
    assert.equal(mock.getState().loginItem, true);

    // 6. 彻底退出并确认数据目录隔离创建
    await ctrl.quit();
    assert.equal(mock.getState().quitCalls, 1);
    assert.equal(fs.existsSync(path.join(tmp, 'data', 'pinobot.sqlite')), true);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
