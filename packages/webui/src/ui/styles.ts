/**
 * PinoBot WebUI 内联样式（风格 C：木偶暖木工坊 · 零外部 CDN 依赖）。
 */

export const WEBUI_STYLES = `
  :root {
    --bg: #f7f3ec;
    --panel: #fffdf9;
    --panel-subtle: #faf6ef;
    --topbar-bg: rgba(255, 253, 249, 0.88);
    --sidebar-bg: #231b15;
    --sidebar-border: rgba(239, 231, 221, 0.09);
    --sidebar-text: #dfd5c8;
    --sidebar-muted: #9a8b7a;
    --sidebar-hover: rgba(239, 231, 221, 0.07);
    --sidebar-active-bg: linear-gradient(90deg, rgba(217, 130, 54, 0.28), rgba(217, 130, 54, 0.07));
    --sidebar-active-text: #fff9f0;
    --sidebar-active-bar: #d98236;
    --sidebar-icon-active: #f0ad6b;
    --brand-bg: linear-gradient(135deg, #d98236, #b45a1c);
    --brand-shadow: 0 6px 18px rgba(194, 106, 39, 0.36);
    --border: #e8e0d5;
    --border-strong: #d8ccbc;
    --text: #2b2119;
    --text-2: #4a3c30;
    --muted: #827262;
    --primary: #c26a27;
    --primary-hover: #a8581d;
    --primary-soft: #f9ecdf;
    --primary-soft-ink: #9d5018;
    --accent: #1e876d;
    --ok: #1e876d;
    --ok-soft: #e6f5f0;
    --ok-ink: #166c57;
    --warn: #c77b1a;
    --warn-soft: #fcf3e3;
    --warn-ink: #995c0f;
    --danger: #b8423a;
    --danger-soft: #faeae8;
    --danger-ink: #95302a;
    --shadow-sm: 0 1px 2px rgba(43, 33, 25, 0.05);
    --shadow: 0 8px 26px rgba(43, 33, 25, 0.06);
    --radius: 14px;
    --radius-sm: 9px;
  }
  * { box-sizing: border-box; }
  html, body { margin: 0; height: 100%; }
  body {
    font-family: "Segoe UI Variable Text", "Segoe UI", "PingFang SC", "HarmonyOS Sans SC", "Microsoft YaHei UI", "Microsoft YaHei", system-ui, sans-serif;
    background: var(--bg);
    color: var(--text);
    -webkit-font-smoothing: antialiased;
    overflow: hidden;
  }
  svg.ico {
    width: 16px; height: 16px; fill: none; stroke: currentColor;
    stroke-width: 1.75; stroke-linecap: round; stroke-linejoin: round; flex-shrink: 0;
  }
  ::-webkit-scrollbar { width: 8px; height: 8px; }
  ::-webkit-scrollbar-track { background: transparent; }
  ::-webkit-scrollbar-thumb { background: rgba(130, 114, 98, 0.28); border-radius: 999px; }
  ::-webkit-scrollbar-thumb:hover { background: rgba(130, 114, 98, 0.45); }

  /* 整体骨架：左深胡桃木侧栏 + 右暖亚麻主区 */
  .app { display: grid; grid-template-columns: 236px minmax(0, 1fr); height: 100vh; overflow: hidden; }
  .sidebar {
    background: var(--sidebar-bg); color: var(--sidebar-text);
    border-right: 1px solid var(--sidebar-border);
    display: flex; flex-direction: column; padding: 18px 12px 14px;
    min-height: 0; overflow: hidden;
  }
  .brand { display: flex; align-items: center; gap: 11px; padding: 2px 8px 18px; }
  .brand-mark {
    width: 36px; height: 36px; border-radius: 10px; background: var(--brand-bg);
    color: #fff; display: grid; place-items: center; box-shadow: var(--brand-shadow); flex-shrink: 0;
  }
  .brand-text { display: flex; flex-direction: column; line-height: 1.15; }
  .brand-text strong { font-size: 15.5px; font-weight: 700; color: var(--sidebar-active-text); letter-spacing: .01em; }
  .brand-text span { font-size: 10px; color: var(--sidebar-muted); letter-spacing: .09em; margin-top: 2px; }

  nav {
    flex: 1; min-height: 0; overflow-y: auto; padding-right: 2px;
    display: flex; flex-direction: column; gap: 2px;
  }
  .nav-group {
    font-size: 10.5px; font-weight: 600; color: var(--sidebar-muted); letter-spacing: .08em;
    padding: 12px 10px 4px; text-transform: uppercase; user-select: none;
  }
  .nav-group:first-child { padding-top: 2px; }
  nav button {
    border: 0; background: transparent; text-align: left; padding: 8px 10px; border-radius: 8px;
    font-size: 13px; font-weight: 500; color: var(--sidebar-text); cursor: pointer;
    display: flex; align-items: center; gap: 10px; width: 100%;
    transition: background .15s ease, color .15s ease;
  }
  nav button span.nav-label { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  nav button:hover { background: var(--sidebar-hover); color: var(--sidebar-active-text); }
  nav button.active {
    background: var(--sidebar-active-bg); color: var(--sidebar-active-text); font-weight: 600;
    box-shadow: inset 2.5px 0 0 var(--sidebar-active-bar);
  }
  nav button.active svg.ico { color: var(--sidebar-icon-active); }

  .sidebar-footer {
    margin-top: 10px; padding: 12px 8px 2px; border-top: 1px solid var(--sidebar-border);
    font-size: 11.5px; color: var(--sidebar-muted); display: flex; flex-direction: column; gap: 3px;
  }
  .sys-line { display: flex; align-items: center; gap: 7px; color: var(--sidebar-text); font-weight: 500; }
  .pulse {
    width: 7px; height: 7px; border-radius: 50%; background: #26a887;
    box-shadow: 0 0 0 3px rgba(38, 168, 135, 0.22); display: inline-block; flex-shrink: 0;
  }

  /* 右侧主区与毛玻璃顶栏 */
  .main-wrap { display: flex; flex-direction: column; min-width: 0; min-height: 0; background: var(--bg); }
  header.topbar {
    min-height: 58px; flex-shrink: 0; background: var(--topbar-bg); border-bottom: 1px solid var(--border);
    backdrop-filter: blur(10px); padding: 8px 20px;
    display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap;
  }
  .crumb { display: flex; align-items: center; gap: 8px; font-size: 13px; min-width: 0; }
  .crumb .muted { color: var(--muted); }
  .crumb strong { font-weight: 600; color: var(--text); white-space: nowrap; }
  .header-right { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; justify-content: flex-end; min-width: 0; }
  .token-input {
    border: 1px solid var(--border); border-radius: var(--radius-sm); padding: 5px 10px;
    font-size: 12px; width: 140px; max-width: 100%; background: var(--panel); color: var(--text);
  }

  main { flex: 1; overflow-y: auto; padding: 24px 26px 32px; min-width: 0; }
  .tab { display: none; max-width: 1220px; margin: 0 auto; animation: pinoFade .18s ease; }
  .tab.active { display: block; }
  @keyframes pinoFade { from { opacity: 0.35; transform: translateY(4px); } to { opacity: 1; transform: none; } }

  /* 徽章与状态灯 */
  .badge {
    display: inline-flex; align-items: center; gap: 5px; padding: 2px 8px; border-radius: 999px;
    font-size: 11.5px; font-weight: 600; background: #efe9e0; color: var(--text-2);
    white-space: nowrap;
  }
  .badge.demo { background: var(--warn-soft); color: var(--warn-ink); }
  .badge.live { background: var(--ok-soft); color: var(--ok-ink); }
  .badge.pending { background: var(--danger-soft); color: var(--danger-ink); }
  .badge.warn { background: var(--warn-soft); color: var(--warn-ink); }
  .badge.info { background: var(--primary-soft); color: var(--primary-soft-ink); }
  .mode-dot { width: 6px; height: 6px; border-radius: 50%; background: currentColor; display: inline-block; }

  /* 卡片与栅格 */
  .card {
    background: var(--panel); border: 1px solid var(--border); border-radius: var(--radius);
    padding: 18px 20px; margin-bottom: 16px; box-shadow: var(--shadow);
  }
  .card h2 { margin: 0 0 10px 0; font-size: 15.5px; font-weight: 600; color: var(--text); letter-spacing: -0.01em; }
  .card h3 { margin: 12px 0 8px 0; font-size: 14px; font-weight: 600; color: var(--text-2); }
  .section-banner {
    display: flex; align-items: center; justify-content: space-between; gap: 10px;
    padding: 10px 14px; border-radius: 10px; margin: 6px 0 12px; font-size: 12.5px;
    border: 1px solid var(--border); background: var(--panel-subtle);
  }
  .section-banner.official {
    background: var(--ok-soft); border-color: rgba(30, 135, 109, 0.24); color: var(--ok-ink);
  }
  .section-banner.bridge {
    background: var(--primary-soft); border-color: rgba(194, 106, 39, 0.26); color: var(--primary-soft-ink);
  }
  .muted { color: var(--muted); font-size: 12.5px; }

  /* 按钮与表单控件 */
  .btn {
    border: 1px solid var(--border); background: var(--panel); color: var(--text-2);
    padding: 7px 14px; border-radius: var(--radius-sm); font-size: 13px; cursor: pointer;
    font-weight: 500; box-shadow: var(--shadow-sm); transition: background .15s ease, border-color .15s ease;
    display: inline-flex; align-items: center; justify-content: center; gap: 6px;
  }
  .btn:hover { background: var(--panel-subtle); border-color: var(--border-strong); }
  .btn.primary { background: var(--primary); border-color: var(--primary); color: #fff; }
  .btn.primary:hover { background: var(--primary-hover); border-color: var(--primary-hover); }
  .btn.danger { background: var(--danger); border-color: var(--danger); color: #fff; }
  .btn.danger:hover { background: #9f362f; }
  .btn.ok { background: var(--ok); border-color: var(--ok); color: #fff; }
  .btn.ok:hover { background: #166c57; }
  .btn.sm { padding: 4px 10px; font-size: 12px; }

  input, select, textarea {
    border: 1px solid var(--border); border-radius: var(--radius-sm); padding: 7px 10px;
    font-size: 13px; font-family: inherit; color: var(--text); background: var(--panel);
    outline: none; transition: border-color .15s ease, box-shadow .15s ease;
  }
  input:focus, select:focus, textarea:focus {
    border-color: var(--primary); box-shadow: 0 0 0 3px var(--primary-soft);
  }
  input[type="checkbox"] { accent-color: var(--primary); width: 15px; height: 15px; vertical-align: middle; }
  textarea { resize: vertical; }

  .row { display: flex; gap: 10px; align-items: center; flex-wrap: wrap; }
  .grid-2 { display: grid; grid-template-columns: 1fr 1fr; gap: 14px; }
  .grid-3 { display: grid; grid-template-columns: repeat(3, 1fr); gap: 12px; }
  .grid-4 { display: grid; grid-template-columns: repeat(4, 1fr); gap: 14px; margin-bottom: 16px; }
  @media (max-width: 1080px) { .grid-4 { grid-template-columns: repeat(2, 1fr); } .grid-3 { grid-template-columns: 1fr; } }
  @media (max-width: 820px) {
    .app { grid-template-columns: 184px minmax(0, 1fr); }
    .grid-2 { grid-template-columns: 1fr; }
    .token-input { width: 110px; }
  }

  /* KPI 指标卡 */
  .kpi {
    background: var(--panel); border: 1px solid var(--border); border-radius: var(--radius);
    padding: 16px 18px; box-shadow: var(--shadow); position: relative; overflow: hidden;
  }
  .kpi::before {
    content: ""; position: absolute; top: 0; left: 0; right: 0; height: 3px;
    background: var(--kpi-bar, var(--primary)); opacity: 0.85;
  }
  .kpi-label { font-size: 12px; color: var(--muted); font-weight: 500; display: flex; justify-content: space-between; align-items: center; }
  .kpi-value {
    font-size: 27px; font-weight: 700; margin: 8px 0 4px; color: var(--text);
    letter-spacing: -0.025em; font-variant-numeric: tabular-nums; line-height: 1.15;
  }
  .kpi-sub { font-size: 12px; color: var(--muted); font-variant-numeric: tabular-nums; }

  .field { display: flex; flex-direction: column; gap: 4px; margin-bottom: 10px; }
  .field label { font-size: 12px; font-weight: 600; color: var(--text-2); }

  /* 子 Tab（文件沙箱） */
  .subtabs { display: flex; gap: 6px; margin-bottom: 14px; border-bottom: 1px solid var(--border); padding-bottom: 10px; }
  .subtabs button {
    border: 1px solid var(--border); background: var(--panel); color: var(--text-2);
    padding: 6px 14px; border-radius: var(--radius-sm); font-size: 13px; cursor: pointer; font-weight: 500;
    transition: .15s ease;
  }
  .subtabs button:hover { background: var(--panel-subtle); border-color: var(--border-strong); }
  .subtabs button.active { background: var(--primary); border-color: var(--primary); color: #fff; }
  .subtab { display: none; }
  .subtab.active { display: block; }

  /* 对话与审批 */
  .chat-box { display: flex; flex-direction: column; height: calc(100vh - 114px); }
  .chat-messages {
    flex: 1; overflow-y: auto; padding: 18px; background: var(--panel);
    border: 1px solid var(--border); border-radius: var(--radius); margin-bottom: 12px;
    box-shadow: var(--shadow); display: flex; flex-direction: column; gap: 12px;
  }
  .msg { max-width: 78%; padding: 10px 14px; border-radius: 14px; white-space: pre-wrap; word-break: break-word; line-height: 1.55; font-size: 13.5px; }
  .msg.user { align-self: flex-end; background: var(--primary); color: #fff; border-bottom-right-radius: 4px; }
  .msg.bot { align-self: flex-start; background: #f3ede3; color: var(--text); border-bottom-left-radius: 4px; }
  .msg.sys { align-self: center; background: var(--warn-soft); color: var(--warn-ink); border: 1px solid rgba(199, 123, 26, 0.28); font-size: 12px; border-radius: 10px; }
  .ticket-card {
    align-self: flex-start; width: min(560px, 95%);
    border: 1px solid rgba(194, 106, 39, 0.35); background: var(--warn-soft);
    border-radius: 12px; padding: 14px 16px;
  }
  .ticket-card pre {
    background: rgba(255, 253, 249, 0.8); border: 1px solid rgba(194, 106, 39, 0.2);
    border-radius: 8px; padding: 8px 10px; font-size: 12px; overflow-x: auto; margin: 8px 0;
  }

  /* 表格 */
  table { width: 100%; border-collapse: collapse; font-size: 13px; font-variant-numeric: tabular-nums; }
  th, td { text-align: left; padding: 10px 12px; border-bottom: 1px solid var(--border); vertical-align: middle; }
  th { font-size: 12px; color: var(--muted); font-weight: 600; background: var(--panel-subtle); }
  tbody tr:hover { background: var(--panel-subtle); }
  tr:last-child td { border-bottom: 0; }
  .mono { font-family: ui-monospace, "Cascadia Code", SFMono-Regular, Menlo, Consolas, monospace; font-size: 12px; }

  /* Trace 回放 */
  .trace-split { display: grid; grid-template-columns: 320px 1fr; gap: 16px; }
  @media (max-width: 960px) { .trace-split { grid-template-columns: 1fr; } }
  .run-item {
    border: 1px solid var(--border); border-radius: 10px; padding: 10px 12px;
    margin-bottom: 8px; cursor: pointer; background: var(--panel); transition: .15s ease;
  }
  .run-item:hover, .run-item.selected { border-color: var(--primary); background: var(--primary-soft); }
  .step-item {
    border-left: 3px solid var(--primary); padding: 9px 13px; margin-bottom: 10px;
    background: var(--panel-subtle); border-radius: 0 10px 10px 0;
  }

  .chart-svg { width: 100%; height: 210px; display: block; }

  /* 实时日志终端（深胡桃木暗色风格呼应侧栏） */
  .log-box {
    background: #1c1510; color: #efe7dd; border-radius: 10px; padding: 12px 14px;
    font-family: ui-monospace, "Cascadia Code", SFMono-Regular, Menlo, Consolas, monospace;
    font-size: 12px; max-height: calc(100vh - 260px); overflow-y: auto; line-height: 1.6;
  }
  .log-line { display: flex; gap: 8px; border-bottom: 1px solid rgba(239, 231, 221, 0.08); padding: 2px 0; word-break: break-all; }
  .log-ts { color: #9a8b7a; flex-shrink: 0; }
  .log-lvl { font-weight: 700; width: 46px; flex-shrink: 0; }
  .log-lvl.info { color: #4ec9a7; }
  .log-lvl.warn { color: #f0ad6b; }
  .log-lvl.error { color: #f08078; }
  .log-scope { color: #d9a773; flex-shrink: 0; }

  /* 通道状态胶囊 */
  .ch-pill {
    display: inline-flex; align-items: center; gap: 7px; padding: 6px 13px; border-radius: 999px;
    border: 1px solid var(--border); background: var(--panel-subtle); font-size: 12.5px;
  }
  .dot { width: 8px; height: 8px; border-radius: 50%; background: #b5a797; display: inline-block; }
  .dot.on { background: var(--ok); box-shadow: 0 0 0 3px rgba(30, 135, 109, 0.18); }
  .dot.err { background: var(--danger); box-shadow: 0 0 0 3px rgba(184, 66, 58, 0.18); }

  /* 弹窗与市场卡片 */
  .modal-backdrop {
    position: fixed; inset: 0; background: rgba(35, 27, 21, 0.5); display: none;
    align-items: center; justify-content: center; z-index: 999; padding: 20px; backdrop-filter: blur(2px);
  }
  .modal-backdrop.open { display: flex; }
  .modal {
    background: var(--panel); border: 1px solid var(--border); border-radius: 16px;
    max-width: 700px; width: 100%; padding: 22px 24px; max-height: 88vh; overflow-y: auto;
    box-shadow: 0 20px 50px rgba(35, 27, 21, 0.24);
  }
  .wizard-step {
    border: 1px solid var(--border); border-radius: 10px; padding: 12px 14px;
    margin-bottom: 10px; background: var(--panel-subtle);
  }
  .market-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(290px, 1fr)); gap: 14px; }
  .market-item {
    border: 1px solid var(--border); border-radius: var(--radius); padding: 16px;
    background: var(--panel); box-shadow: var(--shadow);
  }
  .perm-tag {
    display: inline-block; padding: 2px 7px; margin: 2px 4px 2px 0; border-radius: 6px;
    background: var(--primary-soft); color: var(--primary-soft-ink); font-size: 11px; font-weight: 500;
  }
  .auth-banner {
    display: flex; align-items: center; justify-content: space-between; gap: 12px;
    margin-bottom: 16px; padding: 12px 16px; border-radius: var(--radius);
    background: #fff3e3; border: 1px solid #e0a86b; color: #5c3415; font-size: 13px;
  }
  .token-input.needs-auth {
    border-color: #c26a27 !important; box-shadow: 0 0 0 3px rgba(194, 106, 39, 0.22);
  }
  /* 对话与审批左侧多会话分栏 */
  .chat-layout { display: grid; grid-template-columns: 248px minmax(0, 1fr); gap: 14px; height: calc(100vh - 122px); min-height: 460px; }
  .chat-sidebar {
    background: var(--panel); border: 1px solid var(--border); border-radius: var(--radius);
    display: flex; flex-direction: column; overflow: hidden; box-shadow: var(--shadow);
  }
  .chat-sidebar-head { padding: 10px 12px; border-bottom: 1px solid var(--border); display: flex; gap: 8px; align-items: center; justify-content: space-between; }
  .chat-session-list { flex: 1; overflow-y: auto; padding: 8px; display: flex; flex-direction: column; gap: 4px; }
  .chat-sess-item {
    border: 1px solid transparent; border-radius: 10px; padding: 8px 10px; cursor: pointer;
    display: flex; flex-direction: column; gap: 3px; background: transparent; transition: all 0.14s ease;
  }
  .chat-sess-item:hover { background: var(--panel-subtle); border-color: var(--border); }
  .chat-sess-item.active { background: var(--primary-soft); border-color: #e4ba8d; }
  .chat-sess-top { display: flex; align-items: center; justify-content: space-between; gap: 6px; }
  .chat-sess-title { font-size: 13px; font-weight: 500; color: var(--ink); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; flex: 1; }
  .chat-sess-ops { display: none; gap: 4px; flex-shrink: 0; }
  .chat-sess-item:hover .chat-sess-ops, .chat-sess-item.active .chat-sess-ops { display: flex; }
  .chat-sess-ops button { border: 0; background: transparent; color: var(--muted); cursor: pointer; font-size: 11px; padding: 1px 4px; border-radius: 4px; }
  .chat-sess-ops button:hover { background: rgba(0,0,0,0.06); color: var(--ink); }
  .chat-sess-meta { font-size: 11px; color: var(--muted); }
  .chat-main { display: flex; flex-direction: column; gap: 10px; min-height: 0; }
  .chat-main .chat-messages { flex: 1; min-height: 0; }
  /* 分群配置弹窗 */
  .modal.modal-lg { max-width: 860px; }
  .modal-tabs { display: flex; gap: 6px; border-bottom: 1px solid var(--border); margin: 12px 0 14px 0; padding-bottom: 8px; flex-wrap: wrap; }
  .modal-tabs button {
    border: 1px solid transparent; background: transparent; color: var(--muted);
    padding: 6px 12px; border-radius: 8px; cursor: pointer; font-size: 13px; font-weight: 500;
  }
  .modal-tabs button.active { background: var(--primary-soft); color: var(--primary-soft-ink); border-color: #e4ba8d; }
  .modal-pane { display: none; }
  .modal-pane.active { display: block; }
  .grp-remark-tag {
    display: inline-block; margin-left: 6px; padding: 1px 7px; border-radius: 999px;
    background: var(--primary-soft); color: var(--primary-soft-ink); font-size: 11px; font-weight: 500;
  }
  .chart-legend { display: flex; gap: 14px; align-items: center; font-size: 12px; color: var(--muted); margin-top: 4px; }
  .chart-legend i { display: inline-block; width: 10px; height: 3px; border-radius: 2px; margin-right: 5px; vertical-align: middle; }
  @media (max-width: 860px) {
    .chat-layout { grid-template-columns: 1fr; height: auto; }
    .chat-sidebar { max-height: 200px; }
  }
`;
