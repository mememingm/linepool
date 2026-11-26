// 星轨 — ported from 动态卡面-第二组.html (2026-11-24).
#version 460 core
#include <flutter/runtime_effect.glsl>
precision highp float;
uniform vec2 uSize;
uniform float uTime;
out vec4 fragColor;
#define r uSize
#define t uTime

float h(vec2 p){return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5453);}

vec3 shade(vec2 uv,float asp){vec2 q=uv*vec2(asp,1.);
 vec3 c=mix(vec3(.045,.04,.10),vec3(.012,.016,.045),uv.y);
 c+=vec3(.10,.05,.14)*smoothstep(.35,.0,uv.y)*.6;
 vec2 p=q-vec2(.82*asp,1.18);float R=length(p),a=atan(p.y,p.x);
 float N=64.,ri=floor(R*N),fr=fract(R*N);float hv=h(vec2(ri,3.1));
 float head=hv*43.98+t*.05;float da=mod(head-a,6.2832);
 float L=.5+h(vec2(ri,5.))*1.1;
 float line=smoothstep(.2,.0,abs(fr-.5));
 float br=.25+.75*h(vec2(ri,7.));
 vec3 tint=mix(vec3(.65,.78,1.),vec3(1.,.86,.72),h(vec2(ri,9.)));
 c+=step(.3,hv)*line*br*tint*(smoothstep(L,0.,da)*.8+smoothstep(.03,0.,da)*1.1);
 float k=mod(t,7.);
 if(k<1.){vec2 S=vec2(.12*asp,.92),D=normalize(vec2(.9,-.42));
  vec2 H=S+D*k*.85*asp;float tl=.32;vec2 v=q-H;float u=clamp(dot(v,-D),0.,tl);
  float dist=length(v+D*u);float m=smoothstep(.006,.0,dist)*(1.-u/tl)*(1.-k)*1.4;
  c+=vec3(.9,.95,1.)*m;}
 return c;}

void main(){
 vec2 fc=FlutterFragCoord().xy;fc.y=r.y-fc.y;
 vec2 uv=fc/r;float asp=r.x/r.y;vec3 c=shade(uv,asp);
 c+=(h(fc+fract(t)*91.)-.5)*.022;fragColor=vec4(c,1.);
}
