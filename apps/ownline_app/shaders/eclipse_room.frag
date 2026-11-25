// 日蚀's light in the room behind a revealed 日蚀 card (2026-11-25). The same eclipse as eclipse.frag, but its sun sits
// exactly behind the card's moon (uCenter, uRadius in pixels), so the card hides the disc and only the corona and the
// diamond ring spill past its edges. uSpread scales the corona's falloff (1 = the card's own, in card heights).
#version 460 core
#include <flutter/runtime_effect.glsl>
precision highp float;
uniform vec2 uSize;
uniform float uTime;
uniform vec2 uCenter;
uniform float uRadius;
uniform float uSpread;
out vec4 fragColor;
#define r uSize
#define t uTime

float h(vec2 p){return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5453);}
float n(vec2 p){vec2 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);return mix(mix(h(i),h(i+vec2(1,0)),f.x),mix(h(i+vec2(0,1)),h(i+vec2(1,1)),f.x),f.y);}
float fbm(vec2 p){float v=0.,a=.5;mat2 m=mat2(1.6,1.2,-1.2,1.6);for(int i=0;i<5;i++){v+=a*n(p);p=m*p;a*=.5;}return v;}
mat2 rot(float a){float c=cos(a),s=sin(a);return mat2(c,-s,s,c);}

void main(){
 vec2 fc=FlutterFragCoord().xy;fc.y=r.y-fc.y;
 vec2 uv=fc/r;float asp=r.x/r.y;vec2 p=uv*vec2(asp,1.);
 float k=mod(t,10.0);
 float beads=smoothstep(5.6,6.2,k)*smoothstep(7.3,6.8,k);
 float ring=smoothstep(6.7,7.3,k)*smoothstep(9.7,8.2,k);
 float A=2.45;
 vec2 C=vec2(uCenter.x,r.y-uCenter.y)/r.y;float R0=uRadius/r.y;float CS=uSpread;
 vec2 limbDir=vec2(cos(A),sin(A));
 float drift=.0105*smoothstep(5.7,7.2,k)*smoothstep(9.9,8.4,k);
 vec2 M=C-limbDir*drift;float RM=R0*1.012;

 vec2 v=p-C;float R=length(v);vec2 dir=v/max(R,1e-4);float o=R-R0;
 vec2 rd=rot(t*.03)*dir;

 vec3 c=vec3(.006,.007,.012)+vec3(.02,.015,.03)*smoothstep(.0,.8,1.-uv.y)*.5;
 vec2 sp=p*58.;vec2 si=floor(sp);float sh=h(si);
 c+=step(.982,sh)*smoothstep(.32,.0,length(fract(sp)-.5))*(.35+.4*sin(t*2.2+sh*70.))*(1.-ring*.9)*vec3(.85,.9,1.);

 float breath=.82+.22*sin(t*.63)+.08*sin(t*1.7);
 float ray=fbm(rd*5.5);
 float flow=fbm(rd*11.+vec2(o*3.2-t*.22,o*1.7+t*.05));
 float lng=pow(fbm(rd*3.2+7.),2.6);
 float cor=exp(-o*8.5*CS)*(.32+1.15*ray)
          +exp(-o*2.9*CS)*.55*ray*flow*1.6
          +exp(-o*1.25*CS)*lng*.75;
 cor*=breath*(1.-.45*ring)*smoothstep(-.003,.005,o);
 vec3 cc=mix(vec3(1.,.9,.72),vec3(.72,.82,1.),smoothstep(.0,.42,o));
 c+=cc*cor;
 c+=vec3(1.,.95,.86)*exp(-max(o,0.)*170.)*step(0.,o)*.9;
 float pn=fbm(rd*10.+vec2(0.,-t*.14));
 float ph=.008+.05*smoothstep(.5,.85,pn);
 c+=vec3(1.,.24,.42)*1.25*smoothstep(ph,0.,o)*smoothstep(.48,.62,pn)*step(0.,o);

 float sun=smoothstep(R0,R0-.002,R);
 vec2 vm=p-M;float Rm=length(vm);float moon=smoothstep(RM+.0015,RM-.0015,Rm);
 c+=vec3(1.,.98,.94)*3.*sun*(1.-moon);
 c=mix(c,vec3(.004,.004,.007)+.018*smoothstep(RM,0.,Rm)*vec3(.6,.7,1.),moon);

 for(int i=0;i<6;i++){float fi=float(i);float a=A+(fi-2.5)*.075;
  vec2 bp=C+R0*vec2(cos(a),sin(a));float d=length(p-bp);
  float fl=.5+.5*sin(t*23.+fi*2.7);
  c+=beads*fl*(exp(-d*240.)*3.4+exp(-d*45.)*.5)*vec3(1.,.96,.9);}

 vec2 D=C+R0*limbDir;vec2 q=p-D;float d=length(q);
 float spk=exp(-abs(q.y)*420.)*exp(-abs(q.x)*5.)+exp(-abs(q.x)*420.)*exp(-abs(q.y)*5.);
 vec2 qd=rot(.785)*q;float spk2=exp(-abs(qd.y)*600.)*exp(-abs(qd.x)*11.)+exp(-abs(qd.x)*600.)*exp(-abs(qd.y)*11.);
 float streak=exp(-abs(q.y)*230.)*exp(-abs(q.x)*1.1);
 vec2 cc2=vec2(.5*asp,.5);
 float g1=smoothstep(.06,.0,abs(length(p-(D+(cc2-D)*1.55))-.05))*.18;
 float g2=exp(-length(p-(D+(cc2-D)*2.1))*28.)*.25;
 c+=ring*(vec3(1.,.97,.9)*(exp(-d*24.)*2.2+exp(-d*6.)*.45)
         +vec3(1.,.96,.88)*spk*1.1+vec3(1.,.9,.75)*spk2*.5
         +vec3(.6,.78,1.)*streak*.9
         +vec3(.55,.8,1.)*g1+vec3(1.,.7,.4)*g2
         +vec3(1.,.9,.78)*exp(-d*2.6)*.16*(1.-moon*.85));
 c*=mix(.78,1.,smoothstep(1.1,.35,length((uv-.5)*vec2(1.,1.25))));
 c+=(h(fc+fract(t)*91.)-.5)*.02;
 c=1.-exp(-c*1.35);
 fragColor=vec4(c,1.);
}
