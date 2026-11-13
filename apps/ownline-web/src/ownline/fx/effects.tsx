import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { InkFluid, type InkPalette } from './fluid';

export const reducedMotion = () => typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

function cssColor(name: string, fallback: [number, number, number]): [number, number, number] {
  const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  const hex = /^#([0-9a-f]{6})/i.exec(value)?.[1];
  if (!hex) return fallback;
  return [parseInt(hex.slice(0, 2), 16) / 255, parseInt(hex.slice(2, 4), 16) / 255, parseInt(hex.slice(4, 6), 16) / 255];
}
const isDark = () => document.documentElement.classList.contains('dark');

/** Full-bleed ink fluid. Pauses off-screen; falls back to nothing when WebGL2 is unavailable. */
export function InkCanvas({ className = '', invert = false }: { className?: string; invert?: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas || reducedMotion()) return;
    const palette = (): InkPalette => ({ ink: cssColor(invert ? '--ol-on-ink' : '--ol-ink', [0.11, 0.1, 0.09]), seal: cssColor('--ol-seal', [0.72, 0.2, 0.12]), opacity: invert ? 0.55 : isDark() ? 0.62 : 0.9 });
    const fluid = InkFluid.create(canvas, palette);
    if (!fluid) { canvas.dataset.off = ''; return; }
    const io = new IntersectionObserver(([entry]) => { if (entry?.isIntersecting && !document.hidden) fluid.start(); else fluid.stop(); });
    io.observe(canvas);
    const onVisibility = () => { if (document.hidden) fluid.stop(); else if (canvas.getBoundingClientRect().bottom > 0) fluid.start(); };
    document.addEventListener('visibilitychange', onVisibility);
    return () => { io.disconnect(); document.removeEventListener('visibilitychange', onVisibility); fluid.destroy(); };
  }, [invert]);
  return <canvas ref={ref} className={`ol-fluid ${className}`} aria-hidden="true" />;
}

type Particle = { x: number; y: number; tx: number; ty: number; vx: number; vy: number; r: number; seal: boolean; a: number };

/**
 * Brush characters made of ink particles. They gather when scrolled into view and scatter away from the pointer.
 * The real text is kept for screen readers via `label`.
 */
