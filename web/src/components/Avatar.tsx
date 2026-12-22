import { useState, type CSSProperties } from 'react';

const AV_BG = [
  '#5865F2',
  '#7C6BE8',
  '#8C93FF',
  '#A78BFA',
  '#C9A7FF',
  '#FFB86B',
  '#E8925A',
  '#5EE0B8',
  '#3FBF9C',
  '#FF7EA8',
  '#E56B93',
  '#6F8AE8',
  '#B47BD9',
  '#4E8C8A',
];

function hashName(name: string): number {
  let h = 0;
  for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) >>> 0;
  return h;
}

export function colorForName(name: string): string {
  return AV_BG[hashName(name || '?') % AV_BG.length];
}

interface AvatarProps {
  name: string;
  url?: string | null;
  size?: number;
  className?: string;
}

/** Circular avatar: Discord CDN image when available, otherwise a coloured initial. */
export function Avatar({ name, url, size = 34, className }: AvatarProps) {
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const clean = (name || '?').trim() || '?';
  const initial = Array.from(clean)[0]?.toUpperCase() ?? '?';
  const bg = colorForName(clean);
  const showImg = Boolean(url) && failedUrl !== url;
  const style = { '--av-bg': bg, '--av-size': `${size}px` } as CSSProperties;
  return (
    <span className={className ? `av ${className}` : 'av'} style={style} aria-hidden="true">
      {showImg ? (
        <img
          src={url as string}
          alt=""
          loading="lazy"
          decoding="async"
          referrerPolicy="no-referrer"
          onError={() => setFailedUrl(url ?? null)}
        />
      ) : (
        initial
      )}
    </span>
  );
}
