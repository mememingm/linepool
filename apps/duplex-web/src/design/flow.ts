/**
 * Shared hooks into the background flow field. The field idles slowly and answers user actions: anything that matters
 * (a code copied, an area picked, a message arriving) sends a pulse that ripples out from where it happened.
 */
export type FlowVariant = 'carrier' | 'contour' | 'mist';
export const FLOW_VARIANTS: FlowVariant[] = ['carrier', 'contour', 'mist'];

const KEY_MOTION = 'dx-flow-motion';
const KEY_VARIANT = 'dx-flow';

function read(key: string): string | null {
  try { return window.localStorage.getItem(key); } catch { return null; }
}
function write(key: string, value: string) {
  try { window.localStorage.setItem(key, value); } catch { /* private mode: the choice lasts for this page only */ }
}

/** `?flow=contour` switches the look (kept for later visits); default is the carrier-wave field. */
export function readVariant(): FlowVariant {
  const query = new URLSearchParams(window.location.search).get('flow');
  if (query && (FLOW_VARIANTS as string[]).includes(query)) { write(KEY_VARIANT, query); return query as FlowVariant; }
  const stored = read(KEY_VARIANT);
  return stored && (FLOW_VARIANTS as string[]).includes(stored) ? stored as FlowVariant : 'carrier';
}

/** People can stop the motion from the footer; the field then holds one still frame. */
export function readMotion(): boolean { return read(KEY_MOTION) !== 'off'; }
export function setMotion(on: boolean) {
  write(KEY_MOTION, on ? 'on' : 'off');
  window.dispatchEvent(new CustomEvent('dx:flow-motion', { detail: on }));
}

export type PulseDetail = { x: number; y: number; strength?: number };

/** Ripple from an element's centre (or from an explicit point in CSS pixels). */
export function pulse(from: Element | PulseDetail | null | undefined, strength = 1) {
  if (typeof window === 'undefined') return;
  let x = window.innerWidth / 2;
  let y = window.innerHeight / 2;
  if (from instanceof Element) {
    const box = from.getBoundingClientRect();
    x = box.left + box.width / 2; y = box.top + box.height / 2;
  } else if (from) { x = from.x; y = from.y; strength = from.strength ?? strength; }
  window.dispatchEvent(new CustomEvent<PulseDetail>('dx:pulse', { detail: { x, y, strength } }));
}
