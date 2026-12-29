/**
 * 插件 Manifest 与源码静态安全校验器（加载前与插件工坊干跑前置关卡）。
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { ALL_PLUGIN_PERMISSIONS, type PluginManifest, type PluginPermission } from './types';

export interface StaticValidationResult {
  ok: boolean;
  manifest?: PluginManifest;
  errors: string[];
  warnings: string[];
}

const VALID_ID_RE = /^[a-z0-9][a-z0-9-_]{1,47}$/;
const VALID_PERMISSIONS = new Set<string>(ALL_PLUGIN_PERMISSIONS);

const FORBIDDEN_PATTERNS: Array<{ re: RegExp; reason: string }> = [
  { re: /\b(?:from\s+['"](?:node:)?child_process['"]|require\s*\(\s*['"](?:node:)?child_process['"]\s*\)|import\s*\(\s*['"](?:node:)?child_process['"]\s*\))/g, reason: '禁止导入 child_process 执行系统命令' },
  { re: /\b(?:from\s+['"](?:node:)?worker_threads['"]|require\s*\(\s*['"](?:node:)?worker_threads['"]\s*\)|import\s*\(\s*['"](?:node:)?worker_threads['"]\s*\))/g, reason: '禁止嵌套创建 worker_threads' },
  { re: /\b(?:from\s+['"](?:node:)?vm['"]|require\s*\(\s*['"](?:node:)?vm['"]\s*\)|import\s*\(\s*['"](?:node:)?vm['"]\s*\))/g, reason: '禁止导入 node:vm' },
  { re: /\b(?:from\s+['"](?:node:)?fs(?:\/promises)?['"]|require\s*\(\s*['"](?:node:)?fs(?:\/promises)?['"]\s*\)|import\s*\(\s*['"](?:node:)?fs(?:\/promises)?['"]\s*\))/g, reason: '禁止直接导入 fs，请改用 sdk.workspace 受控沙箱 API' },
  { re: /\b(?:from\s+['"](?:node:)?(?:net|tls|dgram|dns)['"]|require\s*\(\s*['"](?:node:)?(?:net|tls|dgram|dns)['"]\s*\))/g, reason: '禁止直接导入底层网络模块 net/tls/dgram/dns' },
  { re: /\bprocess\s*\.\s*(?:exit|kill|binding|dlopen|chdir)\b/g, reason: '禁止调用危险 process.* 接口' },
  { re: /\beval\s*\(/g, reason: '禁止使用 eval()' },
  { re: /\bnew\s+Function\s*\(/g, reason: '禁止使用 new Function()' },
];

function stripComments(source: string): string {
  return String(source || '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:\\])\/\/[^\n]*/g, '$1');
}

export function validatePluginManifest(raw: unknown): { ok: boolean; manifest?: PluginManifest; errors: string[] } {
  const errors: string[] = [];
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, errors: ['manifest.json 必须是合法 JSON 对象'] };
  }
  const obj = raw as Record<string, any>;
  const id = String(obj.id || '').trim();
  if (!VALID_ID_RE.test(id)) {
    errors.push(`manifest.id 非法（需匹配 ${VALID_ID_RE}）: "${id}"`);
  }
  const name = String(obj.name || '').trim();
  if (!name) errors.push('manifest.name 不能为空');
  const version = String(obj.version || '').trim();
  if (!version) errors.push('manifest.version 不能为空');
  const description = String(obj.description || '').trim();
  const entry = String(obj.entry || './index.mjs').trim() || './index.mjs';
  if (entry.includes('..') || path.isAbsolute(entry)) {
    errors.push(`manifest.entry 不得跳出插件目录: "${entry}"`);
  }

  const rawPerms = Array.isArray(obj.permissions) ? obj.permissions : [];
  const permissions: PluginPermission[] = [];
  for (const p of rawPerms) {
    const ps = String(p || '').trim();
    if (!VALID_PERMISSIONS.has(ps)) {
      errors.push(`manifest.permissions 含未知权限: "${ps}"`);
    } else if (!permissions.includes(ps as PluginPermission)) {
      permissions.push(ps as PluginPermission);
    }
  }

  if (errors.length > 0) return { ok: false, errors };
  return {
    ok: true,
    errors: [],
    manifest: {
      id,
      name,
      version,
      description,
      entry,
      permissions,
      author: obj.author ? String(obj.author) : undefined,
      homepage: obj.homepage ? String(obj.homepage) : undefined,
      sha256: obj.sha256 ? String(obj.sha256) : undefined,
    },
  };
}

export function scanPluginSource(source: string, fileLabel = 'index.mjs'): { errors: string[]; warnings: string[] } {
  const errors: string[] = [];
  const warnings: string[] = [];
  const cleaned = stripComments(source);
  for (const rule of FORBIDDEN_PATTERNS) {
    rule.re.lastIndex = 0;
    if (rule.re.test(cleaned)) {
      errors.push(`[${fileLabel}] 静态安全拦截：${rule.reason}`);
    }
  }
  if (/\bwhile\s*\(\s*true\s*\)/.test(cleaned) || /\bfor\s*\(\s*;\s*;\s*\)/.test(cleaned)) {
    warnings.push(`[${fileLabel}] 检测到疑似无条件死循环结构，运行时将受看门狗超时强杀保护`);
  }
  return { errors, warnings };
}

export function staticValidatePlugin(pluginDir: string): StaticValidationResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  const manifestPath = path.join(pluginDir, 'manifest.json');
  if (!fs.existsSync(manifestPath)) {
    return { ok: false, errors: ['缺少 manifest.json'], warnings };
  }
  let rawManifest: unknown;
  try {
    rawManifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  } catch (err: any) {
    return { ok: false, errors: [`manifest.json JSON 解析失败: ${err?.message || err}`], warnings };
  }

  const mRes = validatePluginManifest(rawManifest);
  if (!mRes.ok || !mRes.manifest) {
    return { ok: false, errors: mRes.errors, warnings };
  }

  const manifest = mRes.manifest;
  const resolvedRoot = path.resolve(pluginDir);
  const entryPath = path.resolve(resolvedRoot, manifest.entry);
  if (!entryPath.startsWith(resolvedRoot + path.sep)) {
    return { ok: false, errors: [`入口文件越出插件目录: ${manifest.entry}`], warnings };
  }
  if (!fs.existsSync(entryPath)) {
    return { ok: false, errors: [`入口文件不存在: ${manifest.entry}`], warnings };
  }

  // 扫描插件目录内所有 .mjs / .js 文件（跳过 .snapshots）
  const scanDir = (dir: string): void => {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      if (ent.name === '.snapshots' || ent.name === 'node_modules') continue;
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        scanDir(full);
      } else if (/\.(?:mjs|js|cjs)$/i.test(ent.name)) {
        const src = fs.readFileSync(full, 'utf8');
        const rel = path.relative(resolvedRoot, full);
        const sRes = scanPluginSource(src, rel);
        errors.push(...sRes.errors);
        warnings.push(...sRes.warnings);
      }
    }
  };
  scanDir(resolvedRoot);

  return { ok: errors.length === 0, manifest, errors, warnings };
}
