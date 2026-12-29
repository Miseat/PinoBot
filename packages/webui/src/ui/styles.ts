/**
 * PinoBot WebUI 内联样式（零外部 CDN 依赖）。
 */

export const WEBUI_STYLES = `
  :root {
    --bg: #f4f6fb;
    --panel: #ffffff;
    --border: #e2e8f0;
    --text: #0f172a;
    --muted: #64748b;
    --primary: #2563eb;
    --primary-hover: #1d4ed8;
    --danger: #dc2626;
    --warn: #d97706;
    --ok: #059669;
    --code-bg: #f1f5f9;
    --radius: 10px;
  }
  * { box-sizing: border-box; }
  body {
    margin: 0; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
    background: var(--bg); color: var(--text); height: 100vh; display: flex; flex-direction: column;
  }
  header {
    height: 54px; background: var(--panel); border-bottom: 1px solid var(--border);
    padding: 0 20px; display: flex; align-items: center; justify-content: space-between; flex-shrink: 0;
  }
  .brand { display: flex; align-items: center; gap: 10px; font-weight: 700; font-size: 16px; }
  .badge {
    display: inline-flex; align-items: center; padding: 2px 8px; border-radius: 999px;
    font-size: 12px; font-weight: 600; background: #e2e8f0; color: #334155;
  }
  .badge.demo { background: #fef3c7; color: #92400e; }
  .badge.live { background: #d1fae5; color: #065f46; }
  .badge.pending { background: #fee2e2; color: #991b1b; }
  .badge.warn { background: #ffedd5; color: #9a3412; }
  .badge.info { background: #dbeafe; color: #1e40af; }
  .header-right { display: flex; align-items: center; gap: 10px; }
  .token-input {
    border: 1px solid var(--border); border-radius: 6px; padding: 5px 10px; font-size: 12px; width: 170px;
  }
  .layout { display: flex; flex: 1; min-height: 0; }
  nav {
    width: 228px; background: var(--panel); border-right: 1px solid var(--border);
    padding: 10px 10px 16px; display: flex; flex-direction: column; gap: 2px; flex-shrink: 0; overflow-y: auto;
  }
  .nav-group {
    font-size: 11px; font-weight: 700; color: #94a3b8; letter-spacing: 0.04em;
    padding: 10px 12px 4px; text-transform: uppercase; user-select: none;
  }
  .nav-group:first-child { padding-top: 4px; }
  nav button {
    border: 0; background: transparent; text-align: left; padding: 8px 12px; border-radius: 8px;
    font-size: 13.5px; color: #334155; cursor: pointer; display: flex; align-items: center; justify-content: space-between;
  }
  nav button:hover { background: #f1f5f9; }
  nav button.active { background: #eff6ff; color: var(--primary); font-weight: 600; }
  main { flex: 1; overflow-y: auto; padding: 20px; min-width: 0; }
  .card {
    background: var(--panel); border: 1px solid var(--border); border-radius: var(--radius);
    padding: 16px; margin-bottom: 16px;
  }
  .card h2 { margin: 0 0 10px 0; font-size: 16px; }
  .card h3 { margin: 12px 0 8px 0; font-size: 14px; color: #334155; }
  .section-banner {
    display: flex; align-items: center; justify-content: space-between; gap: 10px;
    padding: 10px 14px; border-radius: 8px; margin-bottom: 12px; font-size: 13px;
    border: 1px solid var(--border); background: #f8fafc;
  }
  .section-banner.official { border-color: #bfdbfe; background: #eff6ff; color: #1e3a8a; }
  .section-banner.bridge { border-color: #fed7aa; background: #fff7ed; color: #9a3412; }
  .muted { color: var(--muted); font-size: 13px; }
  .btn {
    border: 1px solid var(--border); background: #fff; color: var(--text); padding: 7px 14px;
    border-radius: 7px; font-size: 13px; cursor: pointer; font-weight: 500;
  }
  .btn:hover { background: #f8fafc; }
  .btn.primary { background: var(--primary); border-color: var(--primary); color: #fff; }
  .btn.primary:hover { background: var(--primary-hover); }
  .btn.danger { background: var(--danger); border-color: var(--danger); color: #fff; }
  .btn.ok { background: var(--ok); border-color: var(--ok); color: #fff; }
  .btn.sm { padding: 4px 10px; font-size: 12px; }
  input, select, textarea {
    border: 1px solid var(--border); border-radius: 7px; padding: 7px 10px; font-size: 13px;
    font-family: inherit; color: var(--text); background: #fff;
  }
  textarea { resize: vertical; }
  .row { display: flex; gap: 10px; align-items: center; flex-wrap: wrap; }
  .grid-2 { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }
  .grid-3 { display: grid; grid-template-columns: repeat(3, 1fr); gap: 12px; }
  .grid-4 { display: grid; grid-template-columns: repeat(4, 1fr); gap: 12px; margin-bottom: 16px; }
  @media (max-width: 1100px) { .grid-4 { grid-template-columns: repeat(2, 1fr); } .grid-3 { grid-template-columns: 1fr; } }
  @media (max-width: 820px) { .grid-2 { grid-template-columns: 1fr; } nav { width: 170px; } }
  .kpi {
    background: var(--panel); border: 1px solid var(--border); border-radius: var(--radius);
    padding: 14px 16px;
  }
  .kpi-label { font-size: 12px; color: var(--muted); font-weight: 600; display: flex; justify-content: space-between; }
  .kpi-value { font-size: 26px; font-weight: 700; margin: 6px 0 4px; color: var(--text); }
  .kpi-sub { font-size: 12px; color: var(--muted); }
  .field { display: flex; flex-direction: column; gap: 4px; margin-bottom: 10px; }
  .field label { font-size: 12px; font-weight: 600; color: #475569; }
  .tab { display: none; }
  .tab.active { display: block; }
  .subtabs { display: flex; gap: 6px; margin-bottom: 14px; border-bottom: 1px solid var(--border); padding-bottom: 8px; }
  .subtabs button {
    border: 1px solid var(--border); background: #fff; color: #334155; padding: 6px 14px;
    border-radius: 7px; font-size: 13px; cursor: pointer; font-weight: 500;
  }
  .subtabs button.active { background: var(--primary); border-color: var(--primary); color: #fff; }
  .subtab { display: none; }
  .subtab.active { display: block; }
  .chat-box { display: flex; flex-direction: column; height: calc(100vh - 110px); }
  .chat-messages {
    flex: 1; overflow-y: auto; padding: 14px; background: var(--panel);
    border: 1px solid var(--border); border-radius: var(--radius); margin-bottom: 12px;
    display: flex; flex-direction: column; gap: 12px;
  }
  .msg { max-width: 82%; padding: 10px 14px; border-radius: 10px; white-space: pre-wrap; word-break: break-word; line-height: 1.5; font-size: 14px; }
  .msg.user { align-self: flex-end; background: var(--primary); color: #fff; }
  .msg.bot { align-self: flex-start; background: #f1f5f9; color: var(--text); }
  .msg.sys { align-self: center; background: #fff7ed; color: #9a3412; border: 1px solid #fed7aa; font-size: 12px; }
  .ticket-card {
    align-self: flex-start; width: min(560px, 95%); border: 1px solid #fbbf24; background: #fffbeb;
    border-radius: 10px; padding: 12px 14px;
  }
  .ticket-card pre { background: #fef3c7; border-radius: 6px; padding: 8px; font-size: 12px; overflow-x: auto; margin: 8px 0; }
  table { width: 100%; border-collapse: collapse; font-size: 13px; }
  th, td { text-align: left; padding: 8px 10px; border-bottom: 1px solid var(--border); vertical-align: top; }
  th { font-size: 12px; color: var(--muted); font-weight: 600; background: #f8fafc; }
  .mono { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 12px; }
  .trace-split { display: grid; grid-template-columns: 320px 1fr; gap: 16px; }
  .run-item { border: 1px solid var(--border); border-radius: 8px; padding: 10px; margin-bottom: 8px; cursor: pointer; background: #fff; }
  .run-item:hover, .run-item.selected { border-color: var(--primary); background: #eff6ff; }
  .step-item { border-left: 3px solid var(--primary); padding: 8px 12px; margin-bottom: 10px; background: #f8fafc; border-radius: 0 8px 8px 0; }
  .chart-svg { width: 100%; height: 210px; display: block; }
  .log-box {
    background: #0f172a; color: #e2e8f0; border-radius: 8px; padding: 10px 12px;
    font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 12px;
    max-height: calc(100vh - 260px); overflow-y: auto; line-height: 1.55;
  }
  .log-line { display: flex; gap: 8px; border-bottom: 1px solid rgba(148,163,184,0.12); padding: 2px 0; word-break: break-all; }
  .log-ts { color: #94a3b8; flex-shrink: 0; }
  .log-lvl { font-weight: 700; width: 46px; flex-shrink: 0; }
  .log-lvl.info { color: #60a5fa; }
  .log-lvl.warn { color: #fbbf24; }
  .log-lvl.error { color: #f87171; }
  .log-scope { color: #a78bfa; flex-shrink: 0; }
  .ch-pill {
    display: inline-flex; align-items: center; gap: 6px; padding: 5px 12px; border-radius: 999px;
    border: 1px solid var(--border); background: #f8fafc; font-size: 12.5px;
  }
  .dot { width: 8px; height: 8px; border-radius: 50%; background: #94a3b8; display: inline-block; }
  .dot.on { background: #10b981; }
  .dot.err { background: #ef4444; }
  .modal-backdrop {
    position: fixed; inset: 0; background: rgba(15, 23, 42, 0.45); display: none;
    align-items: center; justify-content: center; z-index: 999; padding: 20px;
  }
  .modal-backdrop.open { display: flex; }
  .modal { background: #fff; border-radius: 12px; max-width: 700px; width: 100%; padding: 22px; max-height: 88vh; overflow-y: auto; }
  .wizard-step { border: 1px solid var(--border); border-radius: 8px; padding: 12px 14px; margin-bottom: 10px; background: #f8fafc; }
  .market-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(290px, 1fr)); gap: 12px; }
  .market-item { border: 1px solid var(--border); border-radius: 10px; padding: 14px; background: #fff; }
  .perm-tag { display: inline-block; padding: 2px 6px; margin: 2px 4px 2px 0; border-radius: 5px; background: #eff6ff; color: #1d4ed8; font-size: 11px; }
`;
