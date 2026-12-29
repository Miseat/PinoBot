/**
 * 静态索引插件市场客户端（registry.json + SHA-256 强制校验 + 防 Zip-Slip 解包 + .zip 导入导出）。
 */

import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { PluginHost } from './plugin-host';
import { validatePluginManifest } from './static-validator';
import type { LoadedPluginInfo, MarketplaceCatalog, MarketplaceRegistryEntry, PluginPermission } from './types';
import { createZipBuffer, extractZipBuffer } from './zip-archive';

export interface MarketplaceClientOptions {
  host: PluginHost;
  /** 本地 registry.json 文件路径或 https:// 远程地址 */
  registryLocation: string;
}

function sha256Hex(buf: Buffer): string {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

export class PluginMarketplaceClient {
  private readonly host: PluginHost;
  private readonly registryLocation: string;

  constructor(options: MarketplaceClientOptions) {
    this.host = options.host;
    this.registryLocation = options.registryLocation;
  }

  private isRemote(loc: string): boolean {
    return /^https?:\/\//i.test(loc);
  }

  async fetchCatalog(): Promise<MarketplaceCatalog> {
    if (this.isRemote(this.registryLocation)) {
      const res = await fetch(this.registryLocation);
      if (!res.ok) throw new Error(`拉取插件市场索引失败: HTTP ${res.status}`);
      return (await res.json()) as MarketplaceCatalog;
    }
    if (!fs.existsSync(this.registryLocation)) {
      return { version: 1, updatedAt: new Date().toISOString(), plugins: [] };
    }
    return JSON.parse(fs.readFileSync(this.registryLocation, 'utf8')) as MarketplaceCatalog;
  }

  private async fetchZipBytes(entry: MarketplaceRegistryEntry): Promise<Buffer> {
    if (this.isRemote(entry.downloadUrl)) {
      const res = await fetch(entry.downloadUrl);
      if (!res.ok) throw new Error(`下载插件包失败: HTTP ${res.status}`);
      return Buffer.from(await res.arrayBuffer());
    }
    const baseDir = path.dirname(this.registryLocation);
    const localZipPath = path.resolve(baseDir, entry.downloadUrl);
    if (!fs.existsSync(localZipPath)) {
      throw new Error(`找不到本地市场插件包: ${entry.downloadUrl}`);
    }
    return fs.readFileSync(localZipPath);
  }

  async installFromRegistry(
    pluginId: string,
    opts: { confirmedPermissions: PluginPermission[] },
  ): Promise<{ plugin: LoadedPluginInfo; entry: MarketplaceRegistryEntry; sha256: string }> {
    const catalog = await this.fetchCatalog();
    const entry = catalog.plugins.find((p) => p.id === pluginId);
    if (!entry) throw new Error(`插件市场中未找到插件: ${pluginId}`);

    const confirmed = new Set<string>(opts.confirmedPermissions || []);
    const missingPerms = entry.permissions.filter((p) => !confirmed.has(p));
    if (missingPerms.length > 0) {
      throw new Error(`PERMISSION_NOT_CONFIRMED: 安装前需用户确认全部权限：${missingPerms.join(', ')}`);
    }

    const zipBuf = await this.fetchZipBytes(entry);
    const actualSha = sha256Hex(zipBuf);
    if (!entry.sha256 || actualSha.toLowerCase() !== entry.sha256.toLowerCase()) {
      throw new Error(`SHA256_MISMATCH: 插件包校验失败（期望 ${entry.sha256}，实际 ${actualSha}），已拒绝安装`);
    }

    const plugin = await this.installZipBuffer(zipBuf, 'market');
    return { plugin, entry, sha256: actualSha };
  }

  async installZipBuffer(zipBuf: Buffer, source: 'market' | 'local-zip' = 'local-zip'): Promise<LoadedPluginInfo> {
    const entries = extractZipBuffer(zipBuf);
    const manifestEntry = entries.find((e) => e.name === 'manifest.json');
    if (!manifestEntry) {
      throw new Error('插件 ZIP 缺少根目录 manifest.json');
    }
    const mRes = validatePluginManifest(JSON.parse(manifestEntry.content.toString('utf8')));
    if (!mRes.ok || !mRes.manifest) {
      throw new Error(`插件 manifest 非法: ${mRes.errors.join('；')}`);
    }
    const manifest = mRes.manifest;

    // 先解压到同级临时目录执行静态校验 + Dry-Run，通过后才替换落盘
    const stageDir = path.join(this.host.pluginsDir, `.stage_${manifest.id}_${Date.now()}`);
    fs.mkdirSync(stageDir, { recursive: true });
    try {
      for (const e of entries) {
        const dest = path.resolve(stageDir, e.name);
        if (!dest.startsWith(stageDir + path.sep)) {
          throw new Error(`ZIP_SLIP_BLOCKED: ${e.name}`);
        }
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.writeFileSync(dest, e.content);
      }

      const dryRes = await this.host.dryRunPlugin(stageDir);
      if (!dryRes.ok) {
        throw new Error(`插件干跑验证未通过：${dryRes.errors.join('；')}`);
      }

      const targetDir = path.join(this.host.pluginsDir, manifest.id);
      if (fs.existsSync(targetDir)) {
        this.host.createSnapshot(manifest.id, 'before-upgrade');
      } else {
        fs.mkdirSync(targetDir, { recursive: true });
      }
      for (const e of entries) {
        const dest = path.resolve(targetDir, e.name);
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.writeFileSync(dest, e.content);
      }
      return await this.host.loadPlugin(manifest.id, { installedFrom: source, forceEnable: true });
    } finally {
      fs.rmSync(stageDir, { recursive: true, force: true });
    }
  }

  exportPluginZip(pluginId: string): { fileName: string; buffer: Buffer; sha256: string } {
    const dir = path.join(this.host.pluginsDir, pluginId);
    if (!fs.existsSync(dir)) throw new Error(`插件不存在: ${pluginId}`);
    const entries: Array<{ name: string; content: Buffer }> = [];
    const walk = (cur: string): void => {
      for (const ent of fs.readdirSync(cur, { withFileTypes: true })) {
        if (ent.name === '.snapshots' || ent.name === 'node_modules') continue;
        const full = path.join(cur, ent.name);
        if (ent.isDirectory()) walk(full);
        else entries.push({ name: path.relative(dir, full).replace(/\\/g, '/'), content: fs.readFileSync(full) });
      }
    };
    walk(dir);
    const buffer = createZipBuffer(entries);
    return {
      fileName: `${pluginId}.zip`,
      buffer,
      sha256: sha256Hex(buffer),
    };
  }
}
