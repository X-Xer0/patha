/**
 * Small dependency-free SVG chart builders (adapted from the design prototype).
 * Each builder returns SVG markup plus the geometry needed to drive the hover tooltip.
 */

export function esc(s: unknown): string {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string);
}

export function niceMax(v: number): number {
  if (v <= 0) return 1;
  const exp = Math.pow(10, Math.floor(Math.log10(v)));
  const f = v / exp;
  const nf = f <= 1 ? 1 : f <= 1.2 ? 1.2 : f <= 1.5 ? 1.5 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 3 ? 3 : f <= 4 ? 4 : f <= 5 ? 5 : f <= 6 ? 6 : f <= 8 ? 8 : 10;
  return nf * exp;
}

function xLabels(labels: string[], count: number): { i: number; l: string }[] {
  if (labels.length <= count) return labels.map((l, i) => ({ i, l }));
  const idxs: number[] = [];
  for (let k = 0; k < count; k++) idxs.push(Math.round((k * (labels.length - 1)) / (count - 1)));
  return [...new Set(idxs)].map((i) => ({ i, l: labels[i] }));
}

function defaultCompact(v: number): string {
  return Math.round(v).toLocaleString('en-US');
}

export interface TipCtx {
  labels: string[];
  values: number[];
  x: (i: number) => number;
  y: (v: number) => number;
  W: number;
  H: number;
  padT: number;
  ih: number;
  color: string;
  format: (v: number) => string;
  unit: string;
}

export interface ChartResult {
  svg: string;
  tip: TipCtx | null;
  dataCount: number;
}

export interface LineOpts {
  values: number[];
  labels: string[];
  fullLabels?: string[];
  width?: number;
  height?: number;
  padL?: number;
  padR?: number;
  padT?: number;
  padB?: number;
  color?: string;
  fillOpacity?: number;
  strokeWidth?: number;
  yTicks?: number;
  xTickCount?: number;
  yFormat?: (v: number) => string;
  tipFormat?: (v: number) => string;
  tipUnit?: string;
  showPeak?: boolean;
  showAvg?: boolean;
  peakLabel?: string | null;
  avgLabel?: string | null;
  smooth?: boolean;
  ariaLabel?: string;
  max?: number;
  tip?: boolean;
  gridDash?: boolean;
}

