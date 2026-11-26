// 斜阳 — ported from 动态卡面-第三组.html (2026-11-24): afternoon sun through window bars and blinds on warm plaster.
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

float leafOcc(vec2 p,float asp,float gust){
  vec2 q=rot(-.24+gust*.055)*(p-vec2(1.06*asp,.92));
  float br=smoothstep(.026,.006,abs(q.y+.24*q.x-.04*sin(q.x*7.)))*smoothstep(-1.05,-.08,q.x);
  vec2 lp=q+vec2(sin(q.y*5.2+t*1.1)*.032,cos(q.x*4.2+t*.85)*.024)*(1.+.4*gust);
  float c1=fbm(lp*4.2+vec2(1.8,4.3)),c2=fbm(lp*8.4-vec2(t*.06,t*.04));
  float canopy=smoothstep(.43,.66,c1*.62+c2*.48)*smoothstep(1.08,.16,length((p-vec2(.88*asp,.74))*vec2(.68,1.05)));
  return clamp(br*.65+canopy*.88,0.,1.);}
 float beamAt(vec2 uv,vec2 p,float asp,float ch,float gust,float occ){
  float persp=1.+(1.-uv.y)*.16-uv.x*.08;
  float sc=(p.x*.29+p.y*.95)*11.2/persp+ch+.12*gust*(1.-uv.y);
  float soft=mix(.22,.42,clamp(1.-uv.y*.52-uv.x*.30,0.,1.));
  float s=smoothstep(.44-soft,.44+soft,.5+.5*cos(sc*6.2832));
  float mull=1.-.78*smoothstep(.042,.012,abs(uv.x-.58+(uv.y-.5)*.18));
  float wx=smoothstep(.03,.22,uv.x)*smoothstep(1.04,.88,uv.x);
  float wy=smoothstep(.10,.30,uv.y)*smoothstep(.97,.82,uv.y);
  float calm=mix(.30,1.,clamp(smoothstep(.20,.44,uv.y)+smoothstep(.64,.88,uv.x),0.,1.));
  return s*mull*(1.-occ*.86)*wx*wy*calm;}
 vec3 shade(vec2 uv,float asp){vec2 p=uv*vec2(asp,1.);
  float gust=sin(t*.54)*.58+sin(t*1.29+1.4)*.29+sin(t*2.25)*.13;
  float occ=leafOcc(p,asp,gust);
  float gr=n(p*82.)*.52+n(p*26.)*.32+fbm(p*5.8)*.24;
  float bmp=(n(p*70.+vec2(.022,.022))-n(p*70.))*.042;
  vec3 bm=vec3(beamAt(uv,p,asp,-.028,gust,occ),beamAt(uv,p,asp,0.,gust,occ),beamAt(uv,p,asp,.028,gust,occ));
  vec3 shd=mix(vec3(.782,.740,.682),vec3(.848,.808,.750),uv.y)+(gr-.5)*.028;
  vec3 lit=vec3(1.,.952,.862)+bmp+(gr-.5)*.018;
  vec3 c=mix(shd,lit,bm*.94);
  c+=vec3(.048,.026,.004)*smoothstep(1.1,.0,length(uv-vec2(.78,.80)));
  for(int i=0;i<20;i++){float fi=float(i);
   vec2 mp=vec2(fract(h(vec2(fi,1.3))+t*(.009+.008*h(vec2(fi,2.1)))+.024*sin(t*.36+fi))*asp,
                fract(h(vec2(fi,3.7))+t*(.014+.011*h(vec2(fi,4.9)))));
   float mr=mix(.004,.015,h(vec2(fi,5.5))),md=length(p-mp);
   float mt=smoothstep(mr,mr*.14,md)*mix(.90,.30,smoothstep(.005,.015,mr));
   c+=vec3(1.,.96,.84)*mt*bm.g*.58;}
  return c;}

void main(){
 vec2 fc=FlutterFragCoord().xy;fc.y=r.y-fc.y; // WebGL origin is bottom-left
 vec2 uv=fc/r;float asp=r.x/r.y;vec3 c=shade(uv,asp);
 c+=(h(fc+fract(t)*91.)-.5)*.02;
 fragColor=vec4(c,1.);
}
