import type { ReactNode } from 'react';

interface PanelProps {
  id?: string;
  sid: string;
  title: string;
  right?: ReactNode;
  className?: string;
  ariaLabel?: string;
  children: ReactNode;
}

/** Instrument panel with corner brackets and a mono strip header. */
export function Panel({ id, sid, title, right, className, ariaLabel, children }: PanelProps) {
  return (
    <section id={id} className={className ? `panel ${className}` : 'panel'} aria-label={ariaLabel ?? title}>
      <div className="strip">
        <span className="sid">{sid}</span>
        <span className="stitle">{title}</span>
        {right ? <span className="sright">{right}</span> : null}
      </div>
      {children}
    </section>
  );
}
