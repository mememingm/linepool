import { useEffect, useRef, useState, type PointerEvent } from 'react';
import { reducedMotion } from '../fx/effects';
import { L } from '../i18n';

/**
 * The home-page receipt printer: shows what owning a number looks like — a message arrives, its code is picked out, one tap copies it.
 * That is exactly the flow in "My numbers", so the sample teaches the product instead of decorating it.
 * Plain HTML so the text is always crisp; new samples feed out of the slot every few seconds while the printer is on screen,
 * and the roll holds still while the pointer is on it so a code never moves away mid-copy. Everything here is labelled sample content.
 * Tear-to-copy (the receipt's signature move): pull the paper down past TEAR px and it rips off at the slot, falls away and the newest
 * code is copied; the printer then feeds fresh paper. Plain CSS transforms on HTML, so text never warps (the old WebGL strip did).
 * Mouse/pen can grab anywhere on the paper; touch only grabs the tab under the slot so the page still scrolls.
 */
type Msg = { kind: 'msg'; id: number; from: string; text: string; code: string; at: string };
type Egg = { kind: 'egg'; id: number; big: string; line: string };
type Block = Msg | Egg;
// one more than fits: the oldest slides out under the clipped bottom instead of vanishing and making the roll jump
const KEEP = 4;
const SAMPLES: [string, string][] = [
  ['UPS-Alert', 'Shipment #US-{c} arrived at Los Angeles hub.'],
  ['Acme-Ops', 'Order #{c} confirmed — invoice ready in portal.'],
  ['CloudDesk', 'Team ticket #{c} assigned to North America ops.'],
  ['VendorHub', 'Payout batch #{c} scheduled for next business day.'],
  ['FleetSync', 'Warehouse check-in ref #{c} completed at 09:40 PT.'],
];
const clock = (d = new Date()) => [d.getHours(), d.getMinutes(), d.getSeconds()].map(v => String(v).padStart(2, '0')).join(':');
let nextId = 1;
function sample(at = new Date()): Msg {
  const [from, text] = SAMPLES[Math.floor(Math.random() * SAMPLES.length)]!;
  const code = String(100000 + Math.floor(Math.random() * 900000));
  return { kind: 'msg', id: nextId++, from, text: text.replace('{c}', `${code.slice(0, 3)} ${code.slice(3)}`), code, at: clock(at) };
}
const spaced = (code: string) => `${code.slice(0, 3)} ${code.slice(3)}`;
const TEAR = 96;
const stretch = (dy: number) => (dy < TEAR ? dy * 0.75 : TEAR * 0.75 + (dy - TEAR) * 0.2);

