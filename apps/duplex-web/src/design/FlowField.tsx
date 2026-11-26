import { useEffect, useRef } from 'react';
import { readMotion, type FlowVariant, type PulseDetail } from './flow';

/*
 * Site-wide background flow, hand-written WebGL1 (no three.js). One full-screen triangle, one fragment shader.
 * - carrier: stacked signal lines bent by slow noise; a few lines carry short bright "packets" travelling across.
 * - contour: drifting topographic lines of a warped noise field.
 * - mist:    soft signal-blue fog with film grain.
 * Reacts to user actions only: pointer bends the lines nearby, `pulse()` sends a ripple. Pauses in hidden tabs,
 * holds a still frame for reduced motion or when switched off, and renders nothing if WebGL is unavailable.
 */

const NOISE = `
vec3 permute(vec3 x){ return mod(((x*34.0)+1.0)*x, 289.0); }
float snoise(vec2 v){
  const vec4 C = vec4(0.211324865405187, 0.366025403784439, -0.577350269189626, 0.024390243902439);
  vec2 i = floor(v + dot(v, C.yy));
  vec2 x0 = v - i + dot(i, C.xx);
  vec2 i1 = (x0.x > x0.y) ? vec2(1.0, 0.0) : vec2(0.0, 1.0);
  vec4 x12 = x0.xyxy + C.xxzz; x12.xy -= i1;
  i = mod(i, 289.0);
  vec3 p = permute(permute(i.y + vec3(0.0, i1.y, 1.0)) + i.x + vec3(0.0, i1.x, 1.0));
  vec3 m = max(0.5 - vec3(dot(x0,x0), dot(x12.xy,x12.xy), dot(x12.zw,x12.zw)), 0.0);
  m = m*m; m = m*m;
  vec3 x = 2.0 * fract(p * C.www) - 1.0;
  vec3 h = abs(x) - 0.5;
  vec3 ox = floor(x + 0.5);
  vec3 a0 = x - ox;
  m *= 1.79284291400159 - 0.85373472095314 * (a0*a0 + h*h);
  vec3 g; g.x = a0.x * x0.x + h.x * x0.y; g.yz = a0.yz * x12.xz + h.yz * x12.yw;
  return 130.0 * dot(m, g);
}
float fbm(vec2 p){ float s = 0.0; float a = 0.5; for (int i = 0; i < 3; i++) { s += a * snoise(p); p = p * 2.03 + 17.1; a *= 0.5; } return s; }
float hash(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
`;

const HEAD = `
precision highp float;
uniform vec2 uRes; uniform float uTime; uniform vec3 uGround; uniform vec3 uInk; uniform vec3 uSignal;
uniform vec2 uMouse; uniform float uAmp; uniform vec4 uPulse[4];
float ripple(vec2 fc){
  float r = 0.0;
  for (int i = 0; i < 4; i++) {
    vec4 p = uPulse[i];
    if (p.w <= 0.0) continue;
    float d = distance(fc, p.xy) / uRes.y;
    float front = p.z * 0.6;
    float fade = max(0.0, 1.0 - p.z / 2.4);
    r += (exp(-pow((d - front) * 7.0, 2.0)) * 1.6 + 0.35 * exp(-d * 5.0) * max(0.0, 1.0 - p.z * 1.2)) * p.w * fade;
  }
  return r;
}
float lineMask(float k, float w){ float dd = abs(fract(k + 0.5) - 0.5); return 1.0 - smoothstep(w * 0.55, w * 1.55, dd); }
`;

