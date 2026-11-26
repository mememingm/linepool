/**
 * Thermal paper strip (WebGL 1, no dependencies).
 *
 * A verlet chain of N points hangs from the printer slot; each point carries a COLS-wide row of vertices that curl near the free end.
 * The strip sways with the pointer, can be grabbed, and tears off when pulled too far — the torn piece falls and fades.
 * The caller draws the receipt into `source` (a 2D canvas, SOURCE_WIDTH px wide) and calls `markDirty()` when it changes.
 */
export const SOURCE_WIDTH = 512;

export type PaperOptions = {
  /** Element the canvas covers; pointer coordinates are taken relative to it. */
  host: HTMLElement;
  source: HTMLCanvasElement;
  /** Slot centre in host pixels. */
  slot: () => { x: number; y: number };
  /** Height of printed content in source px (how much paper should hang out). */
  contentHeight: () => number;
  /** Lowest y (host px) the free end may reach. */
  floor: () => number;
  onTear: () => void;
};

export type PaperStrip = { tick: () => void; markDirty: () => void; tear: () => void; resize: () => void; destroy: () => void };

const N = 44, COLS = 6;

const VS = `
attribute vec3 aPos; attribute vec2 aUv; attribute float aShade;
uniform vec2 uView; uniform vec2 uOffset; uniform float uRot; uniform vec2 uPivot;
varying vec2 vUv; varying float vShade;
void main() {
  vec2 p = aPos.xy - uPivot; float c = cos(uRot), s = sin(uRot);
  p = vec2(p.x * c - p.y * s, p.x * s + p.y * c) + uPivot + uOffset;
  gl_Position = vec4(p.x / uView.x * 2.0 - 1.0, 1.0 - p.y / uView.y * 2.0, clamp(-aPos.z / 900.0, -1.0, 1.0), 1.0);
  vUv = aUv; vShade = aShade;
}`;
const FS = `
precision mediump float;
uniform sampler2D uTex; uniform float uAlpha; uniform float uShadow;
varying vec2 vUv; varying float vShade;
void main() {
  if (uShadow > 0.5) { gl_FragColor = vec4(0.0, 0.0, 0.0, 0.10 * uAlpha); return; }
  vec4 t = texture2D(uTex, vUv);
  gl_FragColor = vec4(t.rgb * vShade, uAlpha);
}`;

type Piece = { pos: Float32Array; uv: Float32Array; shade: Float32Array; tex: WebGLTexture; vy: number; vr: number; y: number; rot: number; life: number; pivot: [number, number] };

