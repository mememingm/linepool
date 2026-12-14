// Duplex Volumetric Atmospheric Sky Shader (v20 — 513x513 Seamless Perlin FBM, Locked 120Hz)
#version 460 core
#include <flutter/runtime_effect.glsl>
precision highp float;

// 54 floats (indices 0..53) + sampler2D (index 0)
uniform vec4 uView;      // 0..3   hostW, hostH, driftT, dpr
uniform vec4 uSun;       // 4..7   sunDir.xyz, sunVis
uniform vec4 uMoon;      // 8..11  moonDir.xyz, moonVis
uniform vec4 uZenith;    // 12..15 zenithLin.rgb, starVis
uniform vec4 uHorizon;   // 16..19 horizonLin.rgb, style
uniform vec4 uSunCol;    // 20..23 sunLin.rgb, breathExp
uniform vec4 uCloudCol;  // 24..27 cloudLin.rgb, revealAlpha
uniform vec4 uDirect;    // 28..31 directLight.rgb, dayF
uniform vec4 uMidSky;    // 32..35 midSkyLin.rgb, twilight
uniform vec4 uLayers;    // 36..39 lowCov, midCov, highCov, nightM
uniform vec4 uWindVec;   // 40..43 wind.xy, windDir.xy
uniform vec4 uAtmo;      // 44..47 aerosol, humidity, rain, skyglow
uniform vec4 uCam;       // 48..51 cosP, sinP, sunHor.xz
uniform vec2 uExtra;     // 52..53 breath, parallaxY
uniform sampler2D uCloudTex; // 513x513 seamless C2 Perlin FBM (R:cumulus G:mid B:cirrus A:warp)
out vec4 fragColor;

const float PI = 3.14159265359;
const mat2 DIAG_TILT = mat2(0.94, -0.34, 0.34, 0.94);

// Period=8 mapped across texel centers 0.5..512.5 (row/col 512==0 -> 0 seams under CLAMP_TO_EDGE)
vec4 sampleCloud(vec2 p) { return texture(uCloudTex, (fract(p * 0.125) * 512.0 + 0.5) * (1.0 / 513.0)); }
float safePow(float x, float y) { return pow(max(x, 1e-6), y); }
float ignNoise(vec2 p) { return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715)))); }
vec3 filmicTone(vec3 x) {
  x = max(x, vec3(0.0));
  return mix((x / (x + vec3(0.62))) * 1.42, clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0), 0.42);
}
float hgPhase(float mu, float g) {
  float g2 = g * g, d = max(1.0 + g2 - 2.0 * g * mu, 0.055);
  return (1.0 - g2) / (4.0 * PI * d * sqrt(d));
}
float intersectShell(vec3 rd, float h) {
  float b = 64.0 * max(rd.y, 0.02), c = 128.0 * h + h * h;
  return c / (sqrt(b * b + c) + b);
}
vec2 softDomeCoord(vec3 rd, float tS, float sc) {
  float p = safePow(max(tS, 0.05), 0.56);
  return DIAG_TILT * vec2(rd.x * p * 1.35, (rd.z * 0.62 - 0.35) * p) * sc;
}
// Overflow-proof highp 3D hash for pinpoint stars (0.7.11 zero-NaN guarantee)
float hash31Safe(vec3 p) {
  p = fract(p * vec3(0.1031, 0.1030, 0.0973));
  p += dot(p, p.yxz + 19.19);
  return fract((p.x + p.y) * p.z);
}
vec3 evalStars(vec3 rd, float vis, float t) {
  float att = smoothstep(0.14, 0.44, rd.y);
  if (vis < 0.02 || att < 0.005) return vec3(0.0);
  vec3 acc = vec3(0.0), g1 = rd * 135.0, c1 = floor(g1);
  float r1 = hash31Safe(c1);
  if (r1 > 0.968) {
    vec3 j = vec3(hash31Safe(c1 + vec3(7.1, 1.3, 2.7)), hash31Safe(c1 + vec3(13.7, 5.9, 1.1)), hash31Safe(c1 + vec3(29.3, 3.7, 8.3))) - 0.5;
    float d = length(fract(g1) - 0.5 - j * 0.48), tw = 0.76 + 0.24 * sin(t * (1.2 + r1 * 2.2) + r1 * 62.83);
    vec3 tint = mix(vec3(0.74, 0.86, 1.0), vec3(1.0, 0.91, 0.80), hash31Safe(c1 + 41.0));
    acc += tint * (smoothstep(0.11, 0.012, d) + smoothstep(0.26, 0.02, d) * 0.28) * smoothstep(0.968, 0.999, r1) * tw * 0.78;
  }
  if (vis > 0.25) {
    vec3 g2 = rd * 240.0 + vec3(17.3, 9.1, 4.7), c2 = floor(g2);
    float r2 = hash31Safe(c2);
    if (r2 > 0.978) acc += vec3(0.82, 0.88, 1.0) * smoothstep(0.14, 0.015, length(fract(g2) - 0.5)) * smoothstep(0.978, 0.999, r2) * (0.80 + 0.20 * sin(t * 1.6 + r2 * 91.0)) * 0.32;
  }
  return acc * vis * att;
}