const BODIES: Record<FlowVariant, string> = {
  carrier: `
void main(){
  vec2 fc = gl_FragCoord.xy; vec2 uv = fc / uRes.y;
  float warp = fbm(vec2(uv.x * 0.7 - uTime * 0.04, uv.y * 0.9 + uTime * 0.01));
  vec2 m = uMouse / uRes.y; float md = distance(uv, m);
  float bulge = 0.035 * exp(-md * md * 22.0);
  float r = ripple(fc);
  const float LINES = 30.0;
  float k = (uv.y + 0.045 * warp + 0.012 * sin(uv.x * 3.0 + uTime * 0.25 + uv.y * 9.0) + bulge + 0.006 * r) * LINES;
  #ifdef HAS_DERIV
  float w = max(fwidth(k), 0.0001);
  #else
  float w = LINES / uRes.y * 1.4;
  #endif
  float line = lineMask(k, w);
  float idx = floor(k + 0.5);
  float major = 1.0 - step(0.5, abs(mod(idx, 4.0)));
  float h = hash(vec2(idx, 3.7));
  float pos = fract(uv.x * 0.16 - uTime * (0.02 + 0.035 * h) + h * 7.0);
  float packet = smoothstep(0.0, 0.012, pos) * (1.0 - smoothstep(0.012, 0.07, pos)) * step(0.62, h);
  float inkA = line * (0.085 + 0.1 * r + 0.06 * exp(-md * md * 22.0));
  float sigA = line * (major * 0.16 + packet * 0.9 + r * 0.8);
  vec3 col = mix(uGround, uInk, clamp(inkA * uAmp, 0.0, 1.0));
  col = mix(col, uSignal, clamp(sigA * uAmp, 0.0, 1.0));
  gl_FragColor = vec4(col, 1.0);
}`,
  contour: `
void main(){
  vec2 fc = gl_FragCoord.xy; vec2 uv = fc / uRes.y;
  vec2 p = uv * 0.9;
  vec2 m = uMouse / uRes.y; float md = distance(uv, m);
  vec2 q = vec2(fbm(p + uTime * 0.018), fbm(p + vec2(5.2, 1.3) - uTime * 0.016));
  float r = ripple(fc);
  float n = fbm(p + 0.8 * q) + 0.1 * exp(-md * md * 18.0) + 0.03 * r;
  const float LINES = 9.0;
  float k = n * LINES;
  #ifdef HAS_DERIV
  float w = max(fwidth(k), 0.0001);
  #else
  float w = 0.06;
  #endif
  float line = lineMask(k, w);
  float idx = floor(k + 0.5);
  float major = 1.0 - step(0.5, abs(mod(idx, 5.0)));
  float inkA = line * (0.075 + 0.12 * r);
  float sigA = line * (major * 0.3 + r * 0.8);
  vec3 col = mix(uGround, uInk, clamp(inkA * uAmp, 0.0, 1.0));
  col = mix(col, uSignal, clamp(sigA * uAmp, 0.0, 1.0));
  gl_FragColor = vec4(col, 1.0);
}`,
  mist: `
void main(){
  vec2 fc = gl_FragCoord.xy; vec2 uv = fc / uRes.y;
  vec2 m = uMouse / uRes.y; float md = distance(uv, m);
  float a = fbm(uv * 1.1 + vec2(uTime * 0.025, -uTime * 0.01));
  float b = fbm(uv * 0.7 - vec2(0.0, uTime * 0.018) + 3.0 + 0.6 * a);
  float r = ripple(fc);
  float fog = smoothstep(-0.15, 0.75, b) * 0.2 + 0.06 * exp(-md * md * 10.0) + r * 0.22;
  float shade = smoothstep(0.1, 0.8, a) * 0.05;
  vec3 col = mix(uGround, uSignal, clamp(fog * uAmp, 0.0, 1.0));
  col = mix(col, uInk, shade * uAmp);
  col += (hash(fc + fract(uTime) * 91.0) - 0.5) * 0.03 * uAmp;
  gl_FragColor = vec4(col, 1.0);
}`,
};

function cssColor(name: string): [number, number, number] {
  const probe = document.createElement('span');
  probe.style.color = `var(${name})`;
  probe.style.display = 'none';
  document.body.append(probe);
  const value = getComputedStyle(probe).color;
  probe.remove();
  const parts = value.match(/[\d.]+/g)?.map(Number) ?? [0, 0, 0];
  return [parts[0]! / 255, parts[1]! / 255, parts[2]! / 255];
}

type Pulse = { x: number; y: number; born: number; strength: number };

