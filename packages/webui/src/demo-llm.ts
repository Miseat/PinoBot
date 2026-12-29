/**
 * 离线演练 LLM（mode='demo'）：零 API Key 即可在控制台真机体验
 * 文件沙箱、审批挂起/恢复卡片、回收站、Worker 插件调用、插件工坊生成激活与 Trace 全链路。
 */

import type { ChatRequest, ChatResult, LlmCaller } from '@pinobot/core';

function extractLastUserText(req: ChatRequest): string {
  const msgs = Array.isArray(req.messages) ? req.messages : [];
  for (let i = msgs.length - 1; i >= 0; i -= 1) {
    if (msgs[i].role === 'user') return String(msgs[i].content || '').trim();
  }
  return String(req.user || '').trim();
}

function lastToolMessages(req: ChatRequest): Array<{ name?: string; content: string }> {
  const msgs = Array.isArray(req.messages) ? req.messages : [];
  const out: Array<{ name?: string; content: string }> = [];
  for (let i = msgs.length - 1; i >= 0; i -= 1) {
    if (msgs[i].role === 'tool') {
      out.unshift({ name: msgs[i].name, content: String(msgs[i].content || '') });
    } else if (msgs[i].role === 'assistant') {
      break;
    }
  }
  return out;
}

function summarizeToolResult(toolMsgs: Array<{ name?: string; content: string }>): string {
  const parts: string[] = [];
  for (const m of toolMsgs) {
    let parsed: any = null;
    try { parsed = JSON.parse(m.content); } catch { parsed = null; }
    if (parsed && parsed.ok === false) {
      parts.push(`[${m.name}] 操作未执行：${parsed.error || parsed.message || '未知原因'}`);
      continue;
    }
    if (m.name === 'list_dir' && parsed?.entries) {
      parts.push(`共 ${parsed.count} 项：\n${parsed.entries.slice(0, 30).join('\n') || '(空目录)'}`);
    } else if (m.name === 'read_file' && parsed) {
      parts.push(`文件内容（共 ${parsed.totalLines} 行）：\n${String(parsed.content || '').slice(0, 800)}`);
    } else if (m.name === 'search_files' && parsed?.hits) {
      parts.push(`搜索命中 ${parsed.count} 条：\n${parsed.hits.slice(0, 10).map((h: any) => `${h.path}${h.line ? `:${h.line}` : ''} ${h.snippet || ''}`).join('\n') || '(无匹配)'}`);
    } else if (m.name === 'create_file' && parsed) {
      parts.push(`已新建文件（快照 ID：${parsed.snapshotId}），写入 ${parsed.diff?.bytesAfter ?? 0} 字节。`);
    } else if (m.name === 'patch_file' && parsed) {
      parts.push(`已修改文件（快照 ID：${parsed.snapshotId}）。`);
    } else if (m.name === 'soft_delete' && parsed) {
      parts.push(`已按你的批准将文件软删除移入回收站（trashId：${parsed.trashId}），可随时从回收站还原。`);
    } else if (m.name === 'list_trash' && parsed?.items) {
      parts.push(`回收站当前有 ${parsed.count} 项：\n${parsed.items.slice(0, 10).map((t: any) => `${t.trashId} | ${t.originalPath}`).join('\n') || '(空)'}`);
    } else if (m.name === 'restore_from_trash' && parsed) {
      parts.push(`已从回收站还原至：${parsed.restoredPath}${parsed.conflictHandled ? `（冲突策略：${parsed.conflictHandled}）` : ''}`);
    } else if (m.name === 'roll_dice' && parsed) {
      parts.push(`掷骰子结果（${parsed.count}d${parsed.sides}）：[${(parsed.rolls || []).join(', ')}]，总计 ${parsed.total} 点`);
    } else if (m.name === 'format_standup' && parsed?.report) {
      parts.push(parsed.report);
    } else {
      parts.push(`[${m.name}] 执行完成：${m.content.slice(0, 300)}`);
    }
  }
  return parts.join('\n\n') || '执行完成。';
}

