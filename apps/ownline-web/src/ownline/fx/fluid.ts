/**
 * Small WebGL2 stable-fluids solver tuned to look like ink in water.
 * The dye texture stores densities (r = ink, g = vermilion), not colours, so the
 * palette can follow the light/dark theme at display time.
 * Returns null when WebGL2 or float render targets are unavailable; callers then show the static backdrop.
 */

type Fbo = { tex: WebGLTexture; fbo: WebGLFramebuffer; w: number; h: number };
type DoubleFbo = { read: Fbo; write: Fbo; swap(): void; w: number; h: number };
export type InkPalette = { ink: [number, number, number]; seal: [number, number, number]; opacity: number };

const VERT = `#version 300 es
precision highp float;
in vec2 aPos; uniform vec2 texel;
out vec2 vUv; out vec2 vL; out vec2 vR; out vec2 vT; out vec2 vB;
void main(){ vUv=aPos*.5+.5; vL=vUv-vec2(texel.x,0.); vR=vUv+vec2(texel.x,0.); vT=vUv+vec2(0.,texel.y); vB=vUv-vec2(0.,texel.y); gl_Position=vec4(aPos,0.,1.); }`;
const HEAD = `#version 300 es
precision highp float; precision highp sampler2D;
in vec2 vUv; in vec2 vL; in vec2 vR; in vec2 vT; in vec2 vB; out vec4 o;
`;
const FRAG = {
  splat: `${HEAD}uniform sampler2D uTarget; uniform float aspect; uniform vec3 color; uniform vec2 point; uniform float radius;
void main(){ vec2 p=vUv-point; p.x*=aspect; vec3 s=exp(-dot(p,p)/radius)*color; o=vec4(texture(uTarget,vUv).xyz+s,1.); }`,
  advect: `${HEAD}uniform sampler2D uVelocity; uniform sampler2D uSource; uniform vec2 simTexel; uniform float dt; uniform float dissipation;
void main(){ vec2 c=vUv-dt*texture(uVelocity,vUv).xy*simTexel; vec4 r=texture(uSource,c)/(1.+dissipation*dt); o=vec4(r.xyz,1.); }`,
  divergence: `${HEAD}uniform sampler2D uVelocity;
void main(){ float L=texture(uVelocity,vL).x; float R=texture(uVelocity,vR).x; float T=texture(uVelocity,vT).y; float B=texture(uVelocity,vB).y; vec2 C=texture(uVelocity,vUv).xy;
if(vL.x<0.)L=-C.x; if(vR.x>1.)R=-C.x; if(vT.y>1.)T=-C.y; if(vB.y<0.)B=-C.y; o=vec4(.5*(R-L+T-B),0.,0.,1.); }`,
  curl: `${HEAD}uniform sampler2D uVelocity;
void main(){ float L=texture(uVelocity,vL).y; float R=texture(uVelocity,vR).y; float T=texture(uVelocity,vT).x; float B=texture(uVelocity,vB).x; o=vec4(.5*(R-L-T+B),0.,0.,1.); }`,
  vorticity: `${HEAD}uniform sampler2D uVelocity; uniform sampler2D uCurl; uniform float curl; uniform float dt;
void main(){ float L=texture(uCurl,vL).x; float R=texture(uCurl,vR).x; float T=texture(uCurl,vT).x; float B=texture(uCurl,vB).x; float C=texture(uCurl,vUv).x;
vec2 f=.5*vec2(abs(T)-abs(B),abs(R)-abs(L)); f/=length(f)+1e-4; f*=curl*C; f.y*=-1.; vec2 v=texture(uVelocity,vUv).xy+f*dt; o=vec4(clamp(v,-1000.,1000.),0.,1.); }`,
  pressure: `${HEAD}uniform sampler2D uPressure; uniform sampler2D uDivergence;
void main(){ float L=texture(uPressure,vL).x; float R=texture(uPressure,vR).x; float T=texture(uPressure,vT).x; float B=texture(uPressure,vB).x; float d=texture(uDivergence,vUv).x; o=vec4((L+R+B+T-d)*.25,0.,0.,1.); }`,
  gradient: `${HEAD}uniform sampler2D uPressure; uniform sampler2D uVelocity;
void main(){ float L=texture(uPressure,vL).x; float R=texture(uPressure,vR).x; float T=texture(uPressure,vT).x; float B=texture(uPressure,vB).x; vec2 v=texture(uVelocity,vUv).xy-vec2(R-L,T-B); o=vec4(v,0.,1.); }`,
  clear: `${HEAD}uniform sampler2D uTexture; uniform float value;
void main(){ o=value*texture(uTexture,vUv); }`,
  display: `${HEAD}uniform sampler2D uDye; uniform vec3 inkColor; uniform vec3 sealColor; uniform float opacity; uniform vec2 dyeTexel;
float hash(vec2 p){ return fract(sin(dot(p,vec2(12.9898,78.233)))*43758.5453); }
void main(){
  vec3 c=texture(uDye,vUv).rgb;
  vec3 n=(texture(uDye,vL).rgb+texture(uDye,vR).rgb+texture(uDye,vT).rgb+texture(uDye,vB).rgb)*.25;
  float ink=1.-exp(-max(c.r,0.)*1.5); float seal=1.-exp(-max(c.g,0.)*1.7);
  float edge=clamp(length(c.rg-n.rg)*6.,0.,.35);                 // darker rims where ink meets water
  float grain=.88+.12*hash(floor(vUv/dyeTexel*.5));
  float a=clamp(max(ink,seal)+edge*max(ink,seal),0.,1.)*opacity*grain;
  vec3 col=mix(inkColor,sealColor,clamp(seal/(ink+seal+1e-4),0.,1.));
  o=vec4(col*a,a);
}`,
};

