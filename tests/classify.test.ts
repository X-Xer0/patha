import { describe, expect, it } from 'vitest';
import {
  attachmentKind,
  classifyMessageMedia,
  countLinks,
  embedKind,
  emojiKey,
  extractLinks,
  isRangeKey,
  messageBucket,
} from '../server/src/classify.js';

describe('messageBucket', () => {
  it('prioritises slash and context-menu commands', () => {
    expect(messageBucket(20, false, false)).toBe('command');
    expect(messageBucket(23, false, false)).toBe('command');
    expect(messageBucket(20, true, true)).toBe('command');
  });

  it('treats native replies and referenced messages as replies', () => {
    expect(messageBucket(19, false, false)).toBe('reply');
    expect(messageBucket(0, true, false)).toBe('reply');
    expect(messageBucket(0, true, true)).toBe('reply');
  });

  it('buckets other non-default types as system', () => {
    expect(messageBucket(7, false, false)).toBe('system');
    expect(messageBucket(6, true, true)).toBe('system');
    expect(messageBucket(1, false, false)).toBe('system');
  });

  it('separates attachments from plain text', () => {
    expect(messageBucket(0, false, true)).toBe('attachment');
    expect(messageBucket(0, false, false)).toBe('text');
  });

  it('buckets stickers, embeds and links in priority order', () => {
    expect(messageBucket(0, false, false, false, false, true)).toBe('sticker');
    expect(messageBucket(0, false, false, true)).toBe('embed');
    expect(messageBucket(0, false, false, false, true)).toBe('link');
    expect(messageBucket(0, false, false, true, true)).toBe('embed');
    expect(messageBucket(0, false, false, false, true, true)).toBe('sticker');
    expect(messageBucket(0, false, true, true, true, true)).toBe('attachment');
    expect(messageBucket(0, true, true, true, true, true)).toBe('reply');
    expect(messageBucket(20, false, false, true, true, true)).toBe('command');
  });
});

describe('attachmentKind', () => {
  it('classifies images, GIFs, videos, audio and other files from MIME types', () => {
    expect(attachmentKind({ contentType: 'image/png', name: 'photo.png' })).toBe('image');
    expect(attachmentKind({ contentType: 'image/jpeg; charset=binary', name: 'photo.jpg' })).toBe('image');
    expect(attachmentKind({ contentType: 'image/gif', name: 'anim.gif' })).toBe('gif');
    expect(attachmentKind({ contentType: 'video/mp4', name: 'clip.mp4' })).toBe('video');
    expect(attachmentKind({ contentType: 'audio/mpeg', name: 'song.mp3' })).toBe('audio');
    expect(attachmentKind({ contentType: 'application/ogg', name: 'voice.oga' })).toBe('audio');
    expect(attachmentKind({ contentType: 'application/pdf', name: 'rules.pdf' })).toBe('file');
  });

  it('falls back to filenames when MIME is missing or generic', () => {
    expect(attachmentKind({ name: 'photo.WEBP' })).toBe('image');
    expect(attachmentKind({ filename: 'loop.GIF' })).toBe('gif');
    expect(attachmentKind({ contentType: 'application/octet-stream', filename: 'clip.webm' })).toBe('video');
    expect(attachmentKind({ contentType: null, name: 'memo.opus?download=1' })).toBe('audio');
    expect(attachmentKind({ contentType: 'application/octet-stream', name: 'archive.zip' })).toBe('file');
  });
});

describe('embedKind', () => {
  it('detects media inside embeds', () => {
    expect(embedKind({ type: 'gifv' })).toBe('gif');
    expect(embedKind({ type: 'link', url: 'https://tenor.com/view/abc' })).toBe('gif');
    expect(embedKind({ type: 'image', image: { url: 'https://cdn.example/a.png' } })).toBe('image');
    expect(embedKind({ type: 'rich', image: { url: 'https://cdn.example/b.webp' } })).toBe('image');
    expect(embedKind({ type: 'video', video: { url: 'https://cdn.example/v.mp4' } })).toBe('video');
    expect(embedKind({ type: 'link', video: { url: 'https://cdn.example/v.mp4' } })).toBe('video');
    expect(embedKind({ type: 'audio' })).toBe('audio');
    expect(embedKind({ type: 'rich', thumbnail: { url: 'https://cdn.example/thumb.png' } })).toBeNull();
    expect(embedKind({ type: 'link', url: 'https://example.com' })).toBeNull();
  });
});

