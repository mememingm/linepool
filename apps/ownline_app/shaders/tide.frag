// 潮汐 — ported from 卡面-第三组.html (2026-11-24): underwater light only, no signal wave; flow t*.075.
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

void main(){
 vec2 fc=FlutterFragCoord().xy;fc.y=r.y-fc.y; // WebGL's origin is bottom-left
 vec2 uv=fc/r;float asp=r.x/r.y;vec2 p=uv*vec2(asp,1.)*.95;float T=t*.075;
 vec2 q=vec2(fbm(p+vec2(0.,T)),fbm(p+vec2(5.2,1.3)-T*.8));
 vec2 w=vec2(fbm(p+2.8*q+vec2(1.7,9.2)+T*1.2),fbm(p+2.8*q+vec2(8.3,2.8)-T));
 float f=fbm(p+2.2*w);
 float v1=pow(1.-abs(sin(f*7.+T*3.)),9.),v2=pow(1.-abs(sin(f*12.-T*2.)),16.);
 vec3 c=mix(vec3(.035,.075,.17),vec3(.06,.25,.36),smoothstep(.25,.85,f));
 float L=smoothstep(1.3,.0,length(uv-vec2(.25+.08*sin(T*2.),1.05)));
 c+=vec3(.18,.62,.72)*v1*(.09+.30*L)+vec3(.82,.96,1.)*v2*(.03+.12*L)+vec3(.05,.12,.16)*L;
 c*=mix(.72,1.,smoothstep(1.05,.35,length((uv-.5)*vec2(1.,1.25))));
 c+=(h(fc+fract(t)*91.)-.5)*.022;
 fragColor=vec4(c,1.);
}