export function createPaperStrip(canvas: HTMLCanvasElement, opt: PaperOptions): PaperStrip | null {
  let gl: WebGLRenderingContext | null = null;
  try { gl = canvas.getContext('webgl', { antialias: true, alpha: true, premultipliedAlpha: false }); } catch { gl = null; }
  if (!gl) return null;
  const compile = (type: number, src: string) => { const sh = gl!.createShader(type)!; gl!.shaderSource(sh, src); gl!.compileShader(sh); return gl!.getShaderParameter(sh, gl!.COMPILE_STATUS) ? sh : null; };
  const vs = compile(gl.VERTEX_SHADER, VS), fs = compile(gl.FRAGMENT_SHADER, FS);
  if (!vs || !fs) return null;
  const prog = gl.createProgram()!;
  gl.attachShader(prog, vs); gl.attachShader(prog, fs); gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) return null;
  gl.useProgram(prog);
  const loc = {
    pos: gl.getAttribLocation(prog, 'aPos'), uv: gl.getAttribLocation(prog, 'aUv'), shade: gl.getAttribLocation(prog, 'aShade'),
    view: gl.getUniformLocation(prog, 'uView'), offset: gl.getUniformLocation(prog, 'uOffset'), rot: gl.getUniformLocation(prog, 'uRot'), pivot: gl.getUniformLocation(prog, 'uPivot'),
    tex: gl.getUniformLocation(prog, 'uTex'), alpha: gl.getUniformLocation(prog, 'uAlpha'), shadow: gl.getUniformLocation(prog, 'uShadow'),
  };
  const idx: number[] = [];
  for (let i = 0; i < N - 1; i++) for (let j = 0; j < COLS - 1; j++) { const a = i * COLS + j, b = a + 1, c = a + COLS, d = c + 1; idx.push(a, c, b, b, c, d); }
  const ibo = gl.createBuffer()!; gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ibo); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(idx), gl.STATIC_DRAW);
  const bPos = gl.createBuffer()!, bUv = gl.createBuffer()!, bShade = gl.createBuffer()!;
  const pos = new Float32Array(N * COLS * 3), uv = new Float32Array(N * COLS * 2), shade = new Float32Array(N * COLS);

  const makeTexture = (src: TexImageSource) => {
    const t = gl!.createTexture()!; gl!.bindTexture(gl!.TEXTURE_2D, t);
    gl!.texParameteri(gl!.TEXTURE_2D, gl!.TEXTURE_MIN_FILTER, gl!.LINEAR); gl!.texParameteri(gl!.TEXTURE_2D, gl!.TEXTURE_MAG_FILTER, gl!.LINEAR);
    gl!.texParameteri(gl!.TEXTURE_2D, gl!.TEXTURE_WRAP_S, gl!.CLAMP_TO_EDGE); gl!.texParameteri(gl!.TEXTURE_2D, gl!.TEXTURE_WRAP_T, gl!.CLAMP_TO_EDGE);
    gl!.texImage2D(gl!.TEXTURE_2D, 0, gl!.RGBA, gl!.RGBA, gl!.UNSIGNED_BYTE, src);
    return t;
  };
  let tex = makeTexture(opt.source);
  let dirty = false;

  gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LEQUAL);
  gl.enable(gl.BLEND); gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
  gl.clearColor(0, 0, 0, 0);

  let W = 1, H = 1, PW = 250, scale = PW / SOURCE_WIDTH, len = 60, origin = { x: 0, y: 0 };
  type P = { x: number; y: number; z: number };
  let pts: P[] = [], prev: P[] = [];
  const pieces: Piece[] = [];
  const ptr = { x: -9999, y: -9999, vx: 0, vy: 0 };
  let grab = -1;

  const reset = () => { pts = []; prev = []; for (let i = 0; i < N; i++) { pts.push({ x: origin.x, y: origin.y + i * 2, z: 0 }); prev.push({ x: origin.x, y: origin.y + i * 2, z: 0 }); } len = 30; };
  const resize = () => {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    W = Math.max(1, opt.host.clientWidth); H = Math.max(1, opt.host.clientHeight);
    canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr);
    gl!.viewport(0, 0, canvas.width, canvas.height);
    PW = Math.min(250, W * 0.62); scale = PW / SOURCE_WIDTH;
    origin = opt.slot();
    if (!pts.length) reset();
  };

  const local = (e: PointerEvent) => { const b = opt.host.getBoundingClientRect(); return { x: e.clientX - b.left, y: e.clientY - b.top }; };
  const onDown = (e: PointerEvent) => {
    const p = local(e); let best = -1, bd = 70;
    pts.forEach((q, i) => { const d = Math.hypot(q.x - p.x, q.y - p.y); if (i > 2 && d < bd) { bd = d; best = i; } });
    if (best < 0) return;
    grab = best; ptr.x = p.x; ptr.y = p.y; canvas.setPointerCapture?.(e.pointerId); canvas.style.cursor = 'grabbing'; e.preventDefault();
  };
  const onMove = (e: PointerEvent) => { const p = local(e); ptr.vx = p.x - ptr.x; ptr.vy = p.y - ptr.y; ptr.x = p.x; ptr.y = p.y; };
  const onUp = () => { grab = -1; canvas.style.cursor = ''; };
  canvas.addEventListener('pointerdown', onDown);
  window.addEventListener('pointermove', onMove, { passive: true });
  canvas.addEventListener('pointerup', onUp); canvas.addEventListener('pointercancel', onUp);

  const step = () => {
    const target = Math.min(opt.contentHeight() * scale, opt.floor() - origin.y);
    len += (Math.max(30, target) - len) * 0.22;
    const seg = len / (N - 1);
    for (let i = 1; i < N; i++) {
      const p = pts[i]!, q = prev[i]!;
      const vx = (p.x - q.x) * 0.96, vy = (p.y - q.y) * 0.96, vz = (p.z - q.z) * 0.9;
      q.x = p.x; q.y = p.y; q.z = p.z;
      p.x += vx; p.y += vy + 0.45; p.z += vz;
      const d = Math.hypot(p.x - ptr.x, p.y - ptr.y);
      if (d < 120) { const f = (1 - d / 120) * 0.35; p.x += ptr.vx * f; p.z += ptr.vx * f * 1.6; }
    }
    ptr.vx *= 0.6; ptr.vy *= 0.6;
    if (grab > 0) {
      pts[grab]!.x = ptr.x; pts[grab]!.y = ptr.y;
      if (Math.hypot(ptr.x - origin.x, ptr.y - origin.y) > seg * grab * 1.32 + 30) { tear(); return; }
    }
    for (let it = 0; it < 16; it++) {
      pts[0]!.x = origin.x; pts[0]!.y = origin.y; pts[0]!.z = 0;
      pts[1]!.x = origin.x; pts[1]!.y = origin.y + seg; pts[1]!.z = 0;
      for (let i = 0; i < N - 1; i++) {
        const p = pts[i]!, q = pts[i + 1]!;
        const dx = q.x - p.x, dy = q.y - p.y, dz = q.z - p.z, d = Math.hypot(dx, dy, dz) || 1, k = (d - seg) / d * 0.5;
        if (i > 1) { p.x += dx * k; p.y += dy * k; p.z += dz * k; }
        if (i + 1 !== grab) { const m = i > 1 ? 1 : 2; q.x -= dx * k * m; q.y -= dy * k * m; q.z -= dz * k * m; }
      }
      if (grab > 0) { pts[grab]!.x = ptr.x; pts[grab]!.y = ptr.y; }
    }
  };

  const build = () => {
    const vmax = Math.min(1, len / scale / opt.source.height);
    for (let i = 0; i < N; i++) {
      const p = pts[i]!, q = pts[Math.min(N - 1, i + 1)]!, o = pts[Math.max(0, i - 1)]!;
      let tx = q.x - o.x, ty = q.y - o.y; const tl = Math.hypot(tx, ty) || 1; tx /= tl; ty /= tl;
      // screen y points down, so (ty, -tx) is the normal pointing to the strip's left edge for u = 0
      const t = i / (N - 1), curl = t ** 3 * 0.9 + p.z * 0.01, nx = ty, ny = -tx;
      for (let j = 0; j < COLS; j++) {
        const u = j / (COLS - 1), s = (u - 0.5) * PW, a = curl * (u - 0.5) * 2, k = (i * COLS + j) * 3;
        pos[k] = p.x + nx * s * Math.cos(a); pos[k + 1] = p.y + ny * s * Math.cos(a); pos[k + 2] = p.z + Math.abs(s) * Math.sin(Math.abs(a)) * 0.9 + s * 0.02 * p.z;
        uv[(i * COLS + j) * 2] = u; uv[(i * COLS + j) * 2 + 1] = t * vmax;
        // cheap lighting from the upper left: curled-up right edges catch light, the left edges fall into shade
        const tilt = Math.sin(Math.abs(a)) * (s < 0 ? -1 : 1);
        shade[i * COLS + j] = Math.max(0.74, Math.min(1.03, 0.9 + 0.1 * Math.cos(a) + tilt * 0.08 - Math.min(0.1, Math.abs(p.z) * 0.0015)));
      }
    }
  };

  const draw = (P: Float32Array, U: Float32Array, S: Float32Array, texture: WebGLTexture, alpha: number, offset: [number, number], rot: number, pivot: [number, number]) => {
    const g = gl!;
    g.bindBuffer(g.ARRAY_BUFFER, bPos); g.bufferData(g.ARRAY_BUFFER, P, g.DYNAMIC_DRAW); g.enableVertexAttribArray(loc.pos); g.vertexAttribPointer(loc.pos, 3, g.FLOAT, false, 0, 0);
    g.bindBuffer(g.ARRAY_BUFFER, bUv); g.bufferData(g.ARRAY_BUFFER, U, g.DYNAMIC_DRAW); g.enableVertexAttribArray(loc.uv); g.vertexAttribPointer(loc.uv, 2, g.FLOAT, false, 0, 0);
    g.bindBuffer(g.ARRAY_BUFFER, bShade); g.bufferData(g.ARRAY_BUFFER, S, g.DYNAMIC_DRAW); g.enableVertexAttribArray(loc.shade); g.vertexAttribPointer(loc.shade, 1, g.FLOAT, false, 0, 0);
    g.activeTexture(g.TEXTURE0); g.bindTexture(g.TEXTURE_2D, texture); g.uniform1i(loc.tex, 0);
    g.uniform1f(loc.rot, rot); g.uniform2f(loc.pivot, pivot[0], pivot[1]); g.uniform1f(loc.alpha, alpha);
    // soft shadow first, offset down-right, without depth writes
    g.depthMask(false); g.uniform1f(loc.shadow, 1); g.uniform2f(loc.offset, offset[0] + 10, offset[1] + 12); g.drawElements(g.TRIANGLES, idx.length, g.UNSIGNED_SHORT, 0);
    g.depthMask(true); g.uniform1f(loc.shadow, 0); g.uniform2f(loc.offset, offset[0], offset[1]); g.drawElements(g.TRIANGLES, idx.length, g.UNSIGNED_SHORT, 0);
  };

  function tear() {
    build();
    const copy = document.createElement('canvas'); copy.width = opt.source.width; copy.height = opt.source.height; copy.getContext('2d')?.drawImage(opt.source, 0, 0);
    const mid = pts[Math.floor(N / 2)]!;
    pieces.push({ pos: pos.slice(), uv: uv.slice(), shade: shade.slice(), tex: makeTexture(copy), vy: 2, vr: (Math.random() - 0.5) * 0.02, y: 0, rot: 0, life: 0, pivot: [mid.x, mid.y] });
    grab = -1; canvas.style.cursor = '';
    reset();
    opt.onTear();
  }

  const tick = () => {
    const g = gl!;
    if (dirty) { g.bindTexture(g.TEXTURE_2D, tex); g.texImage2D(g.TEXTURE_2D, 0, g.RGBA, g.RGBA, g.UNSIGNED_BYTE, opt.source); dirty = false; }
    step(); build();
    g.uniform2f(loc.view, W, H);
    g.clear(g.COLOR_BUFFER_BIT | g.DEPTH_BUFFER_BIT);
    for (let k = pieces.length - 1; k >= 0; k--) {
      const f = pieces[k]!; f.life++; f.vy += 0.6; f.y += f.vy; f.rot += f.vr;
      if (f.life > 70) { g.deleteTexture(f.tex); pieces.splice(k, 1); continue; }
      draw(f.pos, f.uv, f.shade, f.tex, Math.max(0, 1 - f.life / 70), [0, f.y], f.rot, f.pivot);
    }
    draw(pos, uv, shade, tex, 1, [0, 0], 0, [0, 0]);
  };

  resize();
  // settle the hanging strip before the first frame so it never starts as a crumpled stub
  for (let i = 0; i < 120; i++) step();
  return {
    tick, resize, tear,
    markDirty: () => { dirty = true; },
    destroy: () => {
      canvas.removeEventListener('pointerdown', onDown); window.removeEventListener('pointermove', onMove);
      canvas.removeEventListener('pointerup', onUp); canvas.removeEventListener('pointercancel', onUp);
      for (const f of pieces) gl!.deleteTexture(f.tex);
      gl!.deleteTexture(tex); gl!.deleteBuffer(bPos); gl!.deleteBuffer(bUv); gl!.deleteBuffer(bShade); gl!.deleteBuffer(ibo); gl!.deleteProgram(prog);
      tex = null as unknown as WebGLTexture;
    },
  };
}
