import { useEffect, useState } from 'react';
import { clockIST } from '../lib/format';

/** Live ticking IST wall clock (isolated so only this node re-renders every second). */
export function IstClock() {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(t);
  }, []);
  return <b>{clockIST(now)}</b>;
}
