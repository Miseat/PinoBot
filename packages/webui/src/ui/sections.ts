/**
 * PinoBot WebUI 四区 12 页 HTML 骨架（方案 1：四区标准运维版）。
 */

export function buildSidebarHtml(version: string): string {
  return `
  <aside class="sidebar">
    <div class="brand">
      <div class="brand-mark" title="PinoBot · 木偶成真">
        <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">
          <line x1="6" y1="3.5" x2="18" y2="3.5"/>
          <line x1="12" y1="2" x2="12" y2="7.5"/>
          <line x1="7.5" y1="3.5" x2="9.5" y2="9"/>
          <line x1="16.5" y1="3.5" x2="14.5" y2="9"/>
          <circle cx="12" cy="11" r="3.4"/>
          <circle cx="12" cy="11" r="0.8" fill="#fff" stroke="none"/>
          <path d="M8.5 19.5c0-2.2 1.6-3.8 3.5-3.8s3.5 1.6 3.5 3.8"/>
          <line x1="12" y1="14.4" x2="12" y2="15.7"/>
        </svg>
      </div>
      <div class="brand-text">
        <strong>PinoBot</strong>
        <span>ATELIER v${version}</span>
      </div>
    </div>

    <nav>
      <div class="nav-group">工作台</div>
      <button class="active" data-tab="overview" data-title="总览" onclick="switchTab('overview', this)">
        <svg class="ico" viewBox="0 0 24 24"><rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/></svg>
        <span class="nav-label">总览</span>
      </button>
      <button data-tab="chat" data-title="对话与审批" onclick="switchTab('chat', this)">
        <svg class="ico" viewBox="0 0 24 24"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>
        <span class="nav-label">对话与审批</span>
        <span id="pendingCountBadge" class="badge pending" style="display:none">0</span>
      </button>

      <div class="nav-group">通道与拟人</div>
      <button data-tab="channels" data-title="通道接入" onclick="switchTab('channels', this)">
        <svg class="ico" viewBox="0 0 24 24"><path d="M12 2v4m0 12v4M4.93 4.93l2.83 2.83m8.48 8.48 2.83 2.83M2 12h4m12 0h4M4.93 19.07l2.83-2.83m8.48-8.48 2.83-2.83"/></svg>
        <span class="nav-label">通道接入</span>
      </button>
      <button data-tab="persona" data-title="人设与分群配置" onclick="switchTab('persona', this)">
        <svg class="ico" viewBox="0 0 24 24"><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75"/></svg>
        <span class="nav-label">人设与分群配置</span>
      </button>
      <button data-tab="memory" data-title="记忆库" onclick="switchTab('memory', this)">
        <svg class="ico" viewBox="0 0 24 24"><path d="M4 19.5v-15A2.5 2.5 0 0 1 6.5 2H20v20H6.5a2.5 2.5 0 0 1 0-5H20"/></svg>
        <span class="nav-label">记忆库</span>
      </button>

      <div class="nav-group">沙箱与扩展</div>
      <button data-tab="sandbox" data-title="文件沙箱" onclick="switchTab('sandbox', this)">
        <svg class="ico" viewBox="0 0 24 24"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/></svg>
        <span class="nav-label">文件沙箱</span>
      </button>
      <button data-tab="builder" data-title="插件工坊" onclick="switchTab('builder', this)">
        <svg class="ico" viewBox="0 0 24 24"><path d="m12 3-1.9 5.8a2 2 0 0 1-1.3 1.3L3 12l5.8 1.9a2 2 0 0 1 1.3 1.3L12 21l1.9-5.8a2 2 0 0 1 1.3-1.3L21 12l-5.8-1.9a2 2 0 0 1-1.3-1.3Z"/></svg>
        <span class="nav-label">插件工坊</span>
      </button>
      <button data-tab="market" data-title="插件市场" onclick="switchTab('market', this)">
        <svg class="ico" viewBox="0 0 24 24"><path d="M6 2 3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4Z"/><path d="M3 6h18M16 10a4 4 0 0 1-8 0"/></svg>
        <span class="nav-label">插件市场</span>
      </button>

      <div class="nav-group">观测与运维</div>
      <button data-tab="monitor" data-title="监控统计" onclick="switchTab('monitor', this)">
        <svg class="ico" viewBox="0 0 24 24"><path d="M3 3v18h18"/><path d="m19 9-5 5-4-4-3 3"/></svg>
        <span class="nav-label">监控统计</span>
      </button>
      <button data-tab="trace" data-title="Trace 回放" onclick="switchTab('trace', this)">
        <svg class="ico" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>
        <span class="nav-label">Trace 回放</span>
      </button>
      <button data-tab="logs" data-title="实时日志" onclick="switchTab('logs', this)">
        <svg class="ico" viewBox="0 0 24 24"><polyline points="4 17 10 11 4 5"/><line x1="12" y1="19" x2="20" y2="19"/></svg>
        <span class="nav-label">实时日志</span>
      </button>
      <button data-tab="settings" data-title="模型与安全设置" onclick="switchTab('settings', this)">
        <svg class="ico" viewBox="0 0 24 24"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.604.852.997 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>
        <span class="nav-label">模型与安全设置</span>
      </button>
    </nav>

    <div class="sidebar-footer">
      <div class="sys-line"><span class="pulse"></span>木偶已苏醒 · 运行中</div>
      <div>SQLite · 3 通道 · 零依赖</div>
    </div>
  </aside>
`;
}

export const WEBUI_SIDEBAR_HTML = buildSidebarHtml('0.5.0');