void main() {
  vec2 fc = FlutterFragCoord().xy, host = max(uView.xy, vec2(1.0)), uv = fc / host;
  float asp = host.x / host.y, t = uView.z;
  float aerosol = uAtmo.x, humidity = uAtmo.y, rain = uAtmo.z, skyglow = uAtmo.w;
  float dayF = uDirect.w, twilight = uMidSky.w, nightM = uLayers.w, breath = uExtra.x;
  vec2 par = vec2(0.0, uExtra.y), ndc = vec2((uv.x - 0.5) * asp, 0.5 - uv.y);
  vec3 rd = normalize(vec3(ndc.x, ndc.y * uCam.x + 1.45 * uCam.y, 1.45 * uCam.x - ndc.y * uCam.y));

  // Rayleigh + Mie sky dome + urban night skyglow
  float elev = max(rd.y, 0.03), midG = exp(-elev * mix(2.3, 2.8, dayF));
  float horB = exp(-elev * mix(5.0, 3.8, clamp(aerosol * 0.65 + humidity * 0.35, 0.0, 1.0)));
  float az = clamp(dot(normalize(vec2(rd.x, max(rd.z, 0.05))), uCam.zw) * 0.5 + 0.5, 0.0, 1.0);
  vec3 skyCol = mix(uZenith.rgb, uMidSky.rgb, clamp(midG * 0.88, 0.0, 1.0));
  vec3 warmHor = mix(uHorizon.rgb, uHorizon.rgb * mix(vec3(0.95, 0.97, 1.03), vec3(1.12, 1.03, 0.88), az), (0.32 + 0.36 * twilight) * dayF);
  skyCol = mix(skyCol, warmHor, clamp(horB * mix(0.66 + 0.34 * skyglow, 0.78 + 0.22 * aerosol + 0.14 * humidity, dayF), 0.0, 1.0));

  // Sun Mie aureole, breathing halo, twilight glow, moonlight & stars
  float muSun = dot(rd, uSun.xyz);
  if (uSun.w > 0.004) skyCol += uSunCol.rgb * (hgPhase(muSun, 0.44) * (0.30 + 0.44 * aerosol) + hgPhase(muSun, 0.78) * 0.078) * uSun.w * mix(0.65, 1.25, twilight) * mix(0.84, 1.30, breath);
  vec2 dB = (uv - vec2(0.5 + uSun.x * 0.22, mix(0.72, 0.64, dayF))) * vec2(asp * 0.80, 1.0);
  vec3 bCol = mix(mix(warmHor * 1.22, vec3(0.32, 0.42, 0.76), 0.44), mix(warmHor * 1.08, uSunCol.rgb * 1.18, 0.48), dayF);
  skyCol += bCol * exp(-dot(dB, dB) / (0.34 * mix(0.86, 1.48, breath))) * breath * mix(0.15, 0.18, dayF) * (1.0 - rain * 0.45);
  if (twilight > 0.005) skyCol += uSunCol.rgb * safePow(horB, 1.3) * safePow(az, 1.6) * twilight * (1.0 - rain * 0.75) * 0.40;
  if (nightM > 0.01) {
    if (uMoon.w > 0.004) {
      float muM = dot(rd, uMoon.xyz);
      skyCol += vec3(0.38, 0.48, 0.74) * (hgPhase(muM, 0.72) * 0.14 + hgPhase(muM, 0.34) * 0.10) * uMoon.w * nightM * 0.62;
    }
    skyCol += evalStars(rd, uZenith.w, t);
  }

  vec3 lightDir = dayF > 0.12 ? uSun.xyz : uMoon.xyz;
  float muL = dot(rd, lightDir), silver = clamp(mix(hgPhase(muL, 0.66), hgPhase(muL, -0.18), 0.35) * 3.4, 0.32, 2.25) * mix(0.78, 1.34, breath);
  vec2 wind = uWindVec.xy, wDir = uWindVec.zw, wPerp = vec2(-wDir.y, wDir.x);

  // High cirrus (Fetch #1: B) + Mid velvety cloud veil (Fetch #2: G + A warp)
  float hiCov = max(uLayers.z, 0.16), tHi = intersectShell(rd, 0.96), cTh = mix(0.68, 0.36, hiCov);
  vec2 pHi = softDomeCoord(rd, tHi, 3.8) - wind * (t * 0.13) + par * 0.35;
  vec2 sHi = vec2(dot(pHi, wDir) * 0.40, dot(pHi, wPerp) * 1.24);
  sHi += vec2(sin(sHi.y * 1.35 + t * 0.06) * 0.30, cos(sHi.x * 0.95 - t * 0.04) * 0.20);
  vec3 cCol = mix(mix(uMidSky.rgb, uCloudCol.rgb, 0.65), uSunCol.rgb * 1.15, 0.24 + 0.58 * twilight);
  skyCol = mix(skyCol, cCol, clamp(smoothstep(cTh, cTh + 0.32, sampleCloud(sHi).b) * exp(-tHi * 0.12) * smoothstep(0.04, 0.20, rd.y) * (0.20 + 0.38 * hiCov), 0.0, 0.46));

  float midCov = max(uLayers.y, 0.14), tMid = intersectShell(rd, 0.52);
  vec4 midTex = sampleCloud(softDomeCoord(rd, tMid, 3.4) - wind * (t * 0.24) + par * 0.68);
  float effM = clamp(midCov * 0.78 + 0.10, 0.12, 0.84), mTh = mix(0.64, 0.34, effM), mDen = smoothstep(mTh, mTh + 0.32, midTex.g);
  if (mDen > 0.004) {
    float sl = clamp(0.38 + (midTex.g - midTex.a) * 1.2 + az * 0.28, 0.0, 1.0);
    vec3 refS = mix(uZenith.rgb * 1.10, warmHor, clamp(horB * 0.80, 0.0, 1.0));
    vec3 mShade = mix(uZenith.rgb * 0.64, refS * 0.56, 0.44) * (1.0 - rain * 0.30);
    vec3 mLit = mix(refS * 1.18, uCloudCol.rgb * 1.12, 0.58) + uDirect.rgb * 0.34 * sl * mix(0.80, 1.30, breath);
    skyCol = mix(skyCol, mix(mShade, mLit, 0.24 + 0.76 * sl), clamp(mDen * exp(-tMid * 0.14) * smoothstep(0.03, 0.15, rd.y) * (0.32 + 0.44 * effM), 0.0, 0.64));
  }

  // Primary deck: Style 0 Volumetric Cumulus (Fetches #3 & #4) | Style 1 Silk Cirrus
  if (uHorizon.w < 0.5) {
    float loCov = max(uLayers.x, 0.18), tLo = intersectShell(rd, 0.24), w = midTex.a - 0.5;
    vec2 nc = softDomeCoord(rd, tLo, 5.0) - wind * (t * 0.52) + par * 1.65;
    vec2 wp = nc + vec2(w * 0.68, sin(nc.x * 0.75 - t * 0.05) * 0.24 + w * 0.32);
    float effL = clamp(loCov * 0.84 + 0.08 + rain * 0.12, 0.08, 0.90), th = mix(0.64, 0.33, effL), sf = mix(0.22, 0.32, humidity);
    float den = smoothstep(th, th + sf, sampleCloud(wp).r);
    if (den > 0.004) {
      float occ = smoothstep(th - 0.05, th + sf, sampleCloud(wp + lightDir.xz * 0.32).r);
      float tau = occ * mix(2.20, 3.30, rain);
      float directE = max(exp(-tau * 1.85), exp(-tau * 0.46) * 0.54) * mix(1.0, 1.0 - 0.54 * exp(-den * 3.4), 0.56) * silver;
      float crest = smoothstep(0.15, 0.85, den) * (1.0 - occ * 0.52);
      vec3 amb = mix(mix(uZenith.rgb * 0.46, warmHor * 0.66, 0.45) * (1.0 - rain * 0.35), mix(uCloudCol.rgb * 0.96, uZenith.rgb * 1.24 + uSunCol.rgb * 0.36, 0.48) * (1.0 - rain * 0.28), clamp(0.28 + crest * 0.72, 0.0, 1.0));
      vec3 cRgb = amb * 0.68 + uDirect.rgb * uCloudCol.rgb * directE * 1.12;
      float haze = 1.0 - exp(-tLo * mix(0.26, 0.54, clamp(aerosol * 0.6 + humidity * 0.4, 0.0, 1.0)));
      float op = (1.0 - exp(-den * mix(1.55, 2.25, rain) * mix(0.85, 1.22, effL))) * smoothstep(0.03, 0.12, rd.y) * 0.88;
      skyCol = mix(skyCol, mix(cRgb, warmHor * 0.98, clamp(haze * 0.76, 0.0, 0.80)), clamp(op, 0.0, 0.88));
    }
  } else {
    float tS = intersectShell(rd, 0.36);
    vec2 pS = softDomeCoord(rd, tS, 3.8) - wind * (t * 0.42) + par * 1.25;
    vec2 sc = vec2(dot(pS, wDir) * 0.44, dot(pS, wPerp) * 1.32);
    float w = sampleCloud(sc * 0.82 + vec2(t * 0.08, 1.2)).a - 0.5, rib = sampleCloud(sc + vec2(w * 0.92, -w * 0.44)).r;
    float rim = smoothstep(0.40, 0.56, rib) * (1.0 - smoothstep(0.56, 0.78, rib));
    vec3 sCol = mix(mix(uZenith.rgb * 0.86, uCloudCol.rgb * 0.95, 0.48), mix(uCloudCol.rgb, uSunCol.rgb * 1.25, 0.55) * silver * 0.62, clamp(rim * 1.35, 0.0, 0.82));
    skyCol = mix(skyCol, sCol, clamp(smoothstep(0.36, 0.74, rib) * exp(-tS * 0.18) * smoothstep(0.04, 0.16, rd.y) * 0.64, 0.0, 0.68));
  }

  // Rain veil, edge cohesion, filmic sRGB + 1-physical-pixel triangular OLED dither
  if (rain > 0.08) {
    float rv = smoothstep(0.55, 0.92, sampleCloud(vec2(uv.x * 3.2 + uv.y * 0.7 - t * 0.16, uv.y * 0.55 - t * 0.95)).b);
    skyCol = mix(skyCol, warmHor * 0.82, rv * rain * 0.06 * smoothstep(0.0, 0.5, uv.y));
  }
  skyCol = mix(skyCol, warmHor * 0.96, clamp(smoothstep(0.54, 1.0, uv.y) * (0.18 + 0.16 * humidity + 0.12 * clamp(aerosol, 0.0, 1.0)), 0.0, 0.42));
  skyCol = mix(skyCol, uZenith.rgb * 0.94, smoothstep(0.28, 0.0, uv.y) * 0.26);
  vec3 srgb = pow(max(clamp(filmicTone(skyCol * uSunCol.w), 0.0, 1.0), vec3(1e-6)), vec3(1.0 / 2.2));
  vec2 pFc = fc * max(uView.w, 1.0);
  srgb = clamp(srgb + (ignNoise(pFc) + ignNoise(pFc + vec2(17.0, 31.0)) - 1.0) * (0.85 / 255.0), 0.0, 1.0);
  float alpha = clamp(uCloudCol.w, 0.0, 1.0);
  fragColor = vec4(srgb * alpha, alpha);
}
