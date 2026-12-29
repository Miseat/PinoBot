/**
 * PinoBot 零外部依赖单页 WebUI 管理台（v0.5.0 · 方案 1：四区标准运维版 12 页）。
 * 模块拆分为 ui/styles.ts、ui/sections.ts、ui/client-script.ts，汇总为单 HTML 输出。
 */

import { buildClientScript } from './ui/client-script';
import { WEBUI_SECTIONS_HTML, WEBUI_SIDEBAR_HTML, WEBUI_WIZARD_HTML } from './ui/sections';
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
<header>
  <div class="brand">
    <span>PinoBot</span>
    <span class="badge">v${version}</span>
    <span id="modeBadge" class="badge demo">离线演练</span>
  </div>
  <div class="header-right">
    <button class="btn sm" onclick="openWizard()">新手 3 分钟向导</button>
    <input id="adminTokenInput" class="token-input" type="password" placeholder="管理密令（可选）" />
    <button class="btn sm" onclick="saveTokenAndRefresh()">验证连接</button>
  </div>
</header>

<div class="layout">
  ${WEBUI_SIDEBAR_HTML}
  <main>
    ${WEBUI_SECTIONS_HTML}
  </main>
</div>

${WEBUI_WIZARD_HTML}

<script>${buildClientScript(version)}</script>
</body>
</html>`;
}