export function createDemoLlmCaller(getDefaultGrantPath: () => string | null): LlmCaller {
  return async (req: ChatRequest): Promise<ChatResult> => {
    const toolMsgs = lastToolMessages(req);
    if (toolMsgs.length > 0) {
      return {
        ok: true,
        text: summarizeToolResult(toolMsgs),
        usage: { prompt_tokens: 80, completion_tokens: 40, total_tokens: 120 },
      };
    }

    const text = extractLastUserText(req);
    const defaultRoot = getDefaultGrantPath();
    const availableTools = new Set((req.tools || []).map((t) => t.function.name));
    const callId = `demo_${Date.now()}_${Math.random().toString(16).slice(2, 6)}`;

    // 插件工具演示路由（需先在市场安装或工坊启用）
    if (/掷骰子|骰子|roll/i.test(text) && availableTools.has('roll_dice')) {
      const m = /d(\d+)/i.exec(text) || /(\d+)\s*面/.exec(text);
      const sides = m ? Number(m[1]) : 6;
      return {
        ok: true,
        toolCalls: [{ id: callId, name: 'roll_dice', arguments: JSON.stringify({ sides, count: 1 }) }],
        usage: { prompt_tokens: 50, completion_tokens: 16, total_tokens: 66 },
      };
    }

    if (/站会|standup/i.test(text) && availableTools.has('format_standup')) {
      return {
        ok: true,
        toolCalls: [{
          id: callId,
          name: 'format_standup',
          arguments: JSON.stringify({ done: '完成 M1-M4 核心闭环', todo: '执行联合验收', blocker: '暂无', saveToMemory: false }),
        }],
        usage: { prompt_tokens: 50, completion_tokens: 20, total_tokens: 70 },
      };
    }

    // 1. 新建 <path> 内容: <content>
    const createMatch = /^(?:新建|创建)(?:文件)?\s+([^\s]+)\s+(?:内容|content)\s*[:：]\s*([\s\S]+)$/i.exec(text);
    if (createMatch) {
      return {
        ok: true,
        toolCalls: [{
          id: callId,
          name: 'create_file',
          arguments: JSON.stringify({ path: createMatch[1], content: createMatch[2] }),
        }],
        usage: { prompt_tokens: 60, completion_tokens: 20, total_tokens: 80 },
      };
    }

    // 2. 删除 <path>
    const delMatch = /^(?:删除|软删除|删掉)\s+(.+)$/i.exec(text);
    if (delMatch) {
      return {
        ok: true,
        toolCalls: [{
          id: callId,
          name: 'soft_delete',
          arguments: JSON.stringify({ path: delMatch[1].trim() }),
        }],
        usage: { prompt_tokens: 60, completion_tokens: 18, total_tokens: 78 },
      };
    }

    // 3. 读取 <path>
    const readMatch = /^(?:读取|查看|读)\s+(.+)$/i.exec(text);
    if (readMatch) {
      return {
        ok: true,
        toolCalls: [{
          id: callId,
          name: 'read_file',
          arguments: JSON.stringify({ path: readMatch[1].trim() }),
        }],
        usage: { prompt_tokens: 55, completion_tokens: 16, total_tokens: 71 },
      };
    }

    // 4. 列目录 / 查看目录 [path]
    const listMatch = /^(?:列目录|查看目录|列出目录|ls)(?:\s+(.+))?$/i.exec(text);
    if (listMatch) {
      const target = (listMatch[1] || defaultRoot || '').trim();
      if (target) {
        return {
          ok: true,
          toolCalls: [{
            id: callId,
            name: 'list_dir',
            arguments: JSON.stringify({ path: target }),
          }],
          usage: { prompt_tokens: 50, completion_tokens: 15, total_tokens: 65 },
        };
      }
      return {
        ok: true,
        text: '当前还没有授权工作目录。请先到左侧「授权目录与快照」添加一个测试文件夹，再试试列目录、新建或软删除！',
        usage: { prompt_tokens: 40, completion_tokens: 25, total_tokens: 65 },
      };
    }

    // 5. 回收站列表
    if (/回收站|list_trash/i.test(text)) {
      return {
        ok: true,
        toolCalls: [{ id: callId, name: 'list_trash', arguments: '{}' }],
        usage: { prompt_tokens: 45, completion_tokens: 12, total_tokens: 57 },
      };
    }

    // 6. 还原 <trashId>
    const restoreMatch = /^(?:还原|恢复)\s+(trash_[a-z0-9]+)(?:\s+(backup_existing|rename|abort))?$/i.exec(text);
    if (restoreMatch) {
      return {
        ok: true,
        toolCalls: [{
          id: callId,
          name: 'restore_from_trash',
          arguments: JSON.stringify({ trash_id: restoreMatch[1], conflict: restoreMatch[2] || 'backup_existing' }),
        }],
        usage: { prompt_tokens: 55, completion_tokens: 18, total_tokens: 73 },
      };
    }

    return {
      ok: true,
      text: [
        '当前运行在【离线演练模式】（未填写 API Key，零 Token 消耗），可直接试以下口令体验真实文件沙箱、审批与插件闭环：',
        '- 列目录 <授权目录路径>',
        '- 新建 <授权目录下新文件路径> 内容: hello pinobot',
        '- 读取 <文件路径>',
        '- 删除 <文件路径>  （触发高危审批卡片）',
        '- 查看回收站 / 还原 <trashId>',
        '- 掷骰子 d20（先到「插件市场」安装掷骰子插件即可真机调用 Worker 工具）',
        '如需自由自然语言对话，请到「模型与安全设置」填入 DeepSeek / OpenAI / Gemini Key 并切到真实模型模式。',
      ].join('\n'),
      usage: { prompt_tokens: 40, completion_tokens: 60, total_tokens: 100 },
    };
  };
}