export const WEBUI_SECTIONS_HTML = `
    <!-- 1. 总览 -->
    <section id="tab-overview" class="tab active">
      <div class="row" style="justify-content:space-between;margin-bottom:14px;">
        <div>
          <h2 style="margin:0;font-size:20px;">运行总览</h2>
          <div class="muted">实时聚合自本地 SQLite <span class="mono">agent_runs</span> 表 · 免装额外监控插件</div>
        </div>
        <div class="row">
          <button class="btn sm" onclick="switchTabById('chat')">进入对话与审批</button>
          <button class="btn primary sm" onclick="loadOverview()">刷新看板</button>
        </div>
      </div>

      <div class="grid-4">
        <div class="kpi" style="--kpi-bar:var(--primary)">
          <div class="kpi-label"><span>今日调用</span><span>runs</span></div>
          <div class="kpi-value" id="ovTodayCalls">0</div>
          <div class="kpi-sub" id="ovTodaySub">成功 0 · 失败 0 · 待审批 0</div>
        </div>
        <div class="kpi" style="--kpi-bar:var(--ok)">
          <div class="kpi-label"><span>成功率</span><span>目标 ≥99%</span></div>
          <div class="kpi-value" id="ovSuccessRate">100%</div>
          <div class="kpi-sub" id="ovFailSub">失败率 0.0%</div>
        </div>
        <div class="kpi" style="--kpi-bar:var(--accent)">
          <div class="kpi-label"><span>KV Cache 命中率</span><span>前缀复用</span></div>
          <div class="kpi-value" id="ovCacheRate">0.0%</div>
          <div class="kpi-sub" id="ovCacheSub">命中 0 / 输入 0</div>
        </div>
        <div class="kpi" style="--kpi-bar:var(--warn)">
          <div class="kpi-label"><span id="ovBalanceLabel">余额 / 额度</span><span id="ovBalanceTag">API</span></div>
          <div class="kpi-value" id="ovBalanceValue">--</div>
          <div class="kpi-sub" id="ovBalanceSub">今日消耗 ¥0.0000 · 平均耗时 0ms</div>
        </div>
      </div>

      <div class="card">
        <div class="row" style="justify-content:space-between;margin-bottom:8px;">
          <h2 style="margin:0;">多通道状态灯</h2>
          <button class="btn sm" onclick="switchTabById('channels')">管理通道 →</button>
        </div>
        <div id="ovChannelsRow" class="row"></div>
      </div>

      <div class="card">
        <div class="row" style="justify-content:space-between;margin-bottom:8px;">
          <div>
            <h2 style="margin:0;">调用趋势</h2>
            <div class="chart-legend">
              <span><i style="background:#c26a27;"></i>调用次数</span>
              <span><i style="background:#1e876d;"></i><span id="ovTrendSecLabel">Token 消耗</span></span>
            </div>
          </div>
          <div class="row">
            <select id="ovTrendRange" onchange="loadOverviewTrend()">
              <option value="today">今日（24 小时）</option>
              <option value="7" selected>最近 7 天</option>
              <option value="14">最近 14 天</option>
              <option value="30">最近 30 天</option>
            </select>
            <select id="ovTrendMetric" onchange="loadOverviewTrend()">
              <option value="tokens" selected>副线：Token</option>
              <option value="cost">副线：金额 CNY</option>
            </select>
            <button class="btn sm" onclick="switchTabById('monitor')">查看详细监控 →</button>
          </div>
        </div>
        <svg id="ovTrendSvg" class="chart-svg" viewBox="0 0 760 220"></svg>
      </div>

      <div class="card">
        <div class="row" style="justify-content:space-between;margin-bottom:8px;">
          <h2 style="margin:0;">最近调用明细</h2>
          <button class="btn sm" onclick="switchTabById('trace')">Trace 回放 →</button>
        </div>
        <table>
          <thead><tr><th>时间</th><th>通道</th><th>会话</th><th>Token (入/出/缓)</th><th>耗时</th><th>状态</th></tr></thead>
          <tbody id="ovRecentBody"></tbody>
        </table>
      </div>
    </section>

    <!-- 2. 对话与审批（左侧多会话分栏） -->
    <section id="tab-chat" class="tab">
      <div class="chat-layout">
        <aside class="chat-sidebar">
          <div class="chat-sidebar-head">
            <strong style="font-size:13px;">历史对话</strong>
            <button class="btn primary sm" onclick="createNewChatSession()">+ 新对话</button>
          </div>
          <div id="chatSessionList" class="chat-session-list"></div>
        </aside>
        <div class="chat-main">
          <div id="chatMessages" class="chat-messages"></div>
          <div class="card" style="margin:0;padding:10px 12px;">
            <div class="row" style="margin-bottom:8px;">
              <label class="muted">模拟身份：</label>
              <select id="originSelect">
                <option value="local-webui|local-webui">本机控制台（local-webui）</option>
                <option value="owner-direct|dingtalk">钉钉主人私聊（owner-direct）</option>
                <option value="group|dingtalk">钉钉群聊（group · 硬禁写删）</option>
                <option value="owner-direct|qq-onebot">QQ 主人私聊（owner-direct）</option>
                <option value="group|qq-onebot">QQ 群聊（group · 硬禁写删）</option>
              </select>
              <button class="btn sm" onclick="quickFill('列目录')">试试列目录</button>
              <button class="btn sm" onclick="quickFill('查看回收站')">查回收站</button>
              <button class="btn sm" onclick="quickFill('掷骰子 d20')">掷骰子(需插件)</button>
              <button class="btn sm" onclick="refreshPendingTickets()">刷新审批单</button>
            </div>
            <div class="row" style="flex-wrap:nowrap;">
              <input id="chatInput" style="flex:1;" placeholder="输入消息或命令，回车发送..." onkeydown="if(event.key==='Enter')sendChat()" />
              <button class="btn primary" onclick="sendChat()">发送</button>
            </div>
          </div>
        </div>
      </div>
    </section>

    <!-- 3. 通道接入 -->
    <section id="tab-channels" class="tab">
      <div class="card">
        <div class="row" style="justify-content:space-between;">
          <div>
            <h2 style="margin:0;">通道接入与状态</h2>
            <div class="muted">官方通道免公网即插即用；QQ 拟人群聊通过 OneBot v11 协议桥接接入。</div>
          </div>
          <div class="row">
            <button class="btn" onclick="saveChannelSettings()">保存通道配置</button>
            <button class="btn primary" onclick="reconnectChannels()">应用配置并重连</button>
          </div>
        </div>
        <div id="channelStatusRow" class="row" style="margin-top:12px;"></div>
      </div>

      <div class="section-banner official">
        <strong>官方免公网通道（新手推荐）</strong>
        <span>填凭证即可建连，支持原生互动审批卡片，无需公网 IP / 域名</span>
      </div>
      <div class="grid-2">
        <div class="card">
          <h3>钉钉 Stream（首发）</h3>
          <div class="field"><label><input type="checkbox" id="dtEnabled" /> 启用钉钉长连接</label></div>
          <div class="field"><label>Client ID (AppKey)</label><input id="dtClientId" /></div>
          <div class="field"><label>Client Secret（留空保留原值）</label><input id="dtClientSecret" type="password" /></div>
          <div class="field"><label>主人 UserId / StaffId（逗号分隔）</label><input id="dtOwners" /></div>
          <div class="field"><label>互动卡片模板 ID（可选，不填走免模板卡片）</label><input id="dtCardTpl" /></div>
          <div class="field"><label><input type="checkbox" id="dtProactive" /> 开启群聊主动攒批接话</label></div>
        </div>
        <div class="card">
          <h3>飞书 WebSocket（次发）</h3>
          <div class="field"><label><input type="checkbox" id="fsEnabled" /> 启用飞书长连接</label></div>
          <div class="field"><label>App ID</label><input id="fsAppId" /></div>
          <div class="field"><label>App Secret（留空保留原值）</label><input id="fsAppSecret" type="password" /></div>
          <div class="field"><label>主人 open_id（逗号分隔）</label><input id="fsOwners" /></div>
          <div class="field"><label><input type="checkbox" id="fsProactive" /> 开启群聊主动攒批接话</label></div>
        </div>
      </div>

      <div class="section-banner bridge">
        <strong>自托管协议桥接（进阶 · 拟人群聊）</strong>
        <span>需自行运行 NapCat / Lagrange 等 OneBot v11 协议端；审批自动降级为 /approve 文本指令</span>
      </div>
      <div class="card">
        <h3>QQ（OneBot v11 · 正向 WebSocket）</h3>
        <div class="grid-2">
          <div class="field"><label><input type="checkbox" id="qqEnabled" /> 启用 QQ OneBot v11 桥接</label></div>
          <div class="field"><label><input type="checkbox" id="qqProactive" /> 开启 QQ 群聊主动攒批接话</label></div>
          <div class="field"><label>WebSocket 地址（正向 WS）</label><input id="qqWsUrl" placeholder="ws://127.0.0.1:3001" /></div>
          <div class="field"><label>Access Token（可选，留空保留原值）</label><input id="qqAccessToken" type="password" /></div>
          <div class="field"><label>机器人 QQ 号（selfId，用于精准判定 @）</label><input id="qqSelfId" placeholder="可选，收到事件后也会自动学习" /></div>
          <div class="field"><label>主人 QQ 号（逗号分隔，审批与私聊权限）</label><input id="qqOwners" /></div>
        </div>
        <div class="field"><label>群白名单（逗号分隔，留空表示监听所有群）</label><input id="qqGroupWhitelist" placeholder="例如：100001, 100002" /></div>
      </div>
    </section>

    <!-- 4. 人设与分群配置 -->
    <section id="tab-persona" class="tab">
      <div class="card">
        <h2>全局人设与拟人策略</h2>
        <div class="field"><label>全局 System Prompt（静态前缀固定以优化 KV Cache）</label><textarea id="spSystemPrompt" rows="3"></textarea></div>
        <div class="grid-3">
          <div class="field"><label>引用回复模式</label>
            <select id="spQuoteMode">
              <option value="smart">智能引用（smart · 推荐）</option>
              <option value="always">始终引用（always）</option>
              <option value="off">关闭引用（off）</option>
            </select>
          </div>
          <div class="field"><label>攒批初始等待（ms）</label><input id="spBurstInit" type="number" min="200" /></div>
          <div class="field"><label>攒批总等待上限（ms）</label><input id="spBurstMaxWait" type="number" min="500" /></div>
          <div class="field"><label>攒批最大消息数</label><input id="spBurstMaxMsgs" type="number" min="1" /></div>
          <div class="field"><label>目标锁定时长 TTL（ms）</label><input id="spLockTtl" type="number" min="1000" /></div>
          <div class="field"><label>慢任务先回执文案（Ack-first）</label><input id="spAckHint" /></div>
          <div class="field"><label>主动发言消息阈值（条）</label><input id="spProactiveThreshold" type="number" min="0" placeholder="8" /></div>
          <div class="field"><label>主动发言触发概率（0~1）</label><input id="spProactiveProb" type="number" step="0.05" min="0" max="1" placeholder="0.8" /></div>
          <div class="field"><label>伪随机步进 / 最小冷却（秒）</label>
            <div class="row" style="gap:6px;">
              <input id="spProactiveStep" type="number" step="0.01" min="0" max="1" placeholder="0.01" style="flex:1;" />
              <input id="spProactiveMinInterval" type="number" min="0" placeholder="10" style="flex:1;" />
            </div>
          </div>
        </div>
        <div class="row" style="justify-content:space-between;">
          <label><input type="checkbox" id="spProactive" /> 全局默认开启群聊主动攒批接话</label>
          <button class="btn primary" onclick="saveSocialPolicy()">保存人设与拟人参数</button>
        </div>
      </div>

      <div class="card">
        <div class="row" style="justify-content:space-between;margin-bottom:8px;">
          <h2 style="margin:0;">聊天风格与去 AI 味（ChatStyle）</h2>
          <span class="muted" id="styleAvailableLabel">已发现风格：-</span>
        </div>
        <div class="grid-3">
          <div class="field"><label><input type="checkbox" id="csEnabled" /> 启用聊天风格引擎（硬排除控制台）</label></div>
          <div class="field"><label>风格目录路径（skillDir）</label><input id="csSkillDir" placeholder="/app/data/chat-styles" /></div>
          <div class="field"><label>主风格（primaryStyle · 静态前缀）</label><input id="csPrimaryStyle" placeholder="northern-netizen-chat" /></div>
          <div class="field"><label>最大字数（maxChars）</label><input id="csMaxChars" type="number" min="10" /></div>
          <div class="field"><label>最大行数（maxLines）</label><input id="csMaxLines" type="number" min="1" /></div>
          <div class="field"><label>输出规范开关</label>
            <div class="row" style="gap:10px;padding-top:6px;">
              <label><input type="checkbox" id="csStripMd" /> 去 Markdown</label>
              <label><input type="checkbox" id="csStripPeriod" /> 去句尾句号</label>
            </div>
          </div>
        </div>
        <div class="grid-2">
          <div class="field"><label>副风格（每行：<span class="mono">style:prob:maxChars:maxLines</span>）</label><textarea id="csExtraStyles" rows="2" placeholder="naruto-mobile-chat:0.3:60:3"></textarea></div>
          <div class="field"><label>术语表（每行：<span class="mono">词条=释义</span>）</label><textarea id="csGlossary" rows="2" placeholder="ml=二游语境指 master love"></textarea></div>
          <div class="field"><label>禁词 / AI 套话（每行或逗号分隔）</label><textarea id="csBannedPatterns" rows="2" placeholder="首先, 其次, 综上所述, 作为AI"></textarea></div>
          <div class="field"><label>文本替换（每行：<span class="mono">原词=&gt;新词</span>）</label><textarea id="csReplacements" rows="2" placeholder="……=>..."></textarea></div>
        </div>
        <div class="row" style="justify-content:flex-end;">
          <button class="btn primary sm" onclick="saveChatStyle()">保存聊天风格配置</button>
        </div>
      </div>

      <div class="card">
        <div class="row" style="justify-content:space-between;margin-bottom:10px;">
          <div>
            <h2 style="margin:0;">分群独立覆盖配置</h2>
            <div class="muted">外层收起展示群号、群名与群备注；点击「配置」打开弹窗统一管理词表、黑白名单、群管开关、发言节奏与风格。</div>
          </div>
          <div class="row">
            <button class="btn sm" onclick="refreshGroupCatalog(true)">同步群名</button>
            <button class="btn primary sm" onclick="openGroupConfigModal(null)">+ 新增群配置</button>
          </div>
        </div>
        <table>
          <thead><tr><th>通道</th><th>群号</th><th>群名</th><th>群备注</th><th>状态</th><th>操作</th></tr></thead>
          <tbody id="groupOverridesBody"></tbody>
        </table>
      </div>

      <div class="section-banner bridge">
        <strong>外部 IM 通用社交能力（已硬排除本机控制台对话窗）</strong>
        <span>以下三项仅在 QQ / 钉钉 / 飞书等真实 IM 场景下生效，按通道能力自动执行或降级</span>
      </div>

      <div class="grid-2">
        <div class="card">
          <div class="row" style="justify-content:space-between;margin-bottom:6px;">
            <h2 style="margin:0;">全局自动群管控</h2>
            <button class="btn sm" onclick="openGlobalModModal()">管理全局违禁词与黑名单</button>
          </div>
          <div class="field"><label><input type="checkbox" id="modEnabled" /> 全局默认启用自动群管控（可按群覆盖）</label></div>
          <div class="grid-2">
            <div class="field"><label>违禁分阈值</label><input id="modScoreThreshold" type="number" min="1" /></div>
            <div class="field"><label>统计窗口（分钟）</label><input id="modWindowMinutes" type="number" min="1" /></div>
            <div class="field"><label>禁言触发次数</label><input id="modMuteThreshold" type="number" min="1" /></div>
            <div class="field"><label>禁言时长（分钟）</label><input id="modMuteMinutes" type="number" min="1" /></div>
            <div class="field"><label>踢人触发次数</label><input id="modKickThreshold" type="number" min="1" /></div>
          </div>
          <div class="row" style="margin-bottom:8px;">
            <label><input type="checkbox" id="modAutoDelete" /> 自动撤回</label>
            <label><input type="checkbox" id="modSendNotice" /> 发送提醒</label>
            <label><input type="checkbox" id="modAutoMute" /> 自动禁言</label>
            <label><input type="checkbox" id="modAutoKick" /> 自动踢人</label>
            <label><input type="checkbox" id="modDryRun" /> 演练模式(dryRun)</label>
            <label><input type="checkbox" id="modBlockCard" /> 禁卡片</label>
            <label><input type="checkbox" id="modBlockForward" /> 禁合并转发</label>
          </div>
          <div class="grid-2">
            <div class="field"><label>全局强关键词（每行：<span class="mono">词</span> 或 <span class="mono">词|分</span>）</label><textarea id="modStrongKeywords" rows="2"></textarea></div>
            <div class="field"><label>全局白名单关键词（豁免词表拦截）</label><textarea id="modWhitelistKeywords" rows="2"></textarea></div>
          </div>
          <div class="field"><label>全局白名单用户 ID（逗号分隔）</label><input id="modWhitelistUsers" placeholder="例如：10001, 10002" /></div>
          <button class="btn primary sm" onclick="saveScenePolicies()">保存管控/表情/主动私发配置</button>
          <p class="muted" id="modSummaryLabel" style="margin:8px 0 0 0;">已配置违禁词 0 条 · 黑名单 0 条</p>
        </div>

        <div class="card">
          <h2>表情包随机补发 & 定时主动私发</h2>
          <div class="field"><label><input type="checkbox" id="memeEnabled" /> 启用表情包补发（仅外部 IM 支持发图通道）</label></div>
          <div class="grid-2">
            <div class="field"><label>触发概率（0~1）</label><input id="memeProb" type="number" step="0.05" min="0" max="1" /></div>
            <div class="field"><label>冷却间隔（秒）</label><input id="memeCooldown" type="number" min="1" /></div>
            <div class="field"><label>每小时上限</label><input id="memeMaxHour" type="number" min="1" /></div>
            <div class="field"><label>图库目录路径</label><input id="memeRoot" placeholder="data/memes" /></div>
          </div>
          <hr style="border:0;border-top:1px solid var(--border);margin:12px 0;" />
          <div class="field"><label><input type="checkbox" id="pdEnabled" /> 启用定时主动私发（仅外部 IM 目标）</label></div>
          <div class="grid-2">
            <div class="field"><label>免打扰起（0~23）</label><input id="pdQuietStart" type="number" min="0" max="23" /></div>
            <div class="field"><label>免打扰止（0~23）</label><input id="pdQuietEnd" type="number" min="0" max="23" /></div>
            <div class="field"><label>每日上限（次）</label><input id="pdMaxDay" type="number" min="1" /></div>
            <div class="field"><label>最大字数</label><input id="pdMaxChars" type="number" min="10" /></div>
          </div>
          <div class="field"><label>目标列表（每行格式：<span class="mono">qq-onebot:10001</span>）</label><textarea id="pdTargets" rows="2" placeholder="qq-onebot:10001"></textarea></div>
          <button class="btn primary sm" onclick="saveScenePolicies()">保存管控/表情/主动私发配置</button>
        </div>
      </div>
    </section>

    <!-- 5. 记忆库 -->
    <section id="tab-memory" class="tab">
      <div class="card">
        <div class="row" style="justify-content:space-between;margin-bottom:10px;">
          <h2 style="margin:0;">长期记忆库（SQLite 去重持久化）</h2>
          <span class="muted" id="memTotalLabel">共 0 条</span>
        </div>
        <div class="row" style="margin-bottom:10px;">
          <select id="memFilterChannel" onchange="onMemoryChannelChange()">
            <option value="">全部平台</option>
            <option value="global">全局（global）</option>
            <option value="qq-onebot">QQ（qq-onebot）</option>
            <option value="dingtalk">钉钉（dingtalk）</option>
            <option value="feishu">飞书（feishu）</option>
            <option value="local-webui">本机（local-webui）</option>
          </select>
          <select id="memFilterScope" onchange="loadMemories()">
            <option value="">全部作用域</option>
            <option value="global">全局（global）</option>
            <option value="group">群聊（group）</option>
            <option value="user">用户（user）</option>
          </select>
          <select id="memFilterGroup" onchange="loadMemories()" style="min-width:190px;">
            <option value="">全部群号</option>
          </select>
          <input id="memSearch" style="flex:1;min-width:160px;" placeholder="搜索内容、分类、平台或对象ID..." onkeydown="if(event.key==='Enter')loadMemories()" />
          <button class="btn sm" onclick="loadMemories()">搜索</button>
        </div>
        <div class="row" style="margin-bottom:12px;">
          <select id="memChannel" onchange="syncMemGroupDatalist()">
            <option value="global">global</option>
            <option value="qq-onebot">qq-onebot</option>
            <option value="dingtalk">dingtalk</option>
            <option value="feishu">feishu</option>
            <option value="local-webui">local-webui</option>
          </select>
          <select id="memScopeKind" onchange="syncMemScopeDefaults()">
            <option value="global">global</option>
            <option value="group">group</option>
            <option value="user">user</option>
          </select>
          <input id="memScopeId" list="memGroupDatalist" style="width:170px;" value="global" placeholder="群号或用户ID" />
          <datalist id="memGroupDatalist"></datalist>
          <input id="memCategory" style="width:120px;" value="preference" placeholder="分类" />
          <input id="memContent" style="flex:1;min-width:200px;" placeholder="新增一条长期记忆，例如：主人偏好简洁中文总结" />
          <button class="btn primary sm" onclick="addMemory()">添加记忆</button>
        </div>
        <table><thead><tr><th>平台</th><th>作用域 / 对象</th><th>分类</th><th>内容</th><th>更新时间</th><th>操作</th></tr></thead><tbody id="memoriesBody"></tbody></table>
      </div>
    </section>

    <!-- 6. 文件沙箱（页内子 Tab：授权目录 / 写前快照 / 回收站） -->
    <section id="tab-sandbox" class="tab">
      <div class="subtabs">
        <button class="active" data-subtab="sb-grants" onclick="switchSubTab('sb-grants', this)">授权目录</button>
        <button data-subtab="sb-snapshots" onclick="switchSubTab('sb-snapshots', this)">写前快照</button>
        <button data-subtab="sb-trash" onclick="switchSubTab('sb-trash', this)">回收站（三策略还原）</button>
      </div>

      <div id="sb-grants" class="subtab active">
        <div class="card">
          <h2>添加授权工作目录</h2>
          <div class="grid-2">
            <div class="field"><label>目录别名</label><input id="grantLabel" placeholder="例如：项目工作区" /></div>
            <div class="field"><label>目录绝对路径</label><input id="grantPath" placeholder="例如：D:\\work\\demo" /></div>
          </div>
          <div class="row">
            <select id="grantAccess"><option value="read-write">读写（read-write）</option><option value="read-only">只读（read-only）</option></select>
            <label><input type="checkbox" id="grantOwnerDirect" checked /> 允许主人私聊访问</label>
            <label><input type="checkbox" id="grantGroupRead" /> 允许群聊只读</label>
            <button class="btn primary" onclick="addGrant()">添加授权</button>
          </div>
        </div>
        <div class="card">
          <h2>已授权目录</h2>
          <table><thead><tr><th>别名</th><th>真实路径</th><th>权限</th><th>操作</th></tr></thead><tbody id="grantsBody"></tbody></table>
        </div>
      </div>

      <div id="sb-snapshots" class="subtab">
        <div class="card">
          <h2>写前自动快照（Undo Stack）</h2>
          <table><thead><tr><th>时间</th><th>操作</th><th>目标路径</th><th>操作</th></tr></thead><tbody id="snapshotsBody"></tbody></table>
        </div>
      </div>

      <div id="sb-trash" class="subtab">
        <div class="card">
          <div class="row" style="justify-content:space-between;margin-bottom:10px;">
            <h2 style="margin:0;">回收站（同分区软删 · 三策略冲突安全回滚）</h2>
            <div class="row">
              <select id="trashConflictMode">
                <option value="backup_existing">遇到同名冲突：备份新文件后还原（推荐）</option>
                <option value="rename">遇到同名冲突：重命名还原</option>
                <option value="abort">遇到同名冲突：中止还原</option>
              </select>
              <label><input type="checkbox" id="trashShowAll" onchange="loadTrash()" /> 显示已还原/清理</label>
            </div>
          </div>
          <table><thead><tr><th>状态</th><th>原路径</th><th>大小</th><th>删除时间</th><th>操作</th></tr></thead><tbody id="trashBody"></tbody></table>
        </div>
      </div>
    </section>

    <!-- 7. 插件工坊 -->
    <section id="tab-builder" class="tab">
      <div class="card">
        <h2>插件工坊对话窗（Builder Chat · worker_threads 隔离）</h2>
        <p class="muted" style="margin-top:0;">核心源码已锁死不可修改；工坊生成的扩展全部落在 <span class="mono">user-plugins/</span> 并自动执行静态校验 + 隔离 Worker 干跑 + 热重载。离线演练模式可直接输入“帮我写一个倒计时插件”或“帮我写一个问候插件”。</p>
        <div id="builderMessages" style="max-height:240px;overflow-y:auto;border:1px solid var(--border);border-radius:8px;padding:10px;background:#f8fafc;margin-bottom:10px;display:flex;flex-direction:column;gap:8px;"></div>
        <div class="row" style="flex-wrap:nowrap;">
          <input id="builderInput" style="flex:1;" placeholder="用大白话描述你想添加的 bot 插件功能..." onkeydown="if(event.key==='Enter')sendBuilderChat()" />
          <button class="btn primary" onclick="sendBuilderChat()">生成并干跑上线</button>
        </div>
      </div>
      <div class="card">
        <div class="row" style="justify-content:space-between;margin-bottom:10px;">
          <div class="row">
            <h2 style="margin:0;">已安装插件（隔离 Worker 管理）</h2>
            <span class="badge" id="builderPluginCount">0 个插件</span>
          </div>
          <button class="btn sm" onclick="loadPlugins()">刷新列表</button>
        </div>
        <table><thead><tr><th>插件</th><th>状态</th><th>权限</th><th>注册工具/命令</th><th>操作</th></tr></thead><tbody id="pluginsBody"></tbody></table>
      </div>
    </section>

    <!-- 8. 插件市场 -->
    <section id="tab-market" class="tab">
      <div class="card">
        <div class="row" style="justify-content:space-between;">
          <div>
            <h2 style="margin:0;">静态索引插件市场（registry.json + SHA-256 校验）</h2>
            <p class="muted" style="margin:4px 0 0 0;">安装前强制核验权限确认与 SHA-256 摘要，并经过 Zip-Slip 拦截与 Worker 干跑验证。</p>
          </div>
          <div class="row">
            <label class="btn sm" style="cursor:pointer;">导入本地 .zip<input id="importZipFile" type="file" accept=".zip" style="display:none;" onchange="importLocalZip(this)" /></label>
            <button class="btn sm" onclick="loadMarketplace()">刷新市场</button>
          </div>
        </div>
      </div>
      <div id="marketGrid" class="market-grid"></div>
    </section>

    <!-- 9. 监控统计 -->
    <section id="tab-monitor" class="tab">
      <div class="card">
        <div class="row" style="justify-content:space-between;">
          <h2 style="margin:0;">监控统计</h2>
          <div class="row">
            <select id="monChannel" onchange="loadMonitor()">
              <option value="">全部通道</option>
              <option value="local-webui">local-webui</option>
              <option value="dingtalk">dingtalk</option>
              <option value="feishu">feishu</option>
              <option value="qq-onebot">qq-onebot</option>
            </select>
            <select id="monRange" onchange="loadMonitor()">
              <option value="1">今日</option>
              <option value="7" selected>最近 7 天</option>
              <option value="30">最近 30 天</option>
              <option value="90">最近 90 天</option>
            </select>
            <button class="btn sm" onclick="exportMonitor('csv')">导出 CSV</button>
            <button class="btn sm" onclick="exportMonitor('json')">导出 JSON</button>
          </div>
        </div>
        <div class="row" style="margin-top:10px;">
          <span class="muted">自定义日期：</span>
          <input type="date" id="monStartDate" />
          <span class="muted">至</span>
          <input type="date" id="monEndDate" />
          <button class="btn primary sm" onclick="loadMonitor(true)">查询</button>
          <input id="monConvId" placeholder="按会话/群 ID 过滤（可选）" style="width:200px;" />
        </div>
      </div>

      <div class="grid-4">
        <div class="kpi"><div class="kpi-label"><span>调用总数</span><span>runs</span></div><div class="kpi-value" id="monCalls">0</div><div class="kpi-sub" id="monCallsSub">成功 0 · 失败 0</div></div>
        <div class="kpi"><div class="kpi-label"><span>失败率</span><span>异常含冲突/超时</span></div><div class="kpi-value" id="monFailRate">0.0%</div><div class="kpi-sub" id="monTokensSub">Token 入 0 / 出 0</div></div>
        <div class="kpi"><div class="kpi-label"><span>KV Cache 命中率</span><span>前缀缓存</span></div><div class="kpi-value" id="monCacheRate">0.0%</div><div class="kpi-sub" id="monCacheSub">命中 0</div></div>
        <div class="kpi"><div class="kpi-label"><span>延迟分位 & 成本</span><span>ms / CNY</span></div><div class="kpi-value" id="monCost">¥0.0000</div><div class="kpi-sub" id="monLatencySub">P50 0 · P95 0 · P99 0</div></div>
      </div>

      <div class="card">
        <div class="row" style="justify-content:space-between;margin-bottom:8px;">
          <div>
            <h2 style="margin:0;">调用趋势</h2>
            <div class="chart-legend">
              <span><i style="background:#c26a27;"></i>调用次数</span>
              <span><i style="background:#1e876d;"></i><span id="monTrendSecLabel">Token 消耗</span></span>
            </div>
          </div>
          <select id="monTrendMetric" onchange="rerenderMonitorTrend()">
            <option value="tokens" selected>副线：Token</option>
            <option value="cost">副线：金额 CNY</option>
          </select>
        </div>
        <svg id="monTrendSvg" class="chart-svg" viewBox="0 0 760 220"></svg>
      </div>

      <div class="grid-2">
        <div class="card">
          <h3>按通道分布</h3>
          <table><thead><tr><th>通道</th><th>调用</th><th>成功/失败</th><th>缓存命中</th></tr></thead><tbody id="monChannelBody"></tbody></table>
        </div>
        <div class="card">
          <h3>按群 / 会话排行</h3>
          <table><thead><tr><th>通道</th><th>会话 ID</th><th>调用</th><th>平均耗时</th></tr></thead><tbody id="monConvBody"></tbody></table>
        </div>
      </div>
    </section>

    <!-- 10. Trace 回放 -->
    <section id="tab-trace" class="tab">
      <div class="trace-split">
        <div class="card" style="margin:0;">
          <div class="row" style="justify-content:space-between;margin-bottom:10px;gap:6px;">
            <h2 style="margin:0;">运行记录</h2>
            <div class="row" style="gap:6px;">
              <select id="traceChannel" onchange="loadRuns()">
                <option value="">全部平台</option>
                <option value="local-webui">local-webui</option>
                <option value="qq-onebot">qq-onebot</option>
                <option value="dingtalk">dingtalk</option>
                <option value="feishu">feishu</option>
              </select>
              <button class="btn sm" onclick="loadRuns()">刷新</button>
            </div>
          </div>
          <div id="runsList"></div>
        </div>
        <div class="card" style="margin:0;">
          <h2>步骤回放明细</h2>
          <div id="runDetail" class="muted">点击左侧任意运行记录查看完整 LLM / 工具 / 护栏 / 审批链路。</div>
        </div>
      </div>
    </section>

    <!-- 11. 实时日志 -->
    <section id="tab-logs" class="tab">
      <div class="card">
        <div class="row" style="justify-content:space-between;margin-bottom:10px;">
          <div class="row">
            <h2 style="margin:0;">实时日志</h2>
            <span class="muted" id="logCountLabel">共 0 条</span>
          </div>
          <div class="row">
            <select id="logLevel" onchange="loadLogs()">
              <option value="all">全部级别</option>
              <option value="info">INFO</option>
              <option value="warn">WARN</option>
              <option value="error">ERROR</option>
            </select>
            <input id="logKeyword" placeholder="关键词过滤..." onkeydown="if(event.key==='Enter')loadLogs()" />
            <button class="btn sm" id="logPauseBtn" onclick="toggleLogPause()">暂停刷新</button>
            <button class="btn sm" onclick="loadLogs()">立即刷新</button>
            <button class="btn danger sm" onclick="clearLogs()">清空</button>
          </div>
        </div>
        <div id="logBox" class="log-box"></div>
      </div>
    </section>

    <!-- 12. 模型与安全设置 -->
    <section id="tab-settings" class="tab">
      <div class="card">
        <h2>大模型与安全设置</h2>
        <div class="grid-2">
          <div class="field"><label>运行模式</label><select id="cfgMode"><option value="demo">离线演练模式（demo · 零 Key）</option><option value="live">真实大模型模式（live）</option></select></div>
          <div class="field"><label>服务商</label><select id="cfgProvider"><option value="deepseek">DeepSeek</option><option value="openai">OpenAI 兼容</option><option value="gemini">Google Gemini</option></select></div>
          <div class="field"><label>API Base URL</label><input id="cfgBaseUrl" placeholder="https://api.deepseek.com/v1" /></div>
          <div class="field"><label>模型名</label><input id="cfgModel" placeholder="deepseek-chat" /></div>
          <div class="field"><label>API Key（留空保留原明文，绝不回传前端）</label><input id="cfgApiKey" type="password" /></div>
          <div class="field"><label>单会话日 Token 硬上限（0 表示不限）</label><input id="cfgDailyLimit" type="number" min="0" /></div>
          <div class="field"><label>采样温度 Temperature（0~2）</label><input id="cfgTemperature" type="number" step="0.05" min="0" max="2" placeholder="0.7" /></div>
          <div class="field"><label>最大输出 Token（maxOutputTokens）</label><input id="cfgMaxOutputTokens" type="number" min="64" placeholder="800" /></div>
        </div>
        <h3>Token 计费单价（用于总览与监控预估成本，元 / 百万 Token）</h3>
        <div class="grid-3">
          <div class="field"><label>输入单价（未命中缓存）</label><input id="cfgPriceIn" type="number" step="0.1" min="0" /></div>
          <div class="field"><label>输出单价</label><input id="cfgPriceOut" type="number" step="0.1" min="0" /></div>
          <div class="field"><label>缓存命中单价</label><input id="cfgPriceCache" type="number" step="0.05" min="0" /></div>
        </div>
        <div class="field"><label>管理控制台密令 adminToken（服务器部署必设）</label><input id="cfgAdminToken" type="password" placeholder="留空不修改" /></div>
        <button class="btn primary" onclick="saveSettings()">保存设置</button>
      </div>
    </section>
`;

