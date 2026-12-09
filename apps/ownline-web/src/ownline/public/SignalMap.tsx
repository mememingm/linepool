import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { reducedMotion } from '../fx/effects';
import { L, plural } from '../i18n';
import { areaCity, areaGeo } from './areaGeo';

/**
 * Home-page signal map: which US cities have numbers on sale right now, from the live catalog.
 * Motion only answers real moments — the catalog arriving (lit cities come on west to east, once), the visitor picking an
 * area code (a ripple, then a signal arc to the printer, which prints as the arc lands) and hovering a city (it lifts).
 * Otherwise nothing moves: frames are drawn on demand. One WebGL1 point-sprite program, no libraries; a static
 * Canvas 2D drawing replaces it without WebGL, and reduced motion skips every animation.
 */
type Area = { code: string; city: string; state?: string; available: number };
type Group = { key: string; lat: number; lon: number; areas: Area[]; total: number; x: number; y: number };
type Rgb = [number, number, number];
type Renderer = { maxSize: number; draw(data: Float32Array, count: number): void };

export const ARC_MS = 650;
const RIPPLE_MS = 1100;
const BOOT_MS = 900;
const FADE_MS = 450;

// Contiguous US outline (lon, lat), coarse — enough for a dot grid.
const US: [number, number][] = [[-124.7, 48.4], [-123.3, 49], [-95.2, 49], [-94.6, 48.7], [-93, 48.6], [-91.4, 48.1], [-89.6, 48], [-88.4, 48.3],
  [-84.6, 46.5], [-83.6, 46.1], [-82.5, 45.3], [-82.4, 43], [-83.1, 42.3], [-82.5, 41.7], [-81, 42.2], [-78.9, 42.9], [-79, 43.3], [-76.3, 43.6],
  [-76, 44.2], [-74.7, 45], [-71.5, 45], [-70.9, 45.3], [-70, 46.7], [-69.2, 47.45], [-68.2, 47.35], [-67.8, 47.1], [-67.8, 45.7], [-67, 44.9],
  [-68.2, 44.4], [-69.8, 43.8], [-70.7, 43.1], [-70.6, 42.6], [-71, 42.3], [-70, 42], [-70, 41.8], [-70.6, 41.5], [-71.9, 41.3], [-72, 41.1],
  [-73.9, 40.6], [-74, 40], [-74.9, 38.9], [-75.1, 38.3], [-75.6, 37.9], [-76, 36.9], [-75.5, 35.8], [-75.5, 35.2], [-76.5, 34.7], [-77.9, 33.9],
  [-79.2, 33.2], [-80.9, 32], [-81.4, 30.7], [-81.3, 29.9], [-80.6, 28.4], [-80, 26.7], [-80.1, 25.8], [-80.4, 25.2], [-81.1, 25.1], [-81.8, 26.1],
  [-82.6, 27.5], [-82.7, 28.7], [-83.7, 29.9], [-84.4, 30], [-85.4, 29.7], [-86.5, 30.4], [-88, 30.3], [-89.4, 30.2], [-89.2, 29.2], [-90.2, 29.1],
  [-91.5, 29.5], [-93.8, 29.7], [-94.8, 29.3], [-96.6, 28.3], [-97.4, 27.4], [-97.2, 25.9], [-99.1, 26.4], [-99.5, 27.5], [-101, 29.6], [-102.4, 29.8],
  [-103.1, 29], [-104.5, 29.7], [-106.5, 31.8], [-108.2, 31.8], [-108.2, 31.33], [-111.1, 31.33], [-114.8, 32.5], [-114.7, 32.7], [-117.1, 32.5],
  [-117.3, 33.1], [-118.4, 33.8], [-119.2, 34.2], [-120.6, 34.5], [-120.9, 35.4], [-121.9, 36.6], [-122.5, 37.8], [-123, 38.3], [-123.8, 39.5],
  [-124.4, 40.4], [-124.1, 41.8], [-124.5, 42.8], [-124, 44.6], [-123.9, 46.2], [-124.1, 47]];