export function Printer({ number, place, egg, ready = true, feedDelay = 350 }: { number: string; place: string; egg?: { key: string; big: string; line: string } | null; ready?: boolean; feedDelay?: number }) {
  const [blocks, setBlocks] = useState<Block[]>(() => { const now = Date.now(); return [sample(new Date(now - 90_000)), sample(new Date(now - 520_000))]; });
  const [fresh, setFresh] = useState<number | null>(null);
  const [copied, setCopied] = useState<number | null>(null);
  const host = useRef<HTMLDivElement>(null);
  const held = useRef(false);
  const still = useRef(reducedMotion());
  const roll = useRef<HTMLDivElement>(null);
  const drag = useRef<{ id: number; x: number; y: number; dx: number; dy: number } | null>(null);
  const [torn, setTorn] = useState<{ dir: number } | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  const print = (block: Block) => { setBlocks(list => [block, ...list].slice(0, KEEP)); setFresh(still.current ? null : block.id); };

  // a new sample every few seconds — only while on screen, the tab is visible and nobody is reading the roll
  useEffect(() => {
    if (still.current) return;
    let visible = true;
    const io = new IntersectionObserver(([entry]) => { visible = !!entry?.isIntersecting; });
    if (host.current) io.observe(host.current);
    const timer = window.setInterval(() => { if (visible && !held.current && !document.hidden) print(sample()); }, 6500);
    return () => { window.clearInterval(timer); io.disconnect(); };
  }, []);

  // a different area code starts a fresh roll
  const shown = useRef<string | null>(ready ? number : null);
  useEffect(() => {
    if (!ready) return;
    if (shown.current === null || shown.current === number) { shown.current = number; return; }
    shown.current = number;
    setBlocks([]);
    const t = window.setTimeout(() => print(sample()), feedDelay);
    return () => window.clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [number, ready]);
  useEffect(() => { if (egg) print({ kind: 'egg', id: nextId++, big: egg.big, line: egg.line }); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [egg?.key]);

  const copy = (m: Msg) => {
    void navigator.clipboard?.writeText(m.code).catch(() => undefined);
    setCopied(m.id);
    window.setTimeout(() => setCopied(current => (current === m.id ? null : current)), 1600);
  };
  const newest = blocks.find((b): b is Msg => b.kind === 'msg');

  const pose = (dx: number, dy: number, spring = false) => {
    const el = roll.current;
    if (!el) return;
    el.style.transition = spring ? 'transform 0.45s cubic-bezier(0.3, 1.6, 0.5, 1)' : 'none';
    el.style.transform = dx || dy ? `translate(${dx * 0.12}px, ${stretch(dy)}px) rotate(${dx * 0.025}deg)` : '';
    el.style.setProperty('--strain', String(Math.min(1, dy / TEAR)));
  };
  const tear = (dir: number) => {
    const m = newest;
    held.current = true;
    if (m) void navigator.clipboard?.writeText(m.code).catch(() => undefined);
    setToast(m ? L(`已撕下 · 参考号 ${spaced(m.code)} 已复制`, `Torn off · reference ${spaced(m.code)} copied`) : L('已撕下', 'Torn off'));
    setTorn({ dir });
    window.setTimeout(() => {
      setTorn(null); setBlocks([]); pose(0, 0); held.current = false;
      window.setTimeout(() => print(sample()), 260);
    }, 620);
    window.setTimeout(() => setToast(null), 2200);
  };
  const onDown = (event: PointerEvent<HTMLDivElement>) => {
    if (still.current || torn || event.button !== 0 || (event.target as HTMLElement).closest('button')) return;
    if (event.pointerType === 'touch' && !(event.target as HTMLElement).closest('.ol-tear-tab')) return;
    drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY, dx: 0, dy: 0 };
    event.currentTarget.setPointerCapture(event.pointerId);
    held.current = true;
  };
  const onMove = (event: PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d || d.id !== event.pointerId) return;
    d.dx = event.clientX - d.x; d.dy = Math.max(0, event.clientY - d.y);
    pose(d.dx, d.dy);
  };
  const onUp = (event: PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d || d.id !== event.pointerId) return;
    drag.current = null;
    if (d.dy >= TEAR) tear(Math.sign(d.dx) || 1);
    else { pose(0, 0, true); held.current = false; }
  };

  return <div className="ol-desk" ref={host}>
    <div className="ol-printer" aria-hidden="true">
      <div className="ol-printer-row"><span>OwnLine TP-01</span><span className="ol-led">{L('收件中 · 示例', 'Receiving · sample')}</span></div>
      <div className="ol-printer-num">{number}</div>
      <div className="ol-printer-meta">{place}</div>
      <span className="ol-slot" />
    </div>
    <div ref={roll} className="ol-roll" data-torn={torn ? (torn.dir < 0 ? 'left' : 'right') : undefined} data-grab={still.current ? undefined : ''}
      onPointerEnter={() => { held.current = true; }} onPointerLeave={() => { if (!drag.current) held.current = false; }}
      onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp}
      onFocus={() => { held.current = true; }} onBlur={() => { held.current = false; }}>
      {!still.current && <span className="ol-tear-tab" aria-hidden="true" />}
      <ol className="ol-roll-list">
        {blocks.map(b => <li key={b.id} className={b.kind === 'egg' ? 'is-egg' : undefined} data-fresh={fresh === b.id || undefined}>
          <div className="ol-roll-inner">{b.kind === 'msg' ? <>
            <p className="ol-roll-meta"><span>{b.at}</span><span>FROM {b.from}</span></p>
            <p className="ol-roll-text">{b.text}</p>
            <div className="ol-roll-code">
              <b>{spaced(b.code)}</b>
              <button type="button" onClick={() => copy(b)} data-done={copied === b.id || undefined}
                aria-label={L(`复制示例编号 ${b.code}`, `Copy sample reference ${b.code}`)}>{copied === b.id ? L('已复制 ✓', 'Copied ✓') : L('复制', 'Copy')}</button>
            </div>
          </> : <><b className="ol-roll-egg">{b.big}</b><p>{b.line}</p></>}</div>
        </li>)}
      </ol>
      <div className="ol-roll-foot">
        <b>OWNLINE</b>
        <span>{still.current ? L('示例短信', 'Sample messages') : L('示例 · 往下拽，撕下就复制', 'Sample · pull down to tear & copy')}</span>
      </div>
    </div>
    {toast && <p className="ol-tear-toast" role="status">{toast}</p>}
    <p className="ol-sr" aria-live="polite">{newest ? L(`示例短信：${newest.text}`, `Sample message: ${newest.text}`) : ''}</p>
  </div>;
}