describe('extractLinks', () => {
  it('finds bare URLs, www links, Markdown links and angle-bracket links', () => {
    expect(extractLinks('look https://example.com/a?b=1.')).toEqual(['https://example.com/a?b=1']);
    expect(extractLinks('see [docs](https://discord.com/developers/docs)')).toEqual(['https://discord.com/developers/docs']);
    expect(extractLinks('visit www.example.com/x')).toEqual(['www.example.com/x']);
    expect(extractLinks('<https://example.com/path>')).toEqual(['https://example.com/path']);
    expect(extractLinks('nothing here')).toEqual([]);
    expect(extractLinks(null)).toEqual([]);
  });

  it('trims trailing punctuation and unbalanced parentheses', () => {
    expect(extractLinks('see (https://en.wikipedia.org/wiki/Foo_(bar))!')).toEqual([
      'https://en.wikipedia.org/wiki/Foo_(bar)',
    ]);
    expect(extractLinks('(https://example.com/a)')).toEqual(['https://example.com/a']);
  });

  it('counts Discord invites once even when they look like regular URLs', () => {
    expect(extractLinks('join discord.gg/patha or https://discord.com/invite/xyz')).toEqual([
      'discord.gg/patha',
      'https://discord.com/invite/xyz',
    ]);
    expect(extractLinks('https://discord.gg/patha')).toEqual(['https://discord.gg/patha']);
    expect(countLinks('a https://x.test b https://x.test')).toBe(2);
  });
});

describe('classifyMessageMedia', () => {
  it('counts every attachment kind and direct media links', () => {
    const counts = classifyMessageMedia({
      content: 'https://example.com/page and https://cdn.example.com/a.png',
      attachments: [
        { contentType: 'image/png', name: 'a.png' },
        { contentType: 'image/jpeg', name: 'b.jpg' },
        { contentType: 'video/mp4', name: 'c.mp4' },
        { contentType: 'image/gif', name: 'd.gif' },
        { contentType: 'audio/mpeg', name: 'e.mp3' },
        { contentType: 'application/pdf', name: 'f.pdf' },
      ],
      embeds: [],
    });
    expect(counts).toEqual({
      attachmentCount: 6,
      imageCount: 3,
      videoCount: 1,
      gifCount: 1,
      audioCount: 1,
      fileCount: 1,
      stickerCount: 0,
      embedCount: 0,
      linkCount: 2,
    });
  });

  it('counts embeds without double counting the link that produced them', () => {
    const counts = classifyMessageMedia({
      content: 'look https://tenor.com/view/abc and https://example.com/post',
      attachments: [],
      embeds: [
        { type: 'gifv', url: 'https://tenor.com/view/abc', video: { url: 'https://media.tenor.com/abc.mp4' } },
        { type: 'image', url: 'https://example.com/post', image: { url: 'https://example.com/post.png' } },
      ],
    });
    expect(counts).toEqual({
      attachmentCount: 0,
      imageCount: 1,
      videoCount: 0,
      gifCount: 1,
      audioCount: 0,
      fileCount: 0,
      stickerCount: 0,
      embedCount: 2,
      linkCount: 2,
    });
  });

  it('detects direct media URLs even without embeds, plus stickers', () => {
    const counts = classifyMessageMedia({
      content:
        'https://x.test/pic.webp https://x.test/clip.mp4 https://x.test/sound.mp3 https://x.test/anim.gif https://x.test/doc.pdf https://giphy.com/gifs/abc',
      attachments: [],
      embeds: [],
      stickerCount: 2,
    });
    expect(counts).toMatchObject({
      attachmentCount: 0,
      imageCount: 1,
      videoCount: 1,
      gifCount: 2,
      audioCount: 1,
      fileCount: 0,
      stickerCount: 2,
      embedCount: 0,
      linkCount: 6,
    });
  });

  it('supports numeric metadata fallbacks and clamps bad sticker counts', () => {
    const counts = classifyMessageMedia({ attachments: 2, embeds: 1, stickerCount: -3 });
    expect(counts).toMatchObject({
      attachmentCount: 2,
      fileCount: 2,
      embedCount: 1,
      stickerCount: 0,
      linkCount: 0,
    });
  });
});

describe('emojiKey', () => {
  it('keeps Unicode emoji as their glyph', () => {
    expect(emojiKey({ id: null, name: '🔥' })).toEqual({ key: '🔥', name: '🔥', id: null });
  });

  it('uses id and name for custom emoji', () => {
    expect(emojiKey({ id: '123456789', name: 'catjam' })).toEqual({
      key: '123456789:catjam',
      name: 'catjam',
      id: '123456789',
    });
  });
});

describe('isRangeKey', () => {
  it('accepts only the four supported ranges', () => {
    for (const key of ['7d', '30d', '90d', 'all']) expect(isRangeKey(key)).toBe(true);
    for (const key of ['1d', '30', '', 'ALL', '7D']) expect(isRangeKey(key)).toBe(false);
  });
});