// Atlas-style inset in the south-west corner (pseudo coordinates): Alaska as a blob, Hawaii as a chain.
const ALASKA: [number, number][] = [[-124.6, 28.6], [-122, 28.8], [-121.6, 27.6], [-120.6, 26.9], [-122.2, 27], [-123.4, 26.6], [-124.5, 27.2]];
const HAWAII: [number, number][] = [[-120.3, 25.9], [-119.9, 25.7], [-119.3, 25.4], [-118.9, 25.2], [-118.6, 25], [-118.3, 24.7], [-118, 24.4], [-118.2, 24.15]];

const LON0 = -125, LON1 = -66.5, LAT0 = 23.6, LAT1 = 49.6, K = Math.cos(37.5 * Math.PI / 180);
const W0 = (LON1 - LON0) * K, H0 = LAT1 - LAT0;
export const MAP_ASPECT = W0 / H0;

function inside(poly: [number, number][], lon: number, lat: number) {
  let hit = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i]!, [xj, yj] = poly[j]!;
    if ((yi > lat) !== (yj > lat) && lon < (xj - xi) * (lat - yi) / (yj - yi) + xi) hit = !hit;
  }
  return hit;
}
const clamp01 = (v: number) => Math.max(0, Math.min(1, v));
const easeOut = (t: number) => 1 - (1 - t) ** 3;
const easeInOut = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);

function parseColor(value: string, fallback: Rgb): Rgb {
  const v = value.trim();
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(v)?.[1];
  if (hex) {
    const full = hex.length === 3 ? [...hex].map(c => c + c).join('') : hex;
    return [0, 2, 4].map(i => parseInt(full.slice(i, i + 2), 16) / 255) as Rgb;
  }
  const rgb = /rgba?\(([^)]+)\)/.exec(v)?.[1]?.split(/[ ,/]+/).map(Number);
  return rgb && rgb.length >= 3 ? [rgb[0]! / 255, rgb[1]! / 255, rgb[2]! / 255] : fallback;
}
function palette() {
  const css = getComputedStyle(document.documentElement);
  return { ink: parseColor(css.getPropertyValue('--ol-ink'), [0.04, 0.04, 0.04]), mark: parseColor(css.getPropertyValue('--ol-mark'), [1, 0.9, 0]),
    dark: document.documentElement.classList.contains('dark') };
}

const VERT = `attribute vec2 p;attribute float s;attribute vec4 c;attribute float k;uniform vec2 res;varying vec4 vc;varying float vk;
void main(){vec2 z=p/res*2.0-1.0;gl_Position=vec4(z.x,-z.y,0.0,1.0);gl_PointSize=s;vc=c;vk=k;}`;
const FRAG = `precision mediump float;varying vec4 vc;varying float vk;
void main(){float d=length(gl_PointCoord-0.5)*2.0;float a;
if(vk<0.5){a=1.0-smoothstep(0.62,1.0,d);}else if(vk<1.5){a=1.0-smoothstep(0.0,0.1,abs(d-0.86));}else{a=exp(-d*d*3.2)*(1.0-smoothstep(0.85,1.0,d));}
if(a<0.004)discard;gl_FragColor=vec4(vc.rgb*vc.a*a,vc.a*a);}`;

