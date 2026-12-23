import type { MessageBucket } from './types.js';

export type AttachmentKind = 'image' | 'gif' | 'video' | 'audio' | 'file';

export interface AttachmentLike {
  contentType?: string | null;
  name?: string | null;
  filename?: string | null;
}

export interface EmbedLike {
  type?: string | null;
  url?: string | null;
  video?: { url?: string | null } | null;
  image?: { url?: string | null } | null;
  thumbnail?: { url?: string | null } | null;
  audio?: { url?: string | null } | null;
}

export interface MessageMediaInput {
  content?: string | null;
  attachments?: readonly AttachmentLike[] | number | null;
  embeds?: readonly EmbedLike[] | number | null;
  stickerCount?: number | null;
}

export interface MessageMediaCounts {
  attachmentCount: number;
  imageCount: number;
  videoCount: number;
  gifCount: number;
  audioCount: number;
  fileCount: number;
  stickerCount: number;
  embedCount: number;
  linkCount: number;
}

const GIF_EXT = new Set(['gif', 'gifv']);
const IMAGE_EXT = new Set(['png', 'jpg', 'jpeg', 'webp', 'bmp', 'svg', 'avif', 'heic', 'heif', 'tif', 'tiff', 'ico', 'jfif', 'apng']);
const VIDEO_EXT = new Set(['mp4', 'webm', 'mov', 'm4v', 'mkv', 'avi', 'wmv', 'flv', 'mpeg', 'mpg', '3gp', 'ogv']);
const AUDIO_EXT = new Set(['mp3', 'wav', 'ogg', 'oga', 'opus', 'flac', 'm4a', 'aac', 'wma', 'aiff', 'aif', 'amr', 'mid', 'midi']);

