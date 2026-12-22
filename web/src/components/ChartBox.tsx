import { useEffect, useRef } from 'react';
import { attachTip, type ChartResult } from '../lib/charts';

interface ChartBoxProps {
  chart: ChartResult;
  className?: string;
}

/** Renders a chart SVG string and wires the shared hover tooltip. */
export function ChartBox({ chart, className }: ChartBoxProps) {
  const ref = useRef<HTMLDivElement>(null);
  const { svg, tip } = chart;

  useEffect(() => {
    const el = ref.current;
    if (!el || !tip) return undefined;
    const svgEl = el.querySelector('svg');
    if (!svgEl) return undefined;
    return attachTip(el, svgEl as SVGSVGElement, tip);
  }, [svg, tip]);

  return (
    <div
      ref={ref}
      className={className ? `chart-wrap ${className}` : 'chart-wrap'}
      dangerouslySetInnerHTML={{ __html: svg }}
    />
  );
}