export class InkFluid {
  private gl: WebGL2RenderingContext;
  private progs: Record<keyof typeof FRAG, { p: WebGLProgram; u: Record<string, WebGLUniformLocation | null> }>;
  private vel!: DoubleFbo; private dye!: DoubleFbo; private pressure!: DoubleFbo; private div!: Fbo; private curlFbo!: Fbo;
  private last = performance.now();
  private raf = 0;
  private running = false;
  private pointer = { x: 0.5, y: 0.5, dx: 0, dy: 0, moved: false, seen: false };
  private idle = 0;
  private cleanup: (() => void)[] = [];

  static create(canvas: HTMLCanvasElement, palette: () => InkPalette) {
    const gl = canvas.getContext('webgl2', { alpha: true, premultipliedAlpha: true, antialias: false, depth: false, stencil: false, preserveDrawingBuffer: false });
    if (!gl || !gl.getExtension('EXT_color_buffer_float')) return null;
    gl.getExtension('OES_texture_float_linear');
    try { return new InkFluid(canvas, gl, palette); } catch { return null; }
  }

  private constructor(private canvas: HTMLCanvasElement, gl: WebGL2RenderingContext, private palette: () => InkPalette) {
    this.gl = gl;
    const vs = this.shader(gl.VERTEX_SHADER, VERT);
    this.progs = Object.fromEntries(Object.entries(FRAG).map(([name, src]) => {
      const p = gl.createProgram()!;
      gl.attachShader(p, vs); gl.attachShader(p, this.shader(gl.FRAGMENT_SHADER, src));
      gl.bindAttribLocation(p, 0, 'aPos'); gl.linkProgram(p);
      if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p) ?? 'link');
      const u: Record<string, WebGLUniformLocation | null> = {};
      const count = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS) as number;
      for (let i = 0; i < count; i++) { const info = gl.getActiveUniform(p, i)!; u[info.name] = gl.getUniformLocation(p, info.name); }
      return [name, { p, u }];
    })) as InkFluid['progs'];
    const buffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.enableVertexAttribArray(0);
    this.resize(true);
    const onMove = (event: PointerEvent) => this.move(event.clientX, event.clientY);
    const onDown = (event: PointerEvent) => {
      const p = this.local(event.clientX, event.clientY);
      if (p) this.burst(p.x, p.y, true);
    };
    const onResize = () => this.resize();
    window.addEventListener('pointermove', onMove, { passive: true });
    window.addEventListener('pointerdown', onDown, { passive: true });
    window.addEventListener('resize', onResize);
    this.cleanup.push(() => { window.removeEventListener('pointermove', onMove); window.removeEventListener('pointerdown', onDown); window.removeEventListener('resize', onResize); });
    // Opening: a few drops fall onto the paper.
    [[0.18, 0.62, 0], [0.8, 0.7, 260], [0.52, 0.32, 520], [0.9, 0.28, 900]].forEach(([x, y, delay]) => window.setTimeout(() => this.burst(x!, y!, delay === 520), delay));
  }

  private shader(type: number, src: string) {
    const gl = this.gl; const s = gl.createShader(type)!;
    gl.shaderSource(s, src); gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) ?? 'compile');
    return s;
  }

  private fbo(w: number, h: number): Fbo {
    const gl = this.gl;
    const tex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, w, h, 0, gl.RGBA, gl.HALF_FLOAT, null);
    const fbo = gl.createFramebuffer()!;
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    gl.viewport(0, 0, w, h); gl.clearColor(0, 0, 0, 1); gl.clear(gl.COLOR_BUFFER_BIT);
    return { tex, fbo, w, h };
  }
  private double(w: number, h: number): DoubleFbo {
    let a = this.fbo(w, h), b = this.fbo(w, h);
    return { get read() { return a; }, get write() { return b; }, swap() { [a, b] = [b, a]; }, w, h };
  }
  private dims(res: number) {
    const aspect = this.canvas.width / Math.max(1, this.canvas.height);
    return aspect >= 1 ? [Math.round(res * aspect), res] : [res, Math.round(res / aspect)];
  }

  private resize(force = false) {
    const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    const w = Math.max(1, Math.floor(this.canvas.clientWidth * dpr)), h = Math.max(1, Math.floor(this.canvas.clientHeight * dpr));
    if (!force && w === this.canvas.width && h === this.canvas.height) return;
    this.canvas.width = w; this.canvas.height = h;
    const small = Math.min(w, h) < 500;
    const [sw, sh] = this.dims(small ? 96 : 128);
    const [dw, dh] = this.dims(small ? 384 : 640);
    this.vel = this.double(sw!, sh!); this.pressure = this.double(sw!, sh!);
    this.div = this.fbo(sw!, sh!); this.curlFbo = this.fbo(sw!, sh!);
    this.dye = this.double(dw!, dh!);
  }

  private local(cx: number, cy: number) {
    const r = this.canvas.getBoundingClientRect();
    if (cx < r.left || cx > r.right || cy < r.top || cy > r.bottom) return null;
    return { x: (cx - r.left) / r.width, y: 1 - (cy - r.top) / r.height };
  }
  private move(cx: number, cy: number) {
    const p = this.local(cx, cy);
    if (!p) { this.pointer.seen = false; return; }
    if (this.pointer.seen) { this.pointer.dx += p.x - this.pointer.x; this.pointer.dy += p.y - this.pointer.y; this.pointer.moved = true; }
    this.pointer.x = p.x; this.pointer.y = p.y; this.pointer.seen = true; this.idle = 0;
  }

  /** A drop of ink (or vermilion) with a swirl around it. */
  burst(x: number, y: number, seal = false) {
    const strength = 0.9 + Math.random() * 0.6;
    for (let i = 0; i < 6; i++) {
      const angle = (i / 6) * Math.PI * 2 + Math.random();
      this.splat(x, y, Math.cos(angle) * 260, Math.sin(angle) * 260, [seal ? 0.15 : strength * 0.5, seal ? strength * 0.6 : 0, 0], 0.0009);
    }
    this.splat(x, y, 0, 0, [seal ? 0.1 : strength, seal ? strength * 1.2 : 0, 0], 0.0022);
  }

  private bind(name: keyof typeof FRAG, target: Fbo | null, texel: [number, number]) {
    const gl = this.gl; const prog = this.progs[name];
    gl.useProgram(prog.p);
    gl.uniform2f(prog.u.texel!, texel[0], texel[1]);
    if (target) { gl.bindFramebuffer(gl.FRAMEBUFFER, target.fbo); gl.viewport(0, 0, target.w, target.h); }
    else { gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.viewport(0, 0, this.canvas.width, this.canvas.height); }
    return prog.u;
  }
  private tex(unit: number, fbo: Fbo) { const gl = this.gl; gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D, fbo.tex); return unit; }
  private draw() { this.gl.drawArrays(this.gl.TRIANGLE_STRIP, 0, 4); }

  private splat(x: number, y: number, dx: number, dy: number, color: [number, number, number], radius: number) {
    const gl = this.gl; const aspect = this.canvas.width / this.canvas.height;
    let u = this.bind('splat', this.vel.write, [1 / this.vel.w, 1 / this.vel.h]);
    gl.uniform1i(u.uTarget!, this.tex(0, this.vel.read)); gl.uniform1f(u.aspect!, aspect); gl.uniform2f(u.point!, x, y);
    gl.uniform3f(u.color!, dx, dy, 0); gl.uniform1f(u.radius!, radius * (aspect > 1 ? aspect : 1));
    this.draw(); this.vel.swap();
    u = this.bind('splat', this.dye.write, [1 / this.dye.w, 1 / this.dye.h]);
    gl.uniform1i(u.uTarget!, this.tex(0, this.dye.read)); gl.uniform1f(u.aspect!, aspect); gl.uniform2f(u.point!, x, y);
    gl.uniform3f(u.color!, ...color); gl.uniform1f(u.radius!, radius * (aspect > 1 ? aspect : 1));
    this.draw(); this.dye.swap();
  }

  private step(dt: number) {
    const gl = this.gl; const st: [number, number] = [1 / this.vel.w, 1 / this.vel.h];
    gl.disable(gl.BLEND);
    let u = this.bind('curl', this.curlFbo, st); gl.uniform1i(u.uVelocity!, this.tex(0, this.vel.read)); this.draw();
    u = this.bind('vorticity', this.vel.write, st); gl.uniform1i(u.uVelocity!, this.tex(0, this.vel.read)); gl.uniform1i(u.uCurl!, this.tex(1, this.curlFbo));
    gl.uniform1f(u.curl!, 22); gl.uniform1f(u.dt!, dt); this.draw(); this.vel.swap();
    u = this.bind('divergence', this.div, st); gl.uniform1i(u.uVelocity!, this.tex(0, this.vel.read)); this.draw();
    u = this.bind('clear', this.pressure.write, st); gl.uniform1i(u.uTexture!, this.tex(0, this.pressure.read)); gl.uniform1f(u.value!, 0.8); this.draw(); this.pressure.swap();
    for (let i = 0; i < 18; i++) {
      u = this.bind('pressure', this.pressure.write, st); gl.uniform1i(u.uPressure!, this.tex(0, this.pressure.read)); gl.uniform1i(u.uDivergence!, this.tex(1, this.div)); this.draw(); this.pressure.swap();
    }
    u = this.bind('gradient', this.vel.write, st); gl.uniform1i(u.uPressure!, this.tex(0, this.pressure.read)); gl.uniform1i(u.uVelocity!, this.tex(1, this.vel.read)); this.draw(); this.vel.swap();
    u = this.bind('advect', this.vel.write, st); gl.uniform2f(u.simTexel!, ...st); gl.uniform1i(u.uVelocity!, this.tex(0, this.vel.read)); gl.uniform1i(u.uSource!, this.tex(0, this.vel.read));
    gl.uniform1f(u.dt!, dt); gl.uniform1f(u.dissipation!, 0.35); this.draw(); this.vel.swap();
    u = this.bind('advect', this.dye.write, [1 / this.dye.w, 1 / this.dye.h]); gl.uniform2f(u.simTexel!, ...st); gl.uniform1i(u.uVelocity!, this.tex(0, this.vel.read)); gl.uniform1i(u.uSource!, this.tex(1, this.dye.read));
    gl.uniform1f(u.dt!, dt); gl.uniform1f(u.dissipation!, 0.42); this.draw(); this.dye.swap();
  }

  private render() {
    const gl = this.gl; const pal = this.palette();
    gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
    const u = this.bind('display', null, [1 / this.dye.w, 1 / this.dye.h]);
    gl.uniform1i(u.uDye!, this.tex(0, this.dye.read)); gl.uniform3f(u.inkColor!, ...pal.ink); gl.uniform3f(u.sealColor!, ...pal.seal);
    gl.uniform1f(u.opacity!, pal.opacity); gl.uniform2f(u.dyeTexel!, 1 / this.dye.w, 1 / this.dye.h);
    this.draw();
  }

  private frame = () => {
    if (!this.running) return;
    const now = performance.now(); const dt = Math.min((now - this.last) / 1000, 1 / 30); this.last = now;
    this.resize();
    if (this.pointer.moved) {
      const speed = Math.hypot(this.pointer.dx, this.pointer.dy);
      this.splat(this.pointer.x, this.pointer.y, this.pointer.dx * 5200, this.pointer.dy * 5200, [Math.min(0.5, 0.06 + speed * 9), 0, 0], 0.00035);
      this.pointer.dx = 0; this.pointer.dy = 0; this.pointer.moved = false;
    }
    this.idle += dt;
    if (this.idle > 2.6) { this.idle = 0; this.burst(0.08 + Math.random() * 0.84, 0.2 + Math.random() * 0.6, Math.random() < 0.22); }
    this.step(dt); this.render();
    this.raf = requestAnimationFrame(this.frame);
  };

  start() { if (this.running) return; this.running = true; this.last = performance.now(); this.raf = requestAnimationFrame(this.frame); }
  stop() { this.running = false; cancelAnimationFrame(this.raf); }
  destroy() { this.stop(); this.cleanup.forEach(fn => fn()); this.gl.getExtension('WEBGL_lose_context')?.loseContext(); }
}