function webglRenderer(canvas: HTMLCanvasElement): Renderer | null {
  const gl = canvas.getContext('webgl', { alpha: true, premultipliedAlpha: true, antialias: false });
  if (!gl) return null;
  const shader = (type: number, src: string) => { const s = gl.createShader(type)!; gl.shaderSource(s, src); gl.compileShader(s); return gl.getShaderParameter(s, gl.COMPILE_STATUS) ? s : null; };
  const vs = shader(gl.VERTEX_SHADER, VERT), fs = shader(gl.FRAGMENT_SHADER, FRAG);
  if (!vs || !fs) return null;
  const prog = gl.createProgram()!;
  gl.attachShader(prog, vs); gl.attachShader(prog, fs); gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) return null;
  const buf = gl.createBuffer();
  const loc = { p: gl.getAttribLocation(prog, 'p'), s: gl.getAttribLocation(prog, 's'), c: gl.getAttribLocation(prog, 'c'), k: gl.getAttribLocation(prog, 'k') };
  const res = gl.getUniformLocation(prog, 'res');
  const range = gl.getParameter(gl.ALIASED_POINT_SIZE_RANGE) as Float32Array | null;
  return {
    maxSize: range?.[1] ?? 64,
    draw(data, count) {
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
      if (!count) return;
      gl.useProgram(prog);
      gl.uniform2f(res, canvas.width, canvas.height);
      gl.bindBuffer(gl.ARRAY_BUFFER, buf);
      gl.bufferData(gl.ARRAY_BUFFER, data.subarray(0, count * 8), gl.DYNAMIC_DRAW);
      const stride = 32;
      gl.enableVertexAttribArray(loc.p); gl.vertexAttribPointer(loc.p, 2, gl.FLOAT, false, stride, 0);
      gl.enableVertexAttribArray(loc.s); gl.vertexAttribPointer(loc.s, 1, gl.FLOAT, false, stride, 8);
      gl.enableVertexAttribArray(loc.c); gl.vertexAttribPointer(loc.c, 4, gl.FLOAT, false, stride, 12);
      gl.enableVertexAttribArray(loc.k); gl.vertexAttribPointer(loc.k, 1, gl.FLOAT, false, stride, 28);
      gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      gl.drawArrays(gl.POINTS, 0, count);
    },
  };
}
function canvasRenderer(canvas: HTMLCanvasElement): Renderer | null {
  const c = canvas.getContext('2d');
  if (!c) return null;
  return {
    maxSize: 1024,
    draw(data, count) {
      c.clearRect(0, 0, canvas.width, canvas.height);
      for (let i = 0; i < count; i++) {
        const o = i * 8, x = data[o]!, y = data[o + 1]!, s = data[o + 2]!, a = data[o + 6]!, kind = data[o + 7]!;
        const rgb = `${Math.round(data[o + 3]! * 255)},${Math.round(data[o + 4]! * 255)},${Math.round(data[o + 5]! * 255)}`;
        c.beginPath();
        if (kind < 0.5) { c.fillStyle = `rgba(${rgb},${a})`; c.arc(x, y, s * 0.4, 0, Math.PI * 2); c.fill(); }
        else if (kind < 1.5) { c.strokeStyle = `rgba(${rgb},${a})`; c.lineWidth = Math.max(1, s * 0.05); c.arc(x, y, s * 0.43, 0, Math.PI * 2); c.stroke(); }
        else { const g = c.createRadialGradient(x, y, 0, x, y, s / 2); g.addColorStop(0, `rgba(${rgb},${a})`); g.addColorStop(1, `rgba(${rgb},0)`); c.fillStyle = g; c.arc(x, y, s / 2, 0, Math.PI * 2); c.fill(); }
      }
    },
  };
}

type Props = { areas: Area[]; selected?: string; onPick: (code: string) => void; hero: HTMLElement | null; target: () => HTMLElement | null; action?: ReactNode; extra?: ReactNode };