export function ParticleText({ text, label, sealChars = '', className = '' }: { text: string; label: string; sealChars?: string; className?: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const still = reducedMotion();
    let particles: Particle[] = [];
    let raf = 0, running = false, assembled = false, w = 0, h = 0;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const pointer = { x: -9999, y: -9999 };
    const build = () => {
      w = canvas.clientWidth; h = canvas.clientHeight;
      canvas.width = Math.floor(w * dpr); canvas.height = Math.floor(h * dpr);
      const off = document.createElement('canvas'); off.width = w; off.height = h;
      const o = off.getContext('2d')!;
      const chars = [...text];
      let size = Math.min(h * 0.86, (w * 0.96) / chars.length);
      o.font = `700 ${size}px STKaiti, KaiTi, 'Kaiti SC', 楷体, serif`;
      const measured = o.measureText(text).width;
      if (measured > w * 0.96) { size *= (w * 0.96) / measured; o.font = `700 ${size}px STKaiti, KaiTi, 'Kaiti SC', 楷体, serif`; }
      o.textAlign = 'left'; o.textBaseline = 'middle';
      const total = o.measureText(text).width;
      let x = (w - total) / 2;
      const ranges: { from: number; to: number; seal: boolean }[] = [];
      for (const ch of chars) {
        const cw = o.measureText(ch).width;
        o.fillText(ch, x, h / 2);
        ranges.push({ from: x, to: x + cw, seal: sealChars.includes(ch) });
        x += cw;
      }
      const data = o.getImageData(0, 0, w, h).data;
      const gap = Math.max(3, Math.round(size / 46));
      const next: Particle[] = [];
      for (let y = 0; y < h; y += gap) for (let px = 0; px < w; px += gap) {
        if (data[(y * w + px) * 4 + 3]! < 128) continue;
        const seal = ranges.find(r => px >= r.from && px < r.to)?.seal ?? false;
        const old = particles[next.length];
        next.push({ x: old?.x ?? Math.random() * w, y: old?.y ?? (Math.random() < 0.5 ? -20 : h + 20) + (Math.random() - 0.5) * h, tx: px + (Math.random() - 0.5) * gap, ty: y + (Math.random() - 0.5) * gap,
          vx: 0, vy: 0, r: gap * (0.42 + Math.random() * 0.5), seal, a: 0.55 + Math.random() * 0.45 });
      }
      particles = next;
      if (still) particles.forEach(p => { p.x = p.tx; p.y = p.ty; });
    };
    const draw = () => {
      const ink = cssColor('--ol-ink', [0.11, 0.1, 0.09]).map(v => Math.round(v * 255)).join(',');
      const seal = cssColor('--ol-seal', [0.72, 0.2, 0.12]).map(v => Math.round(v * 255)).join(',');
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);
      for (const p of particles) {
        ctx.fillStyle = `rgba(${p.seal ? seal : ink},${p.a})`;
        ctx.beginPath(); ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2); ctx.fill();
      }
    };
    const tick = () => {
      if (!running) return;
      for (const p of particles) {
        const k = assembled ? 0.06 : 0.0;
        let ax = (p.tx - p.x) * k, ay = (p.ty - p.y) * k;
        const dx = p.x - pointer.x, dy = p.y - pointer.y, d2 = dx * dx + dy * dy;
        if (d2 < 9000) { const f = (9000 - d2) / 9000 * 3.2; const d = Math.sqrt(d2) || 1; ax += dx / d * f; ay += dy / d * f; }
        if (!assembled) { ax += (Math.random() - 0.5) * 0.3; ay += (Math.random() - 0.5) * 0.3; }
        p.vx = (p.vx + ax) * 0.84; p.vy = (p.vy + ay) * 0.84;
        p.x += p.vx; p.y += p.vy;
      }
      draw();
      raf = requestAnimationFrame(tick);
    };
    build(); draw();
    const io = new IntersectionObserver(([entry]) => {
      if (entry?.isIntersecting) { assembled = true; if (!still && !running) { running = true; raf = requestAnimationFrame(tick); } }
      else { running = false; cancelAnimationFrame(raf); }
    }, { threshold: 0.25 });
    io.observe(canvas);
    const onMove = (event: PointerEvent) => { const r = canvas.getBoundingClientRect(); pointer.x = event.clientX - r.left; pointer.y = event.clientY - r.top; };
    const onLeave = () => { pointer.x = -9999; pointer.y = -9999; };
    canvas.addEventListener('pointermove', onMove); canvas.addEventListener('pointerleave', onLeave);
    let resizeTimer = 0;
    const onResize = () => { window.clearTimeout(resizeTimer); resizeTimer = window.setTimeout(() => { build(); draw(); }, 150); };
    window.addEventListener('resize', onResize);
    const theme = new MutationObserver(draw);
    theme.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
    // Fonts may arrive after first paint.
    void document.fonts?.ready.then(() => { build(); draw(); });
    return () => { running = false; cancelAnimationFrame(raf); io.disconnect(); theme.disconnect(); window.removeEventListener('resize', onResize); canvas.removeEventListener('pointermove', onMove); canvas.removeEventListener('pointerleave', onLeave); };
  }, [text, sealChars]);
  return <div className={`ol-particles ${className}`} role="img" aria-label={label}><canvas ref={ref} /></div>;
}

