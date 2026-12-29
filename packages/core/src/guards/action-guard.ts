/**
 * 防“嘴上执行”幻觉护栏（零外部依赖）。
 *
 * 拦截模型未真正调用对应工具（或工具业务返回 `{ ok: false }`），
 * 却声称“已创建/已修改/已删除/已恢复文件/已联网搜索/已保存记忆”的虚假回复。
 */

import type { ToolTraceEntry } from '../types';

export type ActionGuardKind =
  | 'none'
  | 'file_create'
  | 'file_patch'
  | 'file_delete'
  | 'file_restore'
  | 'web'
  | 'memory_save'
  | 'plugin_write';

export interface UnverifiedClaimResult {
  claimed: boolean;
  actionKind: ActionGuardKind;
  requiredTools: string[];
}

const NEGATION_RE =
  /(?:没法|无法|不能|没能|未能|还没?|并未|并没有|没|未|不会|暂不|不|别|不要|失败|权限不足|没有权限|需要审批|等待审批|待审批|等待你?确认|请先确认|已中止|已拒绝|冲突).{0,10}(?:创建|新建|写入|修改|改好|更新|删除|删掉|删了|移入回收站|恢复|还原|回滚|搜|查|打开|保存|记入|记住|启用|安装|编写|写好)/;

const FILE_DELETE_CLAIM_RE =
  /(?:已经?|已帮你?|已为你?).{0,16}(?:删除|删掉|删了|移入回收站|放进回收站|丢进回收站)|(?:文件|配置|文档).{0,8}(?:已经?|已)(?:删除|删掉|删了|移入回收站)/;

const FILE_RESTORE_CLAIM_RE =
  /(?:已经?|已帮你?|已为你?).{0,16}(?:从回收站)?(?:恢复|还原|回滚)(?:了|完成|成功)?/;

const FILE_PATCH_CLAIM_RE =
  /(?:已经?|已帮你?|已为你?).{0,16}(?:把|将).{0,12}(?:文件|配置|代码|文档|内容).{0,6}(?:修改|改好|更新|替换|编辑)|(?:已经?|已帮你?|已为你?)(?:修改|改好|更新|替换|编辑)(?:了|完成|成功)?.{0,12}(?:文件|配置|代码|文档|内容)|(?:文件|配置|代码|文档).{0,8}(?:已经?|已)(?:修改|改好|更新)(?:了|完成|成功)?/;

const FILE_CREATE_CLAIM_RE =
  /(?:已经?|已帮你?|已为你?).{0,16}(?:把|将).{0,12}(?:文件|配置|脚本|文档).{0,6}(?:创建|新建|生成|写入)|(?:已经?|已帮你?|已为你?)(?:创建|新建|生成|写入)(?:了|完成|成功)?.{0,12}(?:文件|配置|脚本|文档)|(?:文件|配置|脚本|文档).{0,8}(?:已经?|已)(?:创建|新建|生成|写入)(?:了|完成|成功)?/;

const WEB_CLAIM_RE =
  /(?:我刚|刚才|刚刚|已经?).{0,6}(?:帮你?|为你?)?(?:联网搜(?:了|过|一下)?|上网搜(?:了|过|一下)?|搜索了网页|打开(?:了)?(?:这个|那个)?网页|读取了(?:这个|那个)?网页)/;

const MEMORY_SAVE_CLAIM_RE =
  /(?:已经?|已)(?:帮你?|为你?)?(?:记[入进下录存]|写[入进]|存[入进]|保存).{0,8}(?:记忆库?|长期记忆|档案)/;

const PLUGIN_WRITE_CLAIM_RE =
  /(?:已经?|已帮你?|已为你?).{0,14}(?:写好|编写|创建|生成|修改|更新|修复|启用|热重载|上线)(?:了|完成|成功)?.{0,10}插件/;

/** 判定一条工具调用记录是否业务层真正成功（拦截 ok=true 但业务 JSON 为 `{ ok: false }` 的伪成功） */
export function isToolTraceSucceeded(entry: ToolTraceEntry | null | undefined): boolean {
  if (!entry || !entry.ok) return false;
  const snippet = String(entry.resultSnippet || '').trim();
  if (snippet.startsWith('{')) {
    if (/^\{\s*"ok"\s*:\s*false\b/.test(snippet)) return false;
    try {
      const parsed = JSON.parse(snippet);
      if (parsed && typeof parsed === 'object' && parsed.ok === false) return false;
    } catch {
      // 摘要可能截断，已通过前缀正则判断
    }
  }
  return true;
}

export function detectUnverifiedActionClaim(
  replyText: string,
  traces: ToolTraceEntry[],
): UnverifiedClaimResult {
  const text = String(replyText || '').trim();
  if (!text || NEGATION_RE.test(text)) {
    return { claimed: false, actionKind: 'none', requiredTools: [] };
  }

  const succeeded = new Set(traces.filter(isToolTraceSucceeded).map((t) => t.name));

  const checks: Array<{ kind: ActionGuardKind; re: RegExp; tools: string[] }> = [
    { kind: 'file_restore', re: FILE_RESTORE_CLAIM_RE, tools: ['restore_from_trash', 'rollback_snapshot'] },
    { kind: 'file_delete', re: FILE_DELETE_CLAIM_RE, tools: ['soft_delete'] },
    { kind: 'file_patch', re: FILE_PATCH_CLAIM_RE, tools: ['patch_file', 'create_file'] },
    { kind: 'file_create', re: FILE_CREATE_CLAIM_RE, tools: ['create_file', 'patch_file'] },
    { kind: 'web', re: WEB_CLAIM_RE, tools: ['web_search', 'read_webpage'] },
    { kind: 'memory_save', re: MEMORY_SAVE_CLAIM_RE, tools: ['save_memory'] },
    { kind: 'plugin_write', re: PLUGIN_WRITE_CLAIM_RE, tools: ['write_plugin_and_dry_run', 'activate_plugin'] },
  ];

  for (const item of checks) {
    if (!item.re.test(text)) continue;
    const matched = item.tools.some((name) => succeeded.has(name));
    if (!matched) {
      return { claimed: true, actionKind: item.kind, requiredTools: item.tools };
    }
  }

  return { claimed: false, actionKind: 'none', requiredTools: [] };
}
