/**
 * 平台无关的社交聊天记录结构（零 Koishi / OneBot 依赖）。
 */

import type { CanonicalMessage } from '../types';

export interface SocialChatImage {
  url?: string;
  sticker?: boolean;
}

export interface SocialChatRecord {
  id: string;
  userId: string;
  name: string;
  text: string;
  at: number;
  self?: boolean;
  command?: boolean;
  mentions?: string[];
  quote?: {
    messageId?: string;
    userId?: string;
    text?: string;
  };
  images?: SocialChatImage[];
  forwardText?: string;
}

export function truncateText(input: string, maxLen: number): string {
  const s = String(input || '');
  if (maxLen <= 0 || s.length <= maxLen) return s;
  return `${s.slice(0, maxLen)}…`;
}

export function canonicalToSocialRecord(msg: CanonicalMessage): SocialChatRecord {
  const images: SocialChatImage[] = [];
  for (const att of msg.attachments || []) {
    if (att.kind === 'image' || att.kind === 'sticker') {
      images.push({
        url: att.url,
        sticker: att.kind === 'sticker' || att.isSticker === true,
      });
    }
  }
  const hasRealText = Boolean(String(msg.text || '').trim());
  const stickerOnlyText = !hasRealText && images.some((i) => i.sticker) ? '[表情]' : '';
  const photoOnlyText = !hasRealText && !stickerOnlyText && images.some((i) => !i.sticker) ? '[图片]' : '';
  return {
    id: msg.messageId,
    userId: msg.sender.id,
    name: msg.sender.displayName || msg.sender.id,
    text: String(msg.text || stickerOnlyText || photoOnlyText),
    at: msg.timestamp || Date.now(),
    self: Boolean(msg.sender.isBot),
    command: /^\/[a-z0-9\u4e00-\u9fff]/i.test(String(msg.text || '').trim()),
    mentions: [...(msg.mentionedUserIds || [])],
    quote: msg.quote
      ? {
          messageId: msg.quote.messageId,
          userId: msg.quote.senderId,
          text: msg.quote.text,
        }
      : undefined,
    images: images.length > 0 ? images : undefined,
  };
}