export const WEBUI_WIZARD_HTML = `
<div id="wizardModal" class="modal-backdrop">
  <div class="modal">
    <div class="row" style="justify-content:space-between;margin-bottom:10px;">
      <h2 style="margin:0;">PinoBot 3 分钟新手配置向导</h2>
      <button class="btn sm" onclick="closeWizard()">关闭</button>
    </div>
    <div class="wizard-step">
      <strong>第 1 步：选模式 & 试跑沙箱</strong>
      <p class="muted" style="margin:6px 0 0 0;">无需 API Key，默认已在「离线演练模式」就绪。若想接入真实大模型，前往「模型与安全设置」填入 DeepSeek / OpenAI / Gemini Key 并切到 live 模式。</p>
    </div>
    <div class="wizard-step">
      <strong>第 2 步：授权一个测试文件夹</strong>
      <p class="muted" style="margin:6px 0 0 0;">前往「文件沙箱 → 授权目录」添加一个空测试目录。PinoBot 默认只允许读写白名单目录，并自动启用写前快照与同分区回收站回滚，绝不会误碰系统与 secrets 目录。</p>
    </div>
    <div class="wizard-step">
      <strong>第 3 步：接入聊天通道（钉钉 Stream / 飞书 WS / QQ OneBot）</strong>
      <ol class="muted" style="margin:6px 0 0 0;padding-left:20px;line-height:1.7;">
        <li><strong>新手推荐（钉钉 Stream）</strong>：免费个人测试团队 → 企业内部应用 → 机器人开启 Stream 模式，填入 Client ID / Secret 到「通道接入」并重连。</li>
        <li><strong>进阶拟人群聊（QQ OneBot v11）</strong>：自备 NapCat / Lagrange 正向 WebSocket 服务，在「通道接入 → 自托管协议桥接」填入 <span class="mono">ws://127.0.0.1:3001</span> 即可体验群聊攒批接话与引用回复。</li>
        <li><strong>分群控制与观测</strong>：在「人设与分群配置」按群独立覆盖开关与人设，在「总览 / 监控统计 / 实时日志」查看调用趋势与排障信息。</li>
      </ol>
    </div>
    <div class="row" style="justify-content:flex-end;margin-top:12px;">
      <button class="btn primary" onclick="closeWizard()">我知道了，开始使用</button>
    </div>
  </div>
</div>

<!-- 分群配置 4 页签大弹窗 -->
<div id="groupConfigModal" class="modal-backdrop">
  <div class="modal modal-lg">
    <div class="row" style="justify-content:space-between;gap:10px;">
      <div>
        <h2 id="gmTitle" style="margin:0;">分群独立配置</h2>
        <div class="muted" id="gmSubtitle"></div>
      </div>
      <div class="row">
        <label><input type="checkbox" id="gmEnabled" checked /> 启用该群</label>
        <button class="btn sm" onclick="closeGroupConfigModal()">关闭</button>
      </div>
    </div>

    <div class="grid-3" style="margin-top:12px;">
      <div class="field"><label>通道</label>
        <select id="gmChannel" onchange="onGmChannelChange()">
          <option value="qq-onebot">qq-onebot</option>
          <option value="dingtalk">dingtalk</option>
          <option value="feishu">feishu</option>
        </select>
      </div>
      <div class="field"><label>选择或输入群号</label>
        <input id="gmGroupId" list="gmGroupDatalist" placeholder="例如：100001" />
        <datalist id="gmGroupDatalist"></datalist>
      </div>
      <div class="field"><label>群备注名</label><input id="gmLabel" placeholder="例如：测试主群" /></div>
    </div>

    <div class="modal-tabs">
      <button class="active" data-gmpane="gm-words" onclick="switchGmTab('gm-words', this)">词表与黑白名单</button>
      <button data-gmpane="gm-mod" onclick="switchGmTab('gm-mod', this)">消息与自动管控</button>
      <button data-gmpane="gm-ai" onclick="switchGmTab('gm-ai', this)">AI 对话与节奏</button>
      <button data-gmpane="gm-style" onclick="switchGmTab('gm-style', this)">风格与表情包</button>
    </div>

    <div id="gm-words" class="modal-pane active">
      <div class="grid-2">
        <div>
          <h3 style="margin-top:0;">本群违禁词（直连 SQLite）</h3>
          <div class="row" style="margin-bottom:8px;">
            <input id="gmNewWord" placeholder="关键词" style="flex:1;" />
            <input id="gmNewWordScore" type="number" value="100" min="1" style="width:76px;" />
            <button class="btn primary sm" onclick="addGroupModWord()">添加</button>
          </div>
          <table><thead><tr><th>关键词</th><th>分值</th><th>操作</th></tr></thead><tbody id="gmWordsBody"></tbody></table>
        </div>
        <div>
          <h3 style="margin-top:0;">本群黑名单成员（直连 SQLite）</h3>
          <div class="row" style="margin-bottom:8px;">
            <input id="gmNewBlUser" placeholder="用户 ID" style="width:120px;" />
            <input id="gmNewBlReason" placeholder="原因（可选）" style="flex:1;" />
            <button class="btn primary sm" onclick="addGroupBlacklist()">拉黑</button>
          </div>
          <table><thead><tr><th>用户 ID</th><th>原因</th><th>操作</th></tr></thead><tbody id="gmBlacklistBody"></tbody></table>
        </div>
      </div>
      <div class="grid-2" style="margin-top:12px;">
        <div class="field"><label>本群强关键词（命中直处，每行 <span class="mono">词</span> 或 <span class="mono">词|分</span>）</label><textarea id="gmStrongKeywords" rows="3" placeholder="留空继承全局"></textarea></div>
        <div class="field"><label>本群白名单关键词（豁免词表拦截，每行一个）</label><textarea id="gmWhitelistKeywords" rows="3" placeholder="留空继承全局"></textarea></div>
      </div>
      <div class="field"><label>本群白名单豁免用户 ID（逗号或换行分隔）</label><input id="gmWhitelistUsers" placeholder="留空继承全局" /></div>
    </div>

    <div id="gm-mod" class="modal-pane">
      <div class="grid-3">
        <div class="field"><label>自动群管控总开关</label><select id="gmModEnabled"><option value="inherit">继承全局</option><option value="true">开启</option><option value="false">关闭</option></select></div>
        <div class="field"><label>演练模式（dryRun · 仅记录）</label><select id="gmModDryRun"><option value="inherit">继承全局</option><option value="true">开启</option><option value="false">关闭</option></select></div>
        <div class="field"><label>禁卡片消息（json/xml）</label><select id="gmModBlockCard"><option value="inherit">继承全局</option><option value="true">开启</option><option value="false">关闭</option></select></div>
        <div class="field"><label>禁合并转发（forward）</label><select id="gmModBlockForward"><option value="inherit">继承全局</option><option value="true">开启</option><option value="false">关闭</option></select></div>
        <div class="field"><label>自动撤回违规消息</label><select id="gmModAutoDelete"><option value="inherit">继承全局</option><option value="true">开启</option><option value="false">关闭</option></select></div>
        <div class="field"><label>发送违规提醒</label><select id="gmModSendNotice"><option value="inherit">继承全局</option><option value="true">开启</option><option value="false">关闭</option></select></div>
        <div class="field"><label>自动禁言</label><select id="gmModAutoMute"><option value="inherit">继承全局</option><option value="true">开启</option><option value="false">关闭</option></select></div>
        <div class="field"><label>自动踢人</label><select id="gmModAutoKick"><option value="inherit">继承全局</option><option value="true">开启</option><option value="false">关闭</option></select></div>
        <div class="field"><label>入群审核</label><select id="gmModJoinReview"><option value="inherit">继承全局</option><option value="true">开启</option><option value="false">关闭</option></select></div>
        <div class="field"><label>AI 语义管控</label><select id="gmModAiEnabled"><option value="inherit">继承全局</option><option value="true">开启</option><option value="false">关闭</option></select></div>
        <div class="field"><label>AI 允许踢人提议</label><select id="gmModAiKick"><option value="inherit">继承全局</option><option value="true">开启</option><option value="false">关闭</option></select></div>
      </div>
      <div class="grid-3">
        <div class="field"><label>违禁分阈值（留空继承）</label><input id="gmModScoreThreshold" type="number" min="1" /></div>
        <div class="field"><label>统计窗口（分钟）</label><input id="gmModWindowMinutes" type="number" min="1" /></div>
        <div class="field"><label>禁言触发次数</label><input id="gmModMuteThreshold" type="number" min="1" /></div>
        <div class="field"><label>禁言时长（分钟）</label><input id="gmModMuteMinutes" type="number" min="1" /></div>
        <div class="field"><label>踢人触发次数</label><input id="gmModKickThreshold" type="number" min="1" /></div>
      </div>
    </div>

    <div id="gm-ai" class="modal-pane">
      <div class="grid-3">
        <div class="field"><label>主动接话（AI 旁听）</label><select id="gmProactive"><option value="inherit">继承全局</option><option value="true">开启</option><option value="false">关闭</option></select></div>
        <div class="field"><label>伪随机步进开关</label><select id="gmPseudoRandom"><option value="inherit">继承全局</option><option value="true">开启</option><option value="false">关闭</option></select></div>
        <div class="field"><label>冷却提示开关</label><select id="gmCooldownNotice"><option value="inherit">继承全局</option><option value="true">开启</option><option value="false">关闭</option></select></div>
        <div class="field"><label>复读机开关</label><select id="gmRepeater"><option value="inherit">继承全局</option><option value="true">开启</option><option value="false">关闭</option></select></div>
        <div class="field"><label>自动学习记忆</label><select id="gmMemAutoLearn"><option value="inherit">继承全局</option><option value="true">开启</option><option value="false">关闭</option></select></div>
      </div>
      <div class="grid-4">
        <div class="field"><label>发言阈值（条）</label><input id="gmMsgThreshold" type="number" min="0" /></div>
        <div class="field"><label>触发概率（0~1）</label><input id="gmReplyProb" type="number" step="0.05" min="0" max="1" /></div>
        <div class="field"><label>伪随机步进</label><input id="gmPseudoStep" type="number" step="0.01" min="0" max="1" /></div>
        <div class="field"><label>最小冷却（秒）</label><input id="gmMinInterval" type="number" min="0" /></div>
      </div>
      <div class="field"><label>本群专属人设覆盖（留空继承全局人设）</label><textarea id="gmPersona" rows="4" placeholder="例如：你是群里一只简洁友善的机器人..."></textarea></div>
    </div>

    <div id="gm-style" class="modal-pane">
      <div class="grid-2">
        <div class="field"><label>表情包随机补发</label><select id="gmMemeEnabled"><option value="inherit">继承全局</option><option value="true">开启</option><option value="false">关闭</option></select></div>
        <div class="field"><label>停用全部聊天风格</label><select id="gmDisableStyleAll"><option value="inherit">继承全局</option><option value="true">禁用本群风格</option><option value="false">允许使用</option></select></div>
        <div class="field"><label>启用主风格</label><select id="gmEnablePrimaryStyle"><option value="inherit">继承全局</option><option value="true">开启</option><option value="false">关闭主风格</option></select></div>
        <div class="field"><label>本群主风格覆盖</label><select id="gmPrimaryStyleOverride"><option value="">继承全局主风格</option></select></div>
      </div>
      <div class="field"><label>本群副风格覆盖（每行：<span class="mono">style:prob:maxChars:maxLines</span>，留空继承全局）</label><textarea id="gmExtraStylesOverride" rows="3" placeholder="naruto-mobile-chat:0.3:60:3"></textarea></div>
    </div>

    <div class="row" style="justify-content:flex-end;margin-top:16px;padding-top:12px;border-top:1px solid var(--border);">
      <button class="btn" onclick="closeGroupConfigModal()">取消</button>
      <button class="btn primary" onclick="saveGroupConfigModal()">保存本群配置</button>
    </div>
  </div>
</div>

<!-- 全局违禁词与黑名单弹窗 -->
<div id="globalModModal" class="modal-backdrop">
  <div class="modal modal-lg">
    <div class="row" style="justify-content:space-between;margin-bottom:10px;">
      <h2 style="margin:0;">全局违禁词与黑名单管理</h2>
      <button class="btn sm" onclick="closeGlobalModModal()">关闭</button>
    </div>
    <div class="grid-2">
      <div>
        <h3 style="margin-top:0;">全局违禁词</h3>
        <div class="row" style="margin-bottom:8px;">
          <input id="glbNewWord" placeholder="关键词" style="flex:1;" />
          <input id="glbNewWordScore" type="number" value="100" min="1" style="width:76px;" />
          <button class="btn primary sm" onclick="addGlobalModWord()">添加</button>
        </div>
        <table><thead><tr><th>关键词</th><th>分值</th><th>操作</th></tr></thead><tbody id="glbWordsBody"></tbody></table>
      </div>
      <div>
        <h3 style="margin-top:0;">全局黑名单用户</h3>
        <div class="row" style="margin-bottom:8px;">
          <input id="glbNewBlUser" placeholder="用户 ID" style="width:120px;" />
          <input id="glbNewBlReason" placeholder="原因（可选）" style="flex:1;" />
          <button class="btn primary sm" onclick="addGlobalBlacklist()">拉黑</button>
        </div>
        <table><thead><tr><th>用户 ID</th><th>原因</th><th>操作</th></tr></thead><tbody id="glbBlacklistBody"></tbody></table>
      </div>
    </div>
  </div>
</div>
`;