export function lineChartSvg(o: LineOpts): ChartResult {
  const W = o.width ?? 920;
  const H = o.height ?? 300;
  const padL = o.padL ?? 46;
  const padR = o.padR ?? 20;
  const padT = o.padT ?? 34;
  const padB = o.padB ?? 34;
  const color = o.color ?? 'var(--peri)';
  const yTicks = o.yTicks ?? 4;
  const xTickCount = o.xTickCount ?? 5;
  const yFormat = o.yFormat ?? ((v: number) => defaultCompact(v));
  const tipFormat = o.tipFormat ?? ((v: number) => Math.round(v).toLocaleString('en-US'));
  const tipUnit = o.tipUnit ?? '';
  const showPeak = o.showPeak ?? true;
  const showAvg = o.showAvg ?? true;
  const fill = true;
  const strokeWidth = o.strokeWidth ?? 2;
  const vals = o.values;
  const n = vals.length;
  if (n === 0) return { svg: '', tip: null, dataCount: 0 };

  const iw = W - padL - padR;
  const ih = H - padT - padB;
  const maxVal = Math.max(...vals);
  const max = o.max ?? niceMax(maxVal * 1.08);
  const X = (i: number) => padL + (n === 1 ? iw / 2 : (i * iw) / (n - 1));
  const Y = (v: number) => padT + ih * (1 - v / max);
  const pts: [number, number][] = vals.map((v, i) => [X(i), Y(v)]);

  function path(ptsArr: [number, number][]): string {
    if (!ptsArr.length) return '';
    let s = 'M' + ptsArr[0][0].toFixed(1) + ',' + ptsArr[0][1].toFixed(1);
    for (let i = 1; i < ptsArr.length; i++) {
      const p0 = ptsArr[i - 1];
      const p1 = ptsArr[i];
      if (o.smooth) {
        const mx = (p0[0] + p1[0]) / 2;
        s += ' C' + mx.toFixed(1) + ',' + p0[1].toFixed(1) + ' ' + mx.toFixed(1) + ',' + p1[1].toFixed(1) + ' ' + p1[0].toFixed(1) + ',' + p1[1].toFixed(1);
      } else s += ' L' + p1[0].toFixed(1) + ',' + p1[1].toFixed(1);
    }
    return s;
  }

  const gid = 'pg' + Math.random().toString(36).slice(2, 9);
  const peakIdx = vals.indexOf(maxVal);
  const avg = vals.reduce((a, b) => a + b, 0) / n;
  let svg = `<svg class="chart" viewBox="0 0 ${W} ${H}" preserveAspectRatio="xMidYMid meet" role="img" aria-label="${esc(o.ariaLabel ?? 'Trend chart')}">`;
  svg += `<defs><linearGradient id="${gid}" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" style="stop-color:${color};stop-opacity:${o.fillOpacity ?? 0.22}"/><stop offset="100%" style="stop-color:${color};stop-opacity:0"/></linearGradient></defs>`;

  for (let k = 0; k <= yTicks; k++) {
    const y = padT + (ih * k) / yTicks;
    const v = max * (1 - k / yTicks);
    svg += `<line class="grid-line" x1="${padL}" x2="${W - padR}" y1="${y.toFixed(1)}" y2="${y.toFixed(1)}"/>`;
    svg += `<text class="axis-label" x="${padL - 8}" y="${(y + 4).toFixed(1)}" text-anchor="end">${esc(yFormat(v))}</text>`;
  }
  xLabels(o.labels, xTickCount).forEach((t) => {
    svg += `<text class="axis-label" x="${X(t.i).toFixed(1)}" y="${H - 10}" text-anchor="middle">${esc(t.l)}</text>`;
  });

  if (showAvg && avg > 0) {
    const y = Y(avg);
    svg += `<line class="avg-line" x1="${padL}" x2="${W - padR}" y1="${y.toFixed(1)}" y2="${y.toFixed(1)}"/>`;
    if (o.avgLabel) {
      svg += `<text class="avg-label" x="${W - padR - 2}" y="${(y - 7).toFixed(1)}" text-anchor="end">${esc(o.avgLabel)}</text>`;
    }
  }

  const line = path(pts);
  if (fill && n > 1) {
    svg += `<path class="area" d="${line} L${pts[n - 1][0].toFixed(1)},${(padT + ih).toFixed(1)} L${pts[0][0].toFixed(1)},${(padT + ih).toFixed(1)} Z" fill="url(#${gid})"/>`;
  }
  if (n === 1) {
    svg += `<circle class="line" cx="${pts[0][0].toFixed(1)}" cy="${pts[0][1].toFixed(1)}" r="4" fill="none" style="stroke:${color};stroke-width:${strokeWidth}"/>`;
  } else {
    svg += `<path class="line" d="${line}" fill="none" style="stroke:${color};stroke-width:${strokeWidth};stroke-linejoin:round;stroke-linecap:round"/>`;
  }

  if (showPeak && maxVal > 0) {
    const px = pts[peakIdx][0];
    const py = pts[peakIdx][1];
    const right = px > W * 0.72;
    const tx = right ? px - 12 : px + 12;
    const anchor = right ? 'end' : 'start';
    svg += `<line class="peak-rule" x1="${px.toFixed(1)}" x2="${px.toFixed(1)}" y1="${(py + 5).toFixed(1)}" y2="${(padT + ih).toFixed(1)}"/>`;
    svg += `<circle class="peak-dot" cx="${px.toFixed(1)}" cy="${py.toFixed(1)}" r="4"/><circle class="peak-halo" cx="${px.toFixed(1)}" cy="${py.toFixed(1)}" r="8"/>`;
    if (o.peakLabel) {
      svg += `<text class="peak-label" x="${tx.toFixed(1)}" y="${Math.max(14, py - 10).toFixed(1)}" text-anchor="${anchor}">${esc(o.peakLabel)}</text>`;
    }
  }

  const bw = iw / Math.max(1, n - 1);
  svg += '<g class="hits">';
  vals.forEach((_v, i) => {
    svg += `<rect x="${(X(i) - bw / 2).toFixed(1)}" y="${padT}" width="${Math.max(2, bw).toFixed(1)}" height="${ih}" fill="transparent" data-i="${i}"/>`;
  });
  svg += '</g></svg>';

  const tip: TipCtx | null =
    o.tip === false
      ? null
      : {
          labels: o.fullLabels ?? o.labels,
          values: vals,
          x: X,
          y: Y,
          W,
          H,
          padT,
          ih,
          color,
          format: tipFormat,
          unit: tipUnit,
        };
  return { svg, tip, dataCount: n };
}

