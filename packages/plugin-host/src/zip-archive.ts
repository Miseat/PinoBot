/**
 * 零第三方依赖标准 PKZIP 打包与安全解压工具（基于 Node 内置 node:zlib）。
 *
 * 安全防护：
 * - Zip-Slip 拦截：拒绝绝对路径、盘符、反斜杠越界与 `..` 父级目录段；
 * - Zip-Bomb 拦截：限制文件数量（默认 64）与解压总字节数（默认 10MB）。
 */

import * as zlib from 'node:zlib';

export interface ZipEntryInput {
  name: string;
  content: Buffer | string;
}

export interface ZipEntryOutput {
  name: string;
  content: Buffer;
}

const CRC32_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i += 1) {
  let c = i;
  for (let k = 0; k < 8; k += 1) {
    c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  }
  CRC32_TABLE[i] = c >>> 0;
}

function crc32(buf: Buffer): number {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    crc = CRC32_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function sanitizeZipPath(raw: string): string {
  const normalized = String(raw || '').replace(/\\/g, '/').replace(/^\/+/, '');
  if (!normalized) throw new Error('ZIP 条目路径为空');
  if (/^[a-zA-Z]:/.test(normalized) || normalized.includes('\0')) {
    throw new Error(`ZIP_SLIP_BLOCKED: 非法条目路径 "${raw}"`);
  }
  const parts = normalized.split('/');
  if (parts.some((p) => p === '..')) {
    throw new Error(`ZIP_SLIP_BLOCKED: 拒绝含 .. 的越界路径 "${raw}"`);
  }
  return parts.filter((p) => p && p !== '.').join('/');
}

export function createZipBuffer(entries: ZipEntryInput[]): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const safeName = sanitizeZipPath(entry.name);
    const nameBuf = Buffer.from(safeName, 'utf8');
    const rawBuf = Buffer.isBuffer(entry.content) ? entry.content : Buffer.from(entry.content, 'utf8');
    const compressed = zlib.deflateRawSync(rawBuf);
    const crc = crc32(rawBuf);

    // Local File Header (30 bytes)
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4); // version needed
    lh.writeUInt16LE(0x0800, 6); // UTF-8 flag
    lh.writeUInt16LE(8, 8); // deflate
    lh.writeUInt16LE(0, 10);
    lh.writeUInt16LE(0, 12);
    lh.writeUInt32LE(crc, 14);
    lh.writeUInt32LE(compressed.length, 18);
    lh.writeUInt32LE(rawBuf.length, 22);
    lh.writeUInt16LE(nameBuf.length, 26);
    lh.writeUInt16LE(0, 28);

    localParts.push(lh, nameBuf, compressed);

    // Central Directory Header (46 bytes)
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0);
    ch.writeUInt16LE(20, 4);
    ch.writeUInt16LE(20, 6);
    ch.writeUInt16LE(0x0800, 8); // UTF-8 flag
    ch.writeUInt16LE(8, 10); // deflate
    ch.writeUInt16LE(0, 12);
    ch.writeUInt16LE(0, 14);
    ch.writeUInt32LE(crc, 16);
    ch.writeUInt32LE(compressed.length, 20);
    ch.writeUInt32LE(rawBuf.length, 24);
    ch.writeUInt16LE(nameBuf.length, 28);
    ch.writeUInt16LE(0, 30);
    ch.writeUInt16LE(0, 32);
    ch.writeUInt16LE(0, 34);
    ch.writeUInt16LE(0, 36);
    ch.writeUInt32LE(0, 38);
    ch.writeUInt32LE(offset, 42);
    centralParts.push(ch, nameBuf);

    offset += lh.length + nameBuf.length + compressed.length;
  }

  const centralDirBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralDirBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralDirBuf, eocd]);
}

export function extractZipBuffer(
  zipBuf: Buffer,
  limits: { maxFiles?: number; maxTotalBytes?: number } = {},
): ZipEntryOutput[] {
  const maxFiles = Math.max(1, limits.maxFiles ?? 64);
  const maxTotalBytes = Math.max(1024, limits.maxTotalBytes ?? 10 * 1024 * 1024);

  if (!Buffer.isBuffer(zipBuf) || zipBuf.length < 22) {
    throw new Error('无效的 ZIP 归档文件');
  }

  // 从末尾定位 End of Central Directory (0x06054b50)
  const searchStart = Math.max(0, zipBuf.length - 65557);
  let eocdOffset = -1;
  for (let i = zipBuf.length - 22; i >= searchStart; i -= 1) {
    if (zipBuf.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) throw new Error('无效 ZIP：未找到 EOCD 目录尾');

  const totalEntries = zipBuf.readUInt16LE(eocdOffset + 10);
  const cdOffset = zipBuf.readUInt32LE(eocdOffset + 16);
  if (totalEntries > maxFiles) {
    throw new Error(`ZIP_BOMB_BLOCKED: 文件数量 ${totalEntries} 超过上限 ${maxFiles}`);
  }

  const out: ZipEntryOutput[] = [];
  let cursor = cdOffset;
  let totalUncompressed = 0;

  for (let i = 0; i < totalEntries; i += 1) {
    if (cursor + 46 > zipBuf.length || zipBuf.readUInt32LE(cursor) !== 0x02014b50) {
      throw new Error('ZIP 中央目录损坏');
    }
    const method = zipBuf.readUInt16LE(cursor + 10);
    const expectedCrc = zipBuf.readUInt32LE(cursor + 16);
    const compSize = zipBuf.readUInt32LE(cursor + 20);
    const nameLen = zipBuf.readUInt16LE(cursor + 28);
    const extraLen = zipBuf.readUInt16LE(cursor + 30);
    const commentLen = zipBuf.readUInt16LE(cursor + 32);
    const localHeaderOffset = zipBuf.readUInt32LE(cursor + 42);

    const rawName = zipBuf.subarray(cursor + 46, cursor + 46 + nameLen).toString('utf8');
    cursor += 46 + nameLen + extraLen + commentLen;

    // 跳过目录条目
    if (rawName.endsWith('/')) continue;
    const safeName = sanitizeZipPath(rawName);

    if (localHeaderOffset + 30 > zipBuf.length || zipBuf.readUInt32LE(localHeaderOffset) !== 0x04034b50) {
      throw new Error(`ZIP 本地文件头损坏: ${safeName}`);
    }
    const lhNameLen = zipBuf.readUInt16LE(localHeaderOffset + 26);
    const lhExtraLen = zipBuf.readUInt16LE(localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + lhNameLen + lhExtraLen;
    const compSlice = zipBuf.subarray(dataStart, dataStart + compSize);

    let content: Buffer;
    if (method === 0) {
      content = Buffer.from(compSlice);
    } else if (method === 8) {
      const remaining = Math.max(1, maxTotalBytes - totalUncompressed + 1);
      content = zlib.inflateRawSync(compSlice, { maxOutputLength: remaining });
    } else {
      throw new Error(`不支持的 ZIP 压缩算法: ${method}`);
    }

    totalUncompressed += content.length;
    if (totalUncompressed > maxTotalBytes) {
      throw new Error(`ZIP_BOMB_BLOCKED: 解压体积超过上限 ${maxTotalBytes} 字节`);
    }
    if (crc32(content) !== expectedCrc) {
      throw new Error(`ZIP 校验和失败: ${safeName}`);
    }
    out.push({ name: safeName, content });
  }

  return out;
}
