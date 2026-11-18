import { useEffect, useRef, useState } from 'react';
import { reducedMotion } from '../fx/effects';
import { L } from '../i18n';

/**
 * The home-page receipt printer: shows what owning a number looks like — a message arrives, its code is picked out, one tap copies it.
 * That is exactly the flow in "My numbers", so the sample teaches the product instead of decorating it.
 * Plain HTML so the text is always crisp; new samples feed out of the slot every few seconds while the printer is on screen,
 * and the roll holds still while the pointer is on it so a code never moves away mid-copy. Everything here is labelled sample content.
 */
type Msg = { kind: 'msg'; id: number; from: string; text: string; code: string; at: string };
type Egg = { kind: 'egg'; id: number; big: string; line: string };
type Block = Msg | Egg;
// one more than fits: the oldest slides out under the clipped bottom instead of vanishing and making the roll jump
const KEEP = 4;
const SAMPLES: [string, string][] = [['22000', 'Your sign-in code is {c}.'], ['32665', 'Use {c} to verify your account.'], ['89203', 'Verification code: {c}'], ['73981', 'Your one-time passcode is {c}.'], ['40404', 'Confirm your new device: {c}']];
const clock = (d = new Date()) => [d.getHours(), d.getMinutes(), d.getSeconds()].map(v => String(v).padStart(2, '0')).join(':');
let nextId = 1;
function sample(at = new Date()): Msg {
  const [from, text] = SAMPLES[Math.floor(Math.random() * SAMPLES.length)]!;
  const code = String(100000 + Math.floor(Math.random() * 900000));
  return { kind: 'msg', id: nextId++, from, text: text.replace('{c}', `${code.slice(0, 3)} ${code.slice(3)}`), code, at: clock(at) };
}
const spaced = (code: string) => `${code.slice(0, 3)} ${code.slice(3)}`;

export function Printer({ number, place, egg, ready = true }: { number: string; place: string; egg?: { key: string; big: string; line: string } | null; ready?: boolean }) {
  const [blocks, setBlocks] = useState<Block[]>(() => { const now = Date.now(); return [sample(new Date(now - 90_000)), sample(new Date(now - 520_000))]; });
  const [fresh, setFresh] = useState<number | null>(null);
  const [copied, setCopied] = useState<number | null>(null);
  const host = useRef<HTMLDivElement>(null);
  const held = useRef(false);
  const still = useRef(reducedMotion());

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
    const t = window.setTimeout(() => print(sample()), 350);
    return () => window.clearTimeout(t);
  }, [number, ready]);
  useEffect(() => { if (egg) print({ kind: 'egg', id: nextId++, big: egg.big, line: egg.line }); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [egg?.key]);

  const copy = (m: Msg) => {
    void navigator.clipboard?.writeText(m.code).catch(() => undefined);
    setCopied(m.id);
    window.setTimeout(() => setCopied(current => (current === m.id ? null : current)), 1600);
  };
  const newest = blocks.find((b): b is Msg => b.kind === 'msg');

  return <div className="ol-desk" ref={host}>
    <div className="ol-printer" aria-hidden="true">
      <div className="ol-printer-row"><span>OwnLine TP-01</span><span className="ol-led">{L('收件中 · 示例', 'Receiving · sample')}</span></div>
      <div className="ol-printer-num">{number}</div>
      <div className="ol-printer-meta">{place}</div>
      <span className="ol-slot" />
    </div>
    <div className="ol-roll" onPointerEnter={() => { held.current = true; }} onPointerLeave={() => { held.current = false; }}
      onFocus={() => { held.current = true; }} onBlur={() => { held.current = false; }}>
      <ol className="ol-roll-list">
        {blocks.map(b => <li key={b.id} className={b.kind === 'egg' ? 'is-egg' : undefined} data-fresh={fresh === b.id || undefined}>
          <div className="ol-roll-inner">{b.kind === 'msg' ? <>
            <p className="ol-roll-meta"><span>{b.at}</span><span>FROM {b.from}</span></p>
            <p className="ol-roll-text">{b.text}</p>
            <div className="ol-roll-code">
              <b>{spaced(b.code)}</b>
              <button type="button" onClick={() => copy(b)} data-done={copied === b.id || undefined}
                aria-label={L(`复制示例验证码 ${b.code}`, `Copy sample code ${b.code}`)}>{copied === b.id ? L('已复制 ✓', 'Copied ✓') : L('复制', 'Copy')}</button>
            </div>
          </> : <><b className="ol-roll-egg">{b.big}</b><p>{b.line}</p></>}</div>
        </li>)}
      </ol>
      <div className="ol-roll-foot">
        <b>OWNLINE</b>
        <span>{L('以上为示例短信', 'Sample messages above')}</span>
        <span>{L('买号后，真实短信在“我的号码”里这样显示', 'After you buy, real messages show like this in "My numbers"')}</span>
      </div>
    </div>
    <p className="ol-sr" aria-live="polite">{newest ? L(`示例短信：${newest.text}`, `Sample message: ${newest.text}`) : ''}</p>
  </div>;
}
