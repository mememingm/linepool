// 鎏金 — ported from 动态卡面-第二组.html (2026-11-24, "上一轮留下的 3 张").
#version 460 core
#include <flutter/runtime_effect.glsl>
precision highp float;
uniform vec2 uSize;
uniform float uTime;
out vec4 fragColor;
#define r uSize
#define t uTime

float h(vec2 p){return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5453);}
float n(vec2 p){vec2 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);return mix(mix(h(i),h(i+vec2(1,0)),f.x),mix(h(i+vec2(0,1)),h(i+vec2(1,1)),f.x),f.y);}
float fbm(vec2 p){float v=0.,a=.5;mat2 m=mat2(1.6,1.2,-1.2,1.6);for(int i=0;i<5;i++){v+=a*n(p);p=m*p;a*=.5;}return v;}

float hg(vec2 p,float T){vec2 q=vec2(fbm(p+vec2(0.,T)),fbm(p+vec2(3.1,7.7)-T));return fbm(p+1.9*q+vec2(T*.6,-T*.3));}
vec3 shade(vec2 uv,float asp){vec2 p=uv*vec2(asp,1.)*1.15;float T=t*.045;
 float e=.006,H=hg(p,T),hx=hg(p+vec2(e,0.),T),hy=hg(p+vec2(0.,e),T);
 vec3 N=normalize(vec3((H-hx)/e*.18,(H-hy)/e*.18,1.));
 float m=smoothstep(.02,.007,abs(H-.56))+.6*smoothstep(.012,.004,abs(H-.43));
 m*=mix(.16,1.,clamp(smoothstep(.42,.68,uv.y)+smoothstep(.72,.97,uv.x),0.,1.));
 vec3 Ld=normalize(vec3(-.5+.4*sin(t*.12),.55,.7));
 float d=max(dot(N,Ld),0.),s=pow(max(dot(reflect(-Ld,N),vec3(0.,0.,1.)),0.),28.);
 vec3 g=mix(vec3(.32,.2,.05),vec3(1.,.8,.42),d)+s*vec3(1.,.95,.82);
 vec3 base=vec3(.03,.027,.024)+vec3(.05,.04,.025)*smoothstep(.3,.7,H);
 vec3 c=mix(base,g,clamp(m,0.,1.));
 c*=mix(.75,1.,smoothstep(1.05,.35,length((uv-.5)*vec2(1.,1.25))));return c;}

void main(){
 vec2 fc=FlutterFragCoord().xy;fc.y=r.y-fc.y;
 vec2 uv=fc/r;float asp=r.x/r.y;vec3 c=shade(uv,asp);
 c+=(h(fc+fract(t)*91.)-.5)*.022;fragColor=vec4(c,1.);
}