/** Adds `.is-in` to [data-reveal] elements as they scroll into view. */
export function useReveal(deps: unknown[] = []) {
  useEffect(() => {
    const items = [...document.querySelectorAll<HTMLElement>('[data-reveal]:not(.is-in)')];
    if (reducedMotion() || !('IntersectionObserver' in window)) { items.forEach(el => el.classList.add('is-in')); return; }
    const io = new IntersectionObserver(entries => entries.forEach(entry => { if (entry.isIntersecting) { entry.target.classList.add('is-in'); io.unobserve(entry.target); } }), { threshold: 0.18, rootMargin: '0px 0px -6% 0px' });
    items.forEach(el => io.observe(el));
    return () => io.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
}

/** Text split into characters that ink in one by one when the parent reveals. */
export function SplitText({ text, className = '', delay = 0 }: { text: string; className?: string; delay?: number }) {
  // Words stay together (English must not break mid-word); each character still inks in on its own.
  let i = 0;
  return <span className={`ol-split ${className}`} aria-label={text}>{text.split(/(\s+)/).filter(Boolean).map((word, w) => /^\s+$/.test(word)
    ? <span key={w} className="ol-ch" aria-hidden="true" style={{ '--ci': i++, '--cd': `${delay}ms` } as CSSProperties}>{' '}</span>
    : <span key={w} className="ol-split-word" aria-hidden="true">{[...word].map((ch, c) =>
      <span key={c} className="ol-ch" style={{ '--ci': i++, '--cd': `${delay}ms` } as CSSProperties}>{ch}</span>)}</span>)}</span>;
}

/** Number that rolls up when it enters the viewport. */
export function CountUp({ value, duration = 1600 }: { value: number; duration?: number }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [shown, setShown] = useState(reducedMotion() ? value : 0);
  useEffect(() => {
    const el = ref.current;
    if (!el || reducedMotion()) { setShown(value); return; }
    let raf = 0;
    const io = new IntersectionObserver(([entry]) => {
      if (!entry?.isIntersecting) return;
      io.disconnect();
      const start = performance.now();
      const run = (now: number) => {
        const t = Math.min(1, (now - start) / duration);
        setShown(Math.round(value * (1 - Math.pow(1 - t, 4))));
        if (t < 1) raf = requestAnimationFrame(run);
      };
      raf = requestAnimationFrame(run);
    }, { threshold: 0.4 });
    io.observe(el);
    return () => { io.disconnect(); cancelAnimationFrame(raf); };
  }, [value, duration]);
  return <span ref={ref}>{shown}</span>;
}

/** Writes pointer position (-1..1) into --px/--py on the element, for parallax and tilt. */
export function usePointerVars<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el || reducedMotion() || !window.matchMedia('(pointer: fine)').matches) return;
    let raf = 0, tx = 0, ty = 0, x = 0, y = 0;
    const onMove = (event: PointerEvent) => { const r = el.getBoundingClientRect(); tx = ((event.clientX - r.left) / r.width) * 2 - 1; ty = ((event.clientY - r.top) / r.height) * 2 - 1; if (!raf) raf = requestAnimationFrame(loop); };
    const loop = () => {
      x += (tx - x) * 0.08; y += (ty - y) * 0.08;
      el.style.setProperty('--px', x.toFixed(3)); el.style.setProperty('--py', y.toFixed(3));
      raf = Math.abs(tx - x) + Math.abs(ty - y) > 0.002 ? requestAnimationFrame(loop) : 0;
    };
    window.addEventListener('pointermove', onMove, { passive: true });
    return () => { window.removeEventListener('pointermove', onMove); cancelAnimationFrame(raf); };
  }, []);
  return ref;
}

/** Progress 0..1 of a tall section scrolling past its sticky stage. */
export function useStickyProgress<T extends HTMLElement>(onProgress: (value: number) => void) {
  const ref = useRef<T>(null);
  const cb = useRef(onProgress);
  cb.current = onProgress;
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    let raf = 0;
    const update = () => {
      raf = 0;
      const r = el.getBoundingClientRect();
      const span = r.height - window.innerHeight;
      cb.current(span > 0 ? Math.min(1, Math.max(0, -r.top / span)) : 0);
    };
    const onScroll = () => { if (!raf) raf = requestAnimationFrame(update); };
    update();
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onScroll);
    return () => { window.removeEventListener('scroll', onScroll); window.removeEventListener('resize', onScroll); cancelAnimationFrame(raf); };
  }, []);
  return ref;
}

/** Brush-tip cursor: a dot plus a lagging ring that swells over links. Fine pointers only. */
export function BrushCursor() {
  const dot = useRef<HTMLDivElement>(null);
  const ring = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (reducedMotion() || !window.matchMedia('(pointer: fine)').matches) return;
    document.documentElement.classList.add('ol-has-cursor');
    let x = -100, y = -100, rx = -100, ry = -100, raf = 0;
    const onMove = (event: PointerEvent) => {
      x = event.clientX; y = event.clientY;
      const hot = (event.target as Element | null)?.closest?.('a, button, summary, [role="button"], .ol-choice');
      ring.current?.classList.toggle('is-hot', Boolean(hot));
      if (dot.current) dot.current.style.transform = `translate(${x}px, ${y}px)`;
    };
    const onDown = () => ring.current?.classList.add('is-down');
    const onUp = () => ring.current?.classList.remove('is-down');
    const loop = () => {
      rx += (x - rx) * 0.18; ry += (y - ry) * 0.18;
      if (ring.current) ring.current.style.transform = `translate(${rx}px, ${ry}px)`;
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    window.addEventListener('pointermove', onMove, { passive: true });
    window.addEventListener('pointerdown', onDown); window.addEventListener('pointerup', onUp);
    return () => { cancelAnimationFrame(raf); document.documentElement.classList.remove('ol-has-cursor'); window.removeEventListener('pointermove', onMove); window.removeEventListener('pointerdown', onDown); window.removeEventListener('pointerup', onUp); };
  }, []);
  return <><div ref={ring} className="ol-cursor-ring" aria-hidden="true" /><div ref={dot} className="ol-cursor-dot" aria-hidden="true" /></>;
}

export function Reveal({ children, as: Tag = 'div', className = '', delay = 0 }: { children: ReactNode; as?: 'div' | 'section' | 'li'; className?: string; delay?: number }) {
  return <Tag data-reveal="" className={className} style={{ '--rd': `${delay}ms` } as CSSProperties}>{children}</Tag>;
}
