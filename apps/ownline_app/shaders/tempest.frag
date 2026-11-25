// 云雷 — ported from 动态卡面-第三组.html (2026-11-24): dusk cumulonimbus, a forked bolt every 8 s.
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
mat2 rot(float a){float c=cos(a),s=sin(a);return mat2(c,-s,s,c);}

float seg(vec2 p,vec2 a,vec2 b){vec2 pa=p-a,ba=b-a;return length(pa-ba*clamp(dot(pa,ba)/dot(ba,ba),0.,1.));}
 float cld(vec2 p,float T){
  vec2 q=p+vec2(T*.38,-T*.18);
  q+=.28*vec2(n(q*1.25)-.5,n(q*1.25+vec2(5.2,1.7))-.5);
  float v=0.,a=.54;mat2 m=mat2(1.62,1.18,-1.18,1.62);
  for(int i=0;i<5;i++){
   float s=n(q),bl=1.-abs(s*2.-1.);bl=bl*bl*(3.-2.*bl);
   v+=a*mix(s,bl,.74);q=m*q+vec2(T*.16,-T*.10);a*=.5;}
  return v;}
 vec3 shade(vec2 uv,float asp){vec2 q=uv*vec2(asp,1.);
  float persp=mix(1.30,.76,uv.y);
  vec2 p=(q-vec2(.5*asp,0.))*persp*1.48+vec2(.5*asp,0.);
  float T=t*.030,e=.009;
  float H=cld(p,T),Hx=cld(p+vec2(e,0.),T),Hy=cld(p+vec2(0.,e),T);
  vec3 N=normalize(vec3((H-Hx)/e*.26,(H-Hy)/e*.26,1.));
  vec3 c=mix(vec3(.028,.038,.072),vec3(.115,.142,.232),smoothstep(.22,.84,H));
  vec3 Ld=normalize(vec3(-.72,.48,.50));
  float sun=max(dot(N,Ld),0.)*smoothstep(.42,.84,H)*smoothstep(.18,.94,uv.y);
  c+=vec3(1.,.58,.42)*pow(sun,1.3)*(.58*smoothstep(.2,1.,uv.y))+vec3(.22,.16,.34)*smoothstep(.38,.80,H)*.16;
  vec3 sky=mix(vec3(.24,.13,.16),vec3(.048,.062,.125),smoothstep(.74,.98,uv.y));
  c=mix(c,sky,smoothstep(.76,.96,uv.y)*.72);
  float cyc=mod(t,8.),cid=floor(t/8.);
  vec2 E1=vec2((.64+.12*sin(cid*2.3))*asp,.57+.07*cos(cid*1.7));
  vec2 E2=vec2((.34-.08*cos(cid*1.9))*asp,.63);
  float f1=exp(-pow((cyc-4.82)*15.,2.))*.48;
  float dt=cyc-5.08;
  float f2=step(0.,dt)*smoothstep(0.,.03,dt)*(exp(-dt*4.0)*.92+exp(-dt*1.5)*.32)*(.80+.20*sin(cyc*62.));
  float dt3=cyc-5.46;
  float f3=step(0.,dt3)*smoothstep(0.,.03,dt3)*exp(-dt3*6.5)*.46;
  float d1=length(q-E1),d2=length(q-E2);
  float crev=exp(-max(H-.30,0.)*4.6);
  float cell1=exp(-d1*d1*5.8);
  float rim1=max(dot(N.xy,normalize(q-E1+1e-4)),0.)*exp(-d1*2.9)*.58;
  vec2 jg=vec2(fbm(q*11.+cid*3.7)-.5,fbm(q*11.+vec2(4.1,8.3)+cid*5.1)-.5)*.10+(n(q*34.+cid*9.)-.5)*.024;
  float dB=seg(q+jg,E1+vec2(-.11,.10),E1+vec2(.12,-.09));
  float dF=seg(q+jg*1.25,E1+vec2(.01,.02),E1+vec2(.15,.07));
  float bolt=(exp(-dB*175.)+exp(-dB*36.)*.42+.72*exp(-dF*195.))*smoothstep(.86,.30,H);
  c+=(f1*.65+f2)*(vec3(.44,.74,1.)*cell1*crev*2.5+vec3(.92,.97,1.)*bolt*1.95+vec3(.58,.80,1.)*rim1);
  c+=f3*vec3(.46,.70,1.)*exp(-d2*d2*8.2)*crev*1.75;
  c*=mix(.58,1.,smoothstep(.06,.42,uv.y));
  c*=mix(.78,1.,smoothstep(1.1,.35,length((uv-.5)*vec2(1.,1.25))));
  return 1.-exp(-c*1.22);}

void main(){
 vec2 fc=FlutterFragCoord().xy;fc.y=r.y-fc.y; // WebGL origin is bottom-left
 vec2 uv=fc/r;float asp=r.x/r.y;vec3 c=shade(uv,asp);
 c+=(h(fc+fract(t)*91.)-.5)*.02;
 fragColor=vec4(c,1.);
}
