/**
 * PinoBot 零外部依赖单页 WebUI 管理台（v0.5.0 · 风格 C：木偶暖木工坊 · 四区 12 页）。
 * 模块拆分为 ui/styles.ts、ui/sections.ts、ui/client-script.ts，汇总为单 HTML 输出。
 */

import { buildClientScript } from './ui/client-script';
import { WEBUI_SECTIONS_HTML, WEBUI_WIZARD_HTML, buildSidebarHtml } from './ui/sections';
import { WEBUI_STYLES } from './ui/styles';

export function renderWebUiHtml(version: string): string {
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>PinoBot 管理控制台</title>
<style>${WEBUI_STYLES}</style>
</head>
<body>
<div class="app">
  ${buildSidebarHtml(version)}
  <div class="main-wrap">
    <header class="topbar">
      <div class="crumb">
        <span class="muted">PinoBot</span>
        <span class="muted">/</span>
        <strong id="crumbTitle">总览</strong>
      </div>
      <div class="header-right">
        <span id="modeBadge" class="badge demo"><span class="mode-dot"></span>离线演练</span>
        <button class="btn sm" onclick="openWizard()">新手 3 分钟向导</button>
        <input id="adminTokenInput" class="token-input" type="password" placeholder="管理密令（可选）" />
        <button class="btn sm" onclick="saveTokenAndRefresh()">验证连接</button>
      </div>
    </header>
    <main>
      <div id="authBanner" class="auth-banner" style="display:none;">
        <div>
          <strong>需要管理密令才能读取配置：</strong>
          <span id="authBannerText">当前控制台已启用访问鉴权（adminToken）。请在右上角输入管理密令并点击「验证连接」。</span>
        </div>
        <button class="btn primary sm" onclick="focusTokenInput()">去输入密令</button>
      </div>
      ${WEBUI_SECTIONS_HTML}
    </main>
  </div>
</div>

${WEBUI_WIZARD_HTML}

<script>${buildClientScript(version)}</script>
</body>
</html>`;
}