export interface BarOpts {
  values: number[];
  labels: string[];
  fullLabels?: string[];
  width?: number;
  height?: number;
  padL?: number;
  padR?: number;
  padT?: number;
  padB?: number;
  color?: string;
  peakColor?: string;
  yTicks?: number;
  xTickCount?: number;
  yFormat?: (v: number) => string;
  tipFormat?: (v: number) => string;
  tipUnit?: string;
  barRatio?: number;
  radius?: number;
  highlightPeak?: boolean;
  ariaLabel?: string;
  tip?: boolean;
}

export function barChartSvg(o: BarOpts): ChartResult {
  const W = o.width ?? 920;
  const H = o.height ?? 240;
  const padL = o.padL ?? 42;
  const padR = o.padR ?? 16;
  const padT = o.padT ?? 22;
  const padB = o.padB ?? 34;
  const color = o.color ?? 'var(--peach)';
  const yTicks = o.yTicks ?? 3;
  const xTickCount = o.xTickCount ?? 5;
  const yFormat = o.yFormat ?? ((v: number) => defaultCompact(v));
  const tipFormat = o.tipFormat ?? ((v: number) => Math.round(v).toLocaleString('en-US'));
  const tipUnit = o.tipUnit ?? '';
  const vals = o.values;
  const n = vals.length;
  if (n === 0) return { svg: '', tip: null, dataCount: 0 };
  const iw = W - padL - padR;
  const ih = H - padT - padB;
  const maxVal = Math.max(...vals);
  const max = niceMax(Math.max(maxVal, 0.0001) * 1.08);
  const step = iw / n;
  const bw = Math.max(2, step * (o.barRatio ?? 0.62));
  const Y = (v: number) => padT + ih * (1 - v / max);

  let svg = `<svg class="chart" viewBox="0 0 ${W} ${H}" preserveAspectRatio="xMidYMid meet" role="img" aria-label="${esc(o.ariaLabel ?? 'Bar chart')}">`;
  for (let k = 0; k <= yTicks; k++) {
    const y = padT + (ih * k) / yTicks;
    const v = max * (1 - k / yTicks);
    svg += `<line class="grid-line" x1="${padL}" x2="${W - padR}" y1="${y.toFixed(1)}" y2="${y.toFixed(1)}"/>`;
    svg += `<text class="axis-label" x="${padL - 8}" y="${(y + 4).toFixed(1)}" text-anchor="end">${esc(yFormat(v))}</text>`;
  }
  vals.forEach((v, i) => {
    const x = padL + i * step + (step - bw) / 2;
    const y = Y(v);
    const h = padT + ih - y;
    const isPeak = o.highlightPeak && maxVal > 0 && v === maxVal;
    svg += `<rect class="bar${isPeak ? ' bar-peak' : ''}" x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${bw.toFixed(1)}" height="${Math.max(1, h).toFixed(1)}" rx="${o.radius ?? 0}" style="fill:${isPeak ? o.peakColor ?? color : color}"/>`;
  });
  xLabels(o.labels, xTickCount).forEach((t) => {
    const x = padL + t.i * step + step / 2;
    svg += `<text class="axis-label" x="${x.toFixed(1)}" y="${H - 10}" text-anchor="middle">${esc(t.l)}</text>`;
  });
  svg += '</svg>';

  const X = (i: number) => padL + i * step + step / 2;
  const tip: TipCtx | null =
    o.tip === false
      ? null
      : {
          labels: o.fullLabels ?? o.labels,
          values: vals,
          x: X,
          y: Y,
          W,
          H,
          padT,
          ih,
          color,
          format: tipFormat,
          unit: tipUnit,
        };
  return { svg, tip, dataCount: n };
}

export function sparklineSvg(values: number[], color: string, w = 78, h = 24): string {
  if (values.length === 0) return '';
  const max = Math.max(...values);
  const min = Math.min(...values);
  const range = max - min || 1;
  const pts = values.map((v, i) => {
    const x = values.length === 1 ? w / 2 : (i * (w - 4)) / (values.length - 1) + 2;
    const y = h - 4 - ((v - min) / range) * (h - 8);
    return [x.toFixed(1), y.toFixed(1)];
  });
  return `<svg class="spark" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" aria-hidden="true"><polyline points="${pts.map((p) => p.join(',')).join(' ')}" fill="none" style="stroke:${color};stroke-width:1.8;stroke-linecap:round;stroke-linejoin:round"/></svg>`;
}

export interface DonutOpts {
  segments: { label: string; value: number }[];
  size?: number;
  thickness?: number;
  gap?: number;
  colors: string[];
  centerValue?: string;
  centerLabel?: string;
  ariaLabel?: string;
}