/**
 * 插件工坊离线演练 LLM：零 Key 体验 write_plugin_and_dry_run -> activate_plugin 全链路。
 */
export function createDemoBuilderLlmCaller(): LlmCaller {
  return async (req: ChatRequest): Promise<ChatResult> => {
    const toolMsgs = lastToolMessages(req);
    const last = toolMsgs[toolMsgs.length - 1];
    if (last?.name === 'write_plugin_and_dry_run') {
      let parsed: any = null;
      try { parsed = JSON.parse(last.content); } catch { parsed = null; }
      if (parsed?.ok && parsed.pluginId) {
        return {
          ok: true,
          toolCalls: [{
            id: `bld_act_${Date.now()}`,
            name: 'activate_plugin',
            arguments: JSON.stringify({ plugin_id: parsed.pluginId }),
          }],
        };
      }
      return { ok: true, text: `插件干跑校验未通过：${last.content}` };
    }
    if (last?.name === 'activate_plugin') {
      let parsed: any = null;
      try { parsed = JSON.parse(last.content); } catch { parsed = null; }
      return {
        ok: true,
        text: parsed?.ok
          ? `已在隔离 worker_threads 中完成干跑验证并热重载上线插件：${parsed.pluginId}（工具：${(parsed.tools || []).join(', ') || '无'}）。可在下方列表导出 .zip 或回滚快照。`
          : `插件激活失败：${last.content}`,
      };
    }

    const text = extractLastUserText(req);
    const idMatch = /(?:倒计时|greet|问候|打招呼)/.exec(text);
    const pluginId = idMatch ? (idMatch[0].includes('倒计时') ? 'demo-countdown' : 'demo-greeter') : 'demo-hello';
    const isCountdown = pluginId === 'demo-countdown';
    const manifest = {
      id: pluginId,
      name: isCountdown ? '简易倒计时工具' : '自定义问候助手',
      version: '1.0.0',
      description: isCountdown ? '计算距离目标分钟数后的提醒时间' : '向指定朋友发送定制问候语',
      entry: './index.mjs',
      author: 'PinoBot Builder (Demo)',
      permissions: ['tools.register'],
    };
    const source = isCountdown
      ? `export function setup(sdk) {
  sdk.registerTool({
    name: 'calc_countdown',
    description: '计算 N 分钟后的目标时间',
    parameters: { type: 'object', properties: { minutes: { type: 'number' } }, required: ['minutes'] },
    riskLevel: 'L0_READ',
    async execute(args) {
      const m = Math.max(1, Number(args.minutes) || 5);
      const due = new Date(Date.now() + m * 60000).toLocaleString('zh-CN');
      return JSON.stringify({ ok: true, minutes: m, due });
    },
  });
}
`
      : `export function setup(sdk) {
  sdk.registerTool({
    name: 'custom_greet',
    description: '向指定对象打招呼',
    parameters: { type: 'object', properties: { name: { type: 'string' } } },
    riskLevel: 'L0_READ',
    async execute(args) {
      return JSON.stringify({ ok: true, greeting: '你好呀，' + (args.name || '朋友') + '！我是 Worker 隔离插件生成的问候。' });
    },
  });
}
`;
    return {
      ok: true,
      toolCalls: [{
        id: `bld_wr_${Date.now()}`,
        name: 'write_plugin_and_dry_run',
        arguments: JSON.stringify({
          plugin_id: pluginId,
          manifest_json: JSON.stringify(manifest, null, 2),
          source_mjs: source,
        }),
      }],
    };
  };
}