export function FlowField({ variant, intensity = 1 }: { variant: FlowVariant; intensity?: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const amp = useRef(intensity);
  amp.current = intensity;

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const gl = canvas.getContext('webgl', { antialias: false, alpha: false, preserveDrawingBuffer: true, powerPreference: 'low-power' });
    if (!gl) { canvas.style.display = 'none'; return; }
    const deriv = variant !== 'mist' && gl.getExtension('OES_standard_derivatives');
    const fragment = `${deriv ? '#extension GL_OES_standard_derivatives : enable\n#define HAS_DERIV\n' : ''}${HEAD}${NOISE}${BODIES[variant]}`;
    const compile = (type: number, source: string) => {
      const shader = gl.createShader(type)!;
      gl.shaderSource(shader, source); gl.compileShader(shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader) ?? 'shader');
      return shader;
    };
    let program: WebGLProgram;
    try {
      program = gl.createProgram()!;
      gl.attachShader(program, compile(gl.VERTEX_SHADER, 'attribute vec2 a; void main(){ gl_Position = vec4(a, 0.0, 1.0); }'));
      gl.attachShader(program, compile(gl.FRAGMENT_SHADER, fragment));
      gl.linkProgram(program);
      if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error('link');
    } catch {
      canvas.style.display = 'none';
      return;
    }
    gl.useProgram(program);
    const buffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    const attribute = gl.getAttribLocation(program, 'a');
    gl.enableVertexAttribArray(attribute);
    gl.vertexAttribPointer(attribute, 2, gl.FLOAT, false, 0, 0);
    const u = (name: string) => gl.getUniformLocation(program, name);
    const uRes = u('uRes'), uTime = u('uTime'), uGround = u('uGround'), uInk = u('uInk'), uSignal = u('uSignal');
    const uMouse = u('uMouse'), uAmp = u('uAmp'), uPulse = u('uPulse');

    const scale = variant === 'mist' ? 0.5 : Math.min(window.devicePixelRatio || 1, 1.5);
    let width = 0, height = 0;
    const resize = () => {
      width = Math.max(1, Math.round(window.innerWidth * scale));
      height = Math.max(1, Math.round(window.innerHeight * scale));
      canvas.width = width; canvas.height = height;
      gl.viewport(0, 0, width, height);
    };
    const colors = () => {
      gl.uniform3fv(uGround, cssColor('--dx-ground'));
      gl.uniform3fv(uInk, cssColor('--dx-ink'));
      gl.uniform3fv(uSignal, cssColor('--dx-signal'));
    };
    resize(); colors();

    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
    let motion = readMotion() && !reduced.matches;
    const start = performance.now();
    let clock = 40; // seconds into the field, so the first frame is already developed
    let last = start;
    const pulses: Pulse[] = [];
    const mouse = { x: width * 0.7, y: height * 0.4, tx: width * 0.7, ty: height * 0.4 };

    const draw = (now: number) => {
      const dt = Math.min(0.1, (now - last) / 1000);
      last = now;
      if (motion) clock += dt;
      mouse.x += (mouse.tx - mouse.x) * Math.min(1, dt * 4);
      mouse.y += (mouse.ty - mouse.y) * Math.min(1, dt * 4);
      const data = new Float32Array(16);
      const seconds = now / 1000;
      for (let index = pulses.length - 1; index >= 0; index -= 1) if (seconds - pulses[index]!.born > 2.4) pulses.splice(index, 1);
      pulses.slice(-4).forEach((item, index) => {
        data.set([item.x, item.y, seconds - item.born, item.strength], index * 4);
      });
      gl.uniform2f(uRes, width, height);
      gl.uniform1f(uTime, clock);
      gl.uniform2f(uMouse, mouse.x, mouse.y);
      gl.uniform1f(uAmp, amp.current);
      gl.uniform4fv(uPulse, data);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    };

    let frame = 0;
    let previous = 0;
    const loop = (now: number) => {
      frame = requestAnimationFrame(loop);
      if (now - previous < 32) return; // ~30 fps is plenty for slow drift and saves battery
      previous = now;
      draw(now);
    };
    const busy = () => motion || pulses.length > 0;
    const run = () => {
      cancelAnimationFrame(frame);
      if (document.hidden) return;
      if (busy()) { last = performance.now(); frame = requestAnimationFrame(loop); } else draw(performance.now());
    };
    // When idle (motion off), keep rendering only while ripples are alive, then stop on a still frame.
    const settle = () => { if (!motion && !pulses.length) { cancelAnimationFrame(frame); draw(performance.now()); } };
    const settleTimer = window.setInterval(settle, 500);

    const onPulse = (event: Event) => {
      if (!motion) return;
      const detail = (event as CustomEvent<PulseDetail>).detail;
      pulses.push({ x: detail.x * scale, y: (window.innerHeight - detail.y) * scale, born: performance.now() / 1000, strength: detail.strength ?? 1 });
    };
    const onPointer = (event: PointerEvent) => {
      if (event.pointerType !== 'mouse') return;
      mouse.tx = event.clientX * scale; mouse.ty = (window.innerHeight - event.clientY) * scale;
    };
    const onResize = () => { resize(); run(); };
    const onTheme = () => { colors(); run(); };
    const onMotion = () => { motion = readMotion() && !reduced.matches; run(); };
    const themeQuery = window.matchMedia('(prefers-color-scheme: dark)');
    const observer = new MutationObserver(onTheme);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'style', 'class'] });

    window.addEventListener('dx:pulse', onPulse);
    window.addEventListener('pointermove', onPointer, { passive: true });
    window.addEventListener('resize', onResize);
    window.addEventListener('dx:flow-motion', onMotion);
    document.addEventListener('visibilitychange', run);
    themeQuery.addEventListener('change', onTheme);
    reduced.addEventListener('change', onMotion);
    run();

    return () => {
      cancelAnimationFrame(frame);
      window.clearInterval(settleTimer);
      observer.disconnect();
      window.removeEventListener('dx:pulse', onPulse);
      window.removeEventListener('pointermove', onPointer);
      window.removeEventListener('resize', onResize);
      window.removeEventListener('dx:flow-motion', onMotion);
      document.removeEventListener('visibilitychange', run);
      themeQuery.removeEventListener('change', onTheme);
      reduced.removeEventListener('change', onMotion);
      gl.getExtension('WEBGL_lose_context')?.loseContext();
    };
  }, [variant]);

  return <canvas ref={ref} className="dx-flow" aria-hidden="true" />;
}