export function donutSvg(o: DonutOpts): string {
  const size = o.size ?? 220;
  const thickness = o.thickness ?? 12;
  const gap = o.gap ?? 3;
  const total = o.segments.reduce((a, s) => a + s.value, 0);
  if (total <= 0) return '';
  const r = (size - thickness - 8) / 2;
  const c = 2 * Math.PI * r;
  let offset = -(gap * 1.4);
  let svg = `<svg class="donut" viewBox="0 0 ${size} ${size}" width="100%" role="img" aria-label="${esc(o.ariaLabel ?? 'Donut chart')}">`;
  svg += `<circle cx="${size / 2}" cy="${size / 2}" r="${r.toFixed(2)}" fill="none" style="stroke:var(--well);stroke-width:${thickness}"/>`;
  o.segments.forEach((s, i) => {
    if (s.value <= 0) return;
    const len = (s.value / total) * c;
    const draw = Math.max(0.5, len - gap);
    svg += `<circle class="donut-seg" cx="${size / 2}" cy="${size / 2}" r="${r.toFixed(2)}" fill="none" style="stroke:${o.colors[i % o.colors.length]};stroke-width:${thickness}" stroke-dasharray="${draw.toFixed(2)} ${c.toFixed(2)}" stroke-dashoffset="${(-offset).toFixed(2)}" transform="rotate(-90 ${size / 2} ${size / 2})"><title>${esc(s.label)}: ${esc(s.value.toLocaleString('en-US'))}</title></circle>`;
    offset += len;
  });
  svg += `<text class="donut-value" x="50%" y="47%" text-anchor="middle">${esc(o.centerValue ?? '')}</text>`;
  svg += `<text class="donut-label" x="50%" y="47%" dy="24" text-anchor="middle">${esc(o.centerLabel ?? '')}</text>`;
  svg += '</svg>';
  return svg;
}

/**
 * Wire hover tooltips onto a mounted chart container. Returns a cleanup function.
 */
export function attachTip(el: HTMLElement, svg: SVGSVGElement, ctx: TipCtx): () => void {
  el.classList.add('chart-wrap');
  let tip = el.querySelector<HTMLDivElement>('.chart-tip');
  if (!tip) {
    tip = document.createElement('div');
    tip.className = 'chart-tip';
    tip.setAttribute('aria-hidden', 'true');
    el.appendChild(tip);
  }
  let vline = svg.querySelector<SVGLineElement>('.hover-rule');
  if (!vline) {
    vline = document.createElementNS('http://www.w3.org/2000/svg', 'line');
    vline.setAttribute('class', 'hover-rule');
    vline.setAttribute('y1', String(ctx.padT));
    vline.setAttribute('y2', String(ctx.padT + ctx.ih));
    vline.style.opacity = '0';
    svg.appendChild(vline);
  }
  const vlineEl = vline;
  const tipEl = tip;

  const onMove = (ev: MouseEvent) => {
    const r = svg.getBoundingClientRect();
    if (r.width === 0) return;
    const sx = ((ev.clientX - r.left) / r.width) * ctx.W;
    let best = 0;
    let bd = Infinity;
    for (let i = 0; i < ctx.values.length; i++) {
      const dd = Math.abs(ctx.x(i) - sx);
      if (dd < bd) {
        bd = dd;
        best = i;
      }
    }
    const px = ctx.x(best);
    const py = ctx.y(ctx.values[best]);
    vlineEl.setAttribute('x1', px.toFixed(1));
    vlineEl.setAttribute('x2', px.toFixed(1));
    vlineEl.style.opacity = '1';
    tipEl.innerHTML = `<b>${esc(ctx.labels[best])}</b><span>${esc(ctx.format(ctx.values[best]))}${ctx.unit ? ' ' + esc(ctx.unit) : ''}</span>`;
    tipEl.style.opacity = '1';
    const leftPct = (px / ctx.W) * 100;
    tipEl.style.left = Math.min(84, Math.max(8, leftPct)) + '%';
    tipEl.style.top = Math.max(6, (py / ctx.H) * 100 - 14) + '%';
  };
  const onLeave = () => {
    tipEl.style.opacity = '0';
    vlineEl.style.opacity = '0';
  };
  svg.addEventListener('mousemove', onMove);
  svg.addEventListener('mouseleave', onLeave);
  return () => {
    svg.removeEventListener('mousemove', onMove);
    svg.removeEventListener('mouseleave', onLeave);
  };
}