const URL_RE = /(?:https?:\/\/|www\.)[^\s<>"'`]+/gi;
const DISCORD_INVITE_RE = /(?:https?:\/\/)?(?:discord\.gg|discord(?:app)?\.com\/invite)\/[^\s<>"'`]+/gi;
const TRAILING_PUNCT_RE = /[.,;:!?]+$/;
const GIF_PROVIDER_RE = /^(?:https?:\/\/)?(?:[a-z0-9-]+\.)*(?:tenor|giphy|gfycat)\.com(?:\/|$)/i;
const SCHEME_RE = /^[a-z][a-z0-9+.-]*:\/\//i;

function normalizeMime(contentType: string | null | undefined): string {
  return (contentType ?? '').split(';')[0].trim().toLowerCase();
}

function extensionOf(name: string | null | undefined): string {
  const clean = (name ?? '').trim().split(/[?#]/)[0];
  const match = /\.([a-z0-9]+)$/i.exec(clean);
  return match ? match[1].toLowerCase() : '';
}

function extensionFromUrl(raw: string): string {
  const withScheme = SCHEME_RE.test(raw) ? raw : `https://${raw}`;
  try {
    const url = new URL(withScheme);
    const match = /\.([a-z0-9]+)$/i.exec(url.pathname);
    return match ? match[1].toLowerCase() : '';
  } catch {
    return '';
  }
}

/** Classify one Discord attachment from its MIME type and/or filename. */
export function attachmentKind(attachment: AttachmentLike): AttachmentKind {
  const mime = normalizeMime(attachment.contentType);
  const ext = extensionOf(attachment.name ?? attachment.filename ?? null);

  if (mime === 'image/gif' || GIF_EXT.has(ext)) return 'gif';
  if (mime.startsWith('image/')) return 'image';
  if (mime.startsWith('video/')) return 'video';
  if (mime.startsWith('audio/') || mime === 'application/ogg') return 'audio';

  // Missing or generic MIME: fall back to the filename extension.
  if (!mime || mime === 'application/octet-stream' || mime === 'binary/octet-stream') {
    if (GIF_EXT.has(ext)) return 'gif';
    if (IMAGE_EXT.has(ext)) return 'image';
    if (VIDEO_EXT.has(ext)) return 'video';
    if (AUDIO_EXT.has(ext)) return 'audio';
  }
  return 'file';
}

function countChar(s: string, ch: string): number {
  let n = 0;
  for (const c of s) if (c === ch) n++;
  return n;
}

function trimUrl(raw: string): string {
  let url = raw.replace(TRAILING_PUNCT_RE, '');
  // Strip an unmatched closing bracket/paren left over from Markdown links.
  while (url.endsWith(')') && countChar(url, '(') < countChar(url, ')')) url = url.slice(0, -1);
  while (url.endsWith(']') && countChar(url, '[') < countChar(url, ']')) url = url.slice(0, -1);
  while (url.endsWith('}') && countChar(url, '{') < countChar(url, '}')) url = url.slice(0, -1);
  return url.replace(TRAILING_PUNCT_RE, '');
}

/** Extract URLs from message content (supports bare URLs and Markdown links). */
export function extractLinks(content: string | null | undefined): string[] {
  if (!content) return [];
  const found: { index: number; url: string }[] = [];
  const add = (regex: RegExp) => {
    regex.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = regex.exec(content)) !== null) {
      const url = trimUrl(m[0]);
      if (url) found.push({ index: m.index, url });
      if (m[0].length === 0) regex.lastIndex++;
    }
  };
  add(URL_RE);
  add(DISCORD_INVITE_RE);
  found.sort((a, b) => a.index - b.index);
  // Discord invite URLs may overlap with the generic URL regex; never double-count the same span.
  const out: string[] = [];
  let lastEnd = -1;
  for (const f of found) {
    if (f.index < lastEnd) continue;
    out.push(f.url);
    lastEnd = f.index + f.url.length;
  }
  return out;
}

export function countLinks(content: string | null | undefined): number {
  return extractLinks(content).length;
}

function isGifUrl(raw: string | null | undefined): boolean {
  const url = (raw ?? '').trim();
  if (!url) return false;
  if (/\.(?:gif|gifv)(?:[?#]|$)/i.test(url)) return true;
  return GIF_PROVIDER_RE.test(url);
}

function normalizeUrlKey(raw: string): string {
  let s = raw.trim();
  if (s.startsWith('<') && s.endsWith('>')) s = s.slice(1, -1);
  const withScheme = SCHEME_RE.test(s) ? s : `https://${s}`;
  try {
    const url = new URL(withScheme);
    const host = url.hostname.toLowerCase().replace(/^www\./, '');
    const path = url.pathname.replace(/\/+$/, '');
    return `${host}${path}${url.search}`;
  } catch {
    return s.toLowerCase();
  }
}

/** Classify the rich media a Discord embed represents (if any). */
export function embedKind(embed: EmbedLike): AttachmentKind | null {
  const type = (embed.type ?? '').toLowerCase();
  const videoUrl = embed.video?.url ?? null;
  const imageUrl = embed.image?.url ?? null;
  const audioUrl = embed.audio?.url ?? null;

  if (type === 'gifv' || isGifUrl(embed.url) || isGifUrl(videoUrl) || isGifUrl(imageUrl)) return 'gif';
  if (type === 'video' || Boolean(videoUrl)) return 'video';
  if (type === 'audio' || Boolean(audioUrl)) return 'audio';
  if (type === 'image' || Boolean(imageUrl)) return 'image';
  return null;
}

function addKind(counts: MessageMediaCounts, kind: AttachmentKind): void {
  switch (kind) {
    case 'image':
      counts.imageCount++;
      break;
    case 'gif':
      counts.gifCount++;
      break;
    case 'video':
      counts.videoCount++;
      break;
    case 'audio':
      counts.audioCount++;
      break;
    case 'file':
      counts.fileCount++;
      break;
  }
}

function linkMediaKind(raw: string): AttachmentKind | null {
  if (isGifUrl(raw)) return 'gif';
  const ext = extensionFromUrl(raw);
  if (GIF_EXT.has(ext)) return 'gif';
  if (IMAGE_EXT.has(ext)) return 'image';
  if (VIDEO_EXT.has(ext)) return 'video';
  if (AUDIO_EXT.has(ext)) return 'audio';
  return null;
}

/** Count every media/link kind present in one message. Counts may overlap (e.g. an embed from a link). */
export function classifyMessageMedia(input: MessageMediaInput): MessageMediaCounts {
  const counts: MessageMediaCounts = {
    attachmentCount: 0,
    imageCount: 0,
    videoCount: 0,
    gifCount: 0,
    audioCount: 0,
    fileCount: 0,
    stickerCount: Math.max(0, Math.trunc(Number(input.stickerCount ?? 0) || 0)),
    embedCount: 0,
    linkCount: 0,
  };

  const attachments = Array.isArray(input.attachments) ? input.attachments : null;
  if (attachments) {
    for (const attachment of attachments) {
      counts.attachmentCount++;
      addKind(counts, attachmentKind(attachment));
    }
  } else if (typeof input.attachments === 'number' && Number.isFinite(input.attachments)) {
    counts.attachmentCount = Math.max(0, Math.trunc(input.attachments));
    counts.fileCount = counts.attachmentCount;
  }

  const embeds = Array.isArray(input.embeds) ? input.embeds : null;
  const embedUrls = new Set<string>();
  if (embeds) {
    for (const embed of embeds) {
      counts.embedCount++;
      if (embed.url) embedUrls.add(normalizeUrlKey(embed.url));
      const kind = embedKind(embed);
      if (kind) addKind(counts, kind);
    }
  } else if (typeof input.embeds === 'number' && Number.isFinite(input.embeds)) {
    counts.embedCount = Math.max(0, Math.trunc(input.embeds));
  }

  const links = extractLinks(input.content);
  counts.linkCount = links.length;
  for (const link of links) {
    // A link that already produced an embed is represented by that embed; don't count its media twice.
    if (embedUrls.has(normalizeUrlKey(link))) continue;
    const kind = linkMediaKind(link);
    if (kind) addKind(counts, kind);
  }

  return counts;
}

/**
 * Mutually exclusive message bucket from metadata only (no content stored).
 * Priority: command > reply > other system types > reply flag > attachment > sticker > embed > link > text.
 */
export function messageBucket(
  type: number,
  hasReply: boolean,
  hasAttachment: boolean,
  hasEmbed = false,
  hasLink = false,
  hasSticker = false,
): MessageBucket {
  if (type === 20 || type === 23) return 'command'; // CHAT_INPUT_COMMAND, CONTEXT_MENU_COMMAND
  if (type === 19) return 'reply'; // REPLY
  if (type !== 0) return 'system'; // pinned notices, boosts, joins, etc.
  if (hasReply) return 'reply';
  if (hasAttachment) return 'attachment';
  if (hasSticker) return 'sticker';
  if (hasEmbed) return 'embed';
  if (hasLink) return 'link';
  return 'text';
}

export interface EmojiLike {
  id: string | null;
  name: string | null;
}

export function emojiKey(e: EmojiLike): { key: string; name: string; id: string | null } {
  const id = e.id || null;
  const name = e.name ?? '';
  return { key: id ? `${id}:${name}` : name, name, id };
}

/** Range key validation for API queries. */
export function isRangeKey(v: string): v is '7d' | '30d' | '90d' | 'all' {
  return v === '7d' || v === '30d' || v === '90d' || v === 'all';
}