export function SignalMap({ areas, selected, onPick, hero, target, action, extra }: Props) {
  const mapEl = useRef<HTMLDivElement>(null);
  const canvasEl = useRef<HTMLCanvasElement | null>(null);
  const [canvasHost, setCanvasHost] = useState<HTMLElement | null>(null);
  const [tip, setTip] = useState<Group | null>(null);
  const groups = useMemo(() => {
    const byKey = new Map<string, Group>();
    for (const area of areas) {
      if (area.available <= 0) continue;
      const geo = areaGeo(area.code);
      if (!geo) continue;
      const key = `${geo.lat},${geo.lon}`;
      const group = byKey.get(key) ?? { key, lat: geo.lat, lon: geo.lon, areas: [], total: 0, x: 0, y: 0 };
      group.areas.push({ ...area, city: areaCity(area.code, area.city), state: geo.state });
      group.total += area.available;
      byKey.set(key, group);
    }
    for (const g of byKey.values()) g.areas.sort((a, b) => b.available - a.available);
    return [...byKey.values()];
  }, [areas]);
  const mapped = groups.reduce((n, g) => n + g.areas.length, 0);

  // Everything the frame loop reads lives in one mutable ref so React renders never restart the renderer.
  const live = useRef({
    groups: [] as Group[], selectedKey: null as string | null, hoverKey: null as string | null, hoverT: 0, hoverAt: 0,
    land: new Float32Array(0), dot: 2, map: { x: 0, y: 0, w: 0, h: 0, ox: 0, oy: 0, scale: 1 }, dpr: 1,
    boot: 0, ripple: 0, arc: null as null | { t0: number; from: [number, number]; to: [number, number] },
    colors: { ink: [0, 0, 0] as Rgb, mark: [1, 0.9, 0] as Rgb, dark: false }, still: reducedMotion(),
    renderer: null as Renderer | null, buf: new Float32Array(8 * 4096), raf: 0, redraw: () => {}, layout: () => {},
  });

  useEffect(() => { setCanvasHost(hero); }, [hero]);

  // renderer + sizing + theme
  useEffect(() => {
    const canvas = canvasEl.current, mapNode = mapEl.current;
    if (!canvas || !hero || !mapNode) return;
    const s = live.current;
    s.renderer = webglRenderer(canvas) ?? canvasRenderer(canvas);
    s.colors = palette();

    const project = (lon: number, lat: number): [number, number] => [s.map.ox + (lon - LON0) * K * s.map.scale, s.map.oy + (LAT1 - lat) * s.map.scale];
    const layout = () => {
      s.dpr = Math.min(window.devicePixelRatio || 1, 2);
      const hr = hero.getBoundingClientRect(), mr = mapNode.getBoundingClientRect();
      canvas.width = Math.max(1, Math.round(hr.width * s.dpr)); canvas.height = Math.max(1, Math.round(hr.height * s.dpr));
      canvas.style.width = `${hr.width}px`; canvas.style.height = `${hr.height}px`;
      const x = mr.left - hr.left, y = mr.top - hr.top, w = mr.width, h = mr.height;
      const scale = Math.min(w / W0, h / H0);
      s.map = { x, y, w, h, scale, ox: x + (w - W0 * scale) / 2, oy: y + (h - H0 * scale) / 2 };
      const gap = Math.max(5.5, Math.min(9, w / 70));
      s.dot = Math.max(1.6, gap * 0.32);
      const pts: number[] = [];
      for (let row = 0, py = s.map.oy + gap / 2; py < s.map.oy + H0 * scale; row++, py += gap * 0.88) {
        for (let px = s.map.ox + (row % 2 ? gap / 2 : 0); px < s.map.ox + W0 * scale; px += gap) {
          const lon = LON0 + (px - s.map.ox) / (K * scale), lat = LAT1 - (py - s.map.oy) / scale;
          if (inside(US, lon, lat) || inside(ALASKA, lon, lat)) pts.push(px, py);
        }
      }
      for (const [lon, lat] of HAWAII) pts.push(...project(lon, lat));
      s.land = new Float32Array(pts);
      for (const g of s.groups) [g.x, g.y] = project(g.lon, g.lat);
      s.redraw();
    };
    s.layout = layout;

    const frame = (now: number) => {
      s.raf = 0;
      const r = s.renderer;
      if (!r) return;
      const d = s.dpr, { ink, mark, dark } = s.colors;
      let n = 0;
      const push = (x: number, y: number, size: number, c: Rgb, a: number, kind: number) => {
        if (a <= 0.003) return;
        if ((n + 1) * 8 > s.buf.length) { const next = new Float32Array(s.buf.length * 2); next.set(s.buf); s.buf = next; }
        const o = n * 8;
        s.buf[o] = x * d; s.buf[o + 1] = y * d; s.buf[o + 2] = Math.min(size * d, r.maxSize);
        s.buf[o + 3] = c[0]; s.buf[o + 4] = c[1]; s.buf[o + 5] = c[2]; s.buf[o + 6] = Math.min(1, a); s.buf[o + 7] = kind; n++;
      };
      let busy = false;
      // land
      const landA = dark ? 0.2 : 0.16;
      for (let i = 0; i < s.land.length; i += 2) push(s.land[i]!, s.land[i + 1]!, s.dot * 2, ink, landA, 0);
      // hover easing
      const hoverTarget = s.hoverKey ? 1 : 0;
      if (!s.still && s.hoverT !== hoverTarget) { s.hoverT = hoverTarget ? Math.min(1, s.hoverT + 0.18) : Math.max(0, s.hoverT - 0.18); busy = true; }
      else s.hoverT = hoverTarget;
      // lit cities, popping in west → east once when the catalog arrives
      for (const g of s.groups) {
        const base = 5 + 1.6 * Math.sqrt(Math.min(g.total, 30));
        let p = 1;
        if (!s.still && s.boot) {
          p = clamp01((now - s.boot - ((g.x - s.map.x) / Math.max(1, s.map.w)) * (BOOT_MS - 300)) / 300);
          if (p < 1) busy = true;
        }
        const pop = p < 1 ? easeOut(p) * (1 + 0.35 * Math.sin(p * Math.PI)) : 1;
        if (pop <= 0) continue;
        const isSel = g.key === s.selectedKey, isHover = g.key === s.hoverKey;
        if (isSel) {
          push(g.x, g.y, base * 5, mark, dark ? 0.5 : 0.75, 2);
          push(g.x, g.y, (base + 6) * pop, mark, 1, 0);
          push(g.x, g.y, base + 16, ink, dark ? 0.55 : 0.9, 1);
        } else {
          const lift = isHover ? s.hoverT : 0;
          if (lift) push(g.x, g.y, base * 4, mark, 0.45 * lift, 2);
          push(g.x, g.y, (base + 3 * lift) * pop, lift > 0.5 ? mark : ink, dark ? 0.9 : 0.85, 0);
          if (lift) push(g.x, g.y, base + 10, ink, 0.6 * lift, 1);
        }
      }
      // ripple on the picked city
      const sel = s.groups.find(g => g.key === s.selectedKey);
      if (sel && s.ripple && !s.still) {
        for (const offset of [0, 0.22]) {
          const t = clamp01((now - s.ripple) / RIPPLE_MS - offset);
          if (t < 1) busy = true;
          if (t > 0 && t < 1) push(sel.x, sel.y, 18 + easeOut(t) * 90, dark ? mark : ink, (1 - t) * 0.85, 1);
        }
      }
      // signal arc to the printer
      if (s.arc && !s.still) {
        const { t0, from, to } = s.arc;
        const t = (now - t0) / ARC_MS;
        const dx = to[0] - from[0], dy = to[1] - from[1], dist = Math.hypot(dx, dy);
        const cx = (from[0] + to[0]) / 2, cy = Math.max(12, Math.min(from[1], to[1]) - dist * 0.14);
        const at = (u: number): [number, number] => { const v = 1 - u; return [v * v * from[0] + 2 * v * u * cx + u * u * to[0], v * v * from[1] + 2 * v * u * cy + u * u * to[1]]; };
        const head = easeInOut(clamp01(t));
        const fade = t > 1 ? clamp01((now - t0 - ARC_MS) / FADE_MS) : 0;
        const steps = 70, tail = 0.42;
        for (let i = 0; i <= steps; i++) {
          const u = head - tail + (tail * i) / steps;
          if (u < 0) continue;
          const [x, y] = at(u), w = i / steps;
          push(x, y, 2.4 + 2.6 * w, dark ? mark : ink, w * 0.9 * (1 - fade), 0);
        }
        if (fade < 1) {
          const [hx, hy] = at(head);
          push(hx, hy, 34, mark, 0.75 * (1 - fade), 2);
          push(hx, hy, 9, mark, 1 - fade, 0);
        }
        if (t > 1) {
          const b = clamp01((now - t0 - ARC_MS) / 600);
          push(to[0], to[1], 14 + easeOut(b) * 70, dark ? mark : ink, (1 - b) * 0.8, 1);
          push(to[0], to[1], 60, mark, (1 - b) * 0.6, 2);
        }
        if (fade < 1 || t <= 1 || now - t0 - ARC_MS < 600) busy = true;
        else s.arc = null;
      }
      r.draw(s.buf, n);
      if (busy && !document.hidden) s.raf = requestAnimationFrame(frame);
    };
    s.redraw = () => { if (!s.raf) s.raf = requestAnimationFrame(frame); };

    const ro = new ResizeObserver(layout);
    ro.observe(hero); ro.observe(mapNode);
    const mo = new MutationObserver(() => { s.colors = palette(); s.redraw(); });
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'data-theme', 'style'] });
    const onVisible = () => { if (!document.hidden) s.redraw(); };
    document.addEventListener('visibilitychange', onVisible);
    layout();
    return () => { ro.disconnect(); mo.disconnect(); document.removeEventListener('visibilitychange', onVisible); cancelAnimationFrame(s.raf); s.raf = 0; };
  }, [hero, canvasHost]);

  // catalog arrives / changes
  useEffect(() => {
    const s = live.current;
    const first = !s.groups.length && groups.length > 0;
    s.groups = groups;
    s.layout();
    if (first && !s.still) s.boot = performance.now();
    s.redraw();
  }, [groups]);

  // the visitor picks an area code (map, grid or anywhere else)
  const previous = useRef<string | undefined>(undefined);
  useEffect(() => {
    const s = live.current;
    const geo = selected ? areaGeo(selected) : undefined;
    s.selectedKey = geo ? `${geo.lat},${geo.lon}` : null;
    const changed = previous.current !== undefined && previous.current !== selected;
    previous.current = selected;
    if (changed && !s.still && geo && hero) {
      const g = s.groups.find(item => item.key === s.selectedKey);
      const el = target();
      s.ripple = performance.now();
      if (g && el) {
        const hr = hero.getBoundingClientRect(), tr = el.getBoundingClientRect();
        // only fly to the printer when it is actually on screen (stacked mobile layout puts it below the fold)
        if (tr.top < window.innerHeight && tr.bottom > 0) s.arc = { t0: performance.now(), from: [g.x, g.y], to: [tr.left - hr.left + Math.min(36, tr.width * 0.12), tr.top - hr.top + tr.height / 2] };
      }
    }
    s.redraw();
  }, [selected, hero, target]);

  const nearest = (clientX: number, clientY: number) => {
    const s = live.current;
    if (!hero) return null;
    const hr = hero.getBoundingClientRect();
    const x = clientX - hr.left, y = clientY - hr.top;
    let best: Group | null = null, bestD = 22;
    for (const g of s.groups) { const dd = Math.hypot(g.x - x, g.y - y); if (dd < bestD) { bestD = dd; best = g; } }
    return best;
  };
  const hover = (g: Group | null) => {
    const s = live.current;
    if ((g?.key ?? null) === s.hoverKey) return;
    s.hoverKey = g?.key ?? null;
    setTip(g);
    s.redraw();
  };

  const sel = areas.find(a => a.code === selected);
  const selGeo = selected ? areaGeo(selected) : undefined;
  const mapRect = live.current.map;

  return <div className="ol-map-wrap">
    <div ref={mapEl} className="ol-map" data-hover={tip ? '' : undefined} role="img"
      aria-label={L(`美国地图：${mapped} 个区号有号码在售，点亮的城市可以直接点选`, `US map: ${mapped} area codes have numbers on sale; tap a lit city to pick it`)}
      onPointerMove={event => hover(nearest(event.clientX, event.clientY))} onPointerLeave={() => hover(null)}
      onClick={event => { const g = nearest(event.clientX, event.clientY); if (g) onPick(g.areas[0]!.code); }}>
      {tip && <span className="ol-map-tip" style={{ left: tip.x - mapRect.x, top: tip.y - mapRect.y }}>
        <b>{tip.areas.map(a => a.code).join(' / ')}</b> {tip.areas[0]!.city}{tip.areas[0]!.state ? `, ${tip.areas[0]!.state}` : ''}
        <small>{L(`${tip.total} 个号码在售`, `${tip.total} on sale`)}</small></span>}
    </div>
    <div className="ol-map-read" aria-live="polite">
      <span className="ol-map-k">{L('当前区号', 'Area code')}</span>
      <b className="ol-map-code">{sel?.code ?? '—'}</b>
      <span className="ol-map-city">{sel ? `${areaCity(sel.code, sel.city)}${selGeo ? `, ${selGeo.state}` : ''}` : ''}</span>
      <span className="ol-map-n">{sel ? L(`${sel.available} 个号码在售`, `${plural(sel.available, 'number')} on sale`) : ''}</span>
      {areas.length > 1 && <div className="ol-map-pills" role="group" aria-label={L('全部在售区号', 'All area codes on sale')}>
        {areas.map(item => <button key={item.code} type="button" className="ol-map-pill" aria-pressed={item.code === selected} onClick={() => onPick(item.code)}>
          <b>{item.code}</b><span>{item.available}</span>
        </button>)}
      </div>}
      {action && <div className="ol-map-go">{action}</div>}
      {extra}
    </div>
    {canvasHost && createPortal(<canvas ref={canvasEl} className="ol-map-canvas" aria-hidden="true" />, canvasHost)}
  </div>;
}
