import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { L } from './i18n';

/**
 * Replaces the browser's vertical scrollbar on OwnLine pages with a thin vermilion ink stroke on the right edge.
 * It appears while scrolling or when the pointer nears the edge, fades out when idle, and can be dragged or clicked.
 */
export function ScrollInk() {
  const [geo, setGeo] = useState({ top: 0, size: 0, pct: 0, scrollable: false });
  const [active, setActive] = useState(false);
  const [near, setNear] = useState(false);
  const [drag, setDrag] = useState(false);
  const idle = useRef<number | undefined>(undefined);
  const dragFrom = useRef<{ y: number; scroll: number } | null>(null);

  useEffect(() => {
    const root = document.documentElement;
    root.classList.add('ol-no-scrollbar');
    let frame = 0;
    const measure = () => {
      frame = 0;
      const view = window.innerHeight, full = root.scrollHeight, y = window.scrollY;
      const scrollable = full > view + 2;
      const track = view - 12;
      // a short, fixed-feel thumb: proportional on long pages, but never a long bar on short ones
      const size = scrollable ? Math.min(72, Math.max(28, track * view / full)) : 0;
      const max = Math.max(1, full - view);
      setGeo({ top: (track - size) * Math.min(1, y / max), size, pct: Math.round(Math.min(1, y / max) * 100), scrollable });
    };
    const schedule = () => { if (!frame) frame = requestAnimationFrame(measure); };
    const onScroll = () => {
      schedule();
      setActive(true);
      window.clearTimeout(idle.current);
      idle.current = window.setTimeout(() => setActive(false), 1200);
    };
    const onMove = (event: PointerEvent) => setNear(event.clientX > window.innerWidth - 28);
    const resize = new ResizeObserver(schedule);
    resize.observe(document.body);
    measure();
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', schedule);
    window.addEventListener('pointermove', onMove, { passive: true });
    return () => {
      root.classList.remove('ol-no-scrollbar');
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', schedule);
      window.removeEventListener('pointermove', onMove);
      resize.disconnect();
      if (frame) cancelAnimationFrame(frame);
      window.clearTimeout(idle.current);
    };
  }, []);

  if (!geo.scrollable) return null;
  const ratio = () => {
    const root = document.documentElement;
    return (root.scrollHeight - window.innerHeight) / Math.max(1, window.innerHeight - 12 - geo.size);
  };
  const startDrag = (event: ReactPointerEvent<HTMLSpanElement>) => {
    event.preventDefault();
    event.stopPropagation();
    event.currentTarget.setPointerCapture(event.pointerId);
    dragFrom.current = { y: event.clientY, scroll: window.scrollY };
    setDrag(true);
  };
  const moveDrag = (event: ReactPointerEvent<HTMLSpanElement>) => {
    if (!dragFrom.current) return;
    window.scrollTo({ top: dragFrom.current.scroll + (event.clientY - dragFrom.current.y) * ratio() });
  };
  const endDrag = () => { dragFrom.current = null; setDrag(false); };
  const jump = (event: ReactPointerEvent<HTMLDivElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    const target = (event.clientY - box.top - geo.size / 2) * ratio();
    window.scrollTo({ top: target, behavior: 'smooth' });
  };
  const shown = active || near || drag;
  return <div className="ol-scrollink" data-shown={shown || undefined} data-near={near || drag || undefined} onPointerDown={jump} aria-hidden="true"
    title={L('拖动滚动页面', 'Drag to scroll')}>
    <span className="ol-scrollink-thumb" style={{ transform: `translateY(${geo.top}px)`, height: geo.size }}
      onPointerDown={startDrag} onPointerMove={moveDrag} onPointerUp={endDrag} onPointerCancel={endDrag}>
      <i className="ol-scrollink-tag">{geo.pct}%</i>
    </span>
  </div>;
}
