// The listening globe, drawn like a little dot-matrix screen: a glowing
// sphere in Maven's colours, seen through a fine grid of tiny square lights,
// with soft dark clouds drifting across it and a shiny highlight. It builds
// itself dot by dot from the top when it appears, and swells, brightens and
// ripples at the edge while you speak.
//
// Once you stop talking it doesn't leave: it turns into Maven at work. The
// ball draws in a little and its colours swirl faster, two comets of light
// race round it on tilted orbits, a bright band scans down its face and
// single dots twinkle on and off, until the first words of the answer, when
// it sinks back into the notch.
import { useEffect, useRef } from "react";
import * as THREE from "three";

// Ashima / Stefan Gustavson 3D simplex noise (MIT).
const NOISE = /* glsl */ `
vec3 mod289(vec3 x){return x-floor(x*(1.0/289.0))*289.0;}
vec4 mod289(vec4 x){return x-floor(x*(1.0/289.0))*289.0;}
vec4 permute(vec4 x){return mod289(((x*34.0)+1.0)*x);}
vec4 taylorInvSqrt(vec4 r){return 1.79284291400159-0.85373472095314*r;}
float snoise(vec3 v){
  const vec2 C=vec2(1.0/6.0,1.0/3.0);const vec4 D=vec4(0.0,0.5,1.0,2.0);
  vec3 i=floor(v+dot(v,C.yyy));vec3 x0=v-i+dot(i,C.xxx);
  vec3 g=step(x0.yzx,x0.xyz);vec3 l=1.0-g;vec3 i1=min(g.xyz,l.zxy);vec3 i2=max(g.xyz,l.zxy);
  vec3 x1=x0-i1+C.xxx;vec3 x2=x0-i2+C.yyy;vec3 x3=x0-D.yyy;
  i=mod289(i);
  vec4 p=permute(permute(permute(i.z+vec4(0.0,i1.z,i2.z,1.0))+i.y+vec4(0.0,i1.y,i2.y,1.0))+i.x+vec4(0.0,i1.x,i2.x,1.0));
  float n_=0.142857142857;vec3 ns=n_*D.wyz-D.xzx;
  vec4 j=p-49.0*floor(p*ns.z*ns.z);vec4 x_=floor(j*ns.z);vec4 y_=floor(j-7.0*x_);
  vec4 x=x_*ns.x+ns.yyyy;vec4 y=y_*ns.x+ns.yyyy;vec4 h=1.0-abs(x)-abs(y);
  vec4 b0=vec4(x.xy,y.xy);vec4 b1=vec4(x.zw,y.zw);
  vec4 s0=floor(b0)*2.0+1.0;vec4 s1=floor(b1)*2.0+1.0;vec4 sh=-step(h,vec4(0.0));
  vec4 a0=b0.xzyw+s0.xzyw*sh.xxyy;vec4 a1=b1.xzyw+s1.xzyw*sh.zzww;
  vec3 p0=vec3(a0.xy,h.x);vec3 p1=vec3(a0.zw,h.y);vec3 p2=vec3(a1.xy,h.z);vec3 p3=vec3(a1.zw,h.w);
  vec4 norm=taylorInvSqrt(vec4(dot(p0,p0),dot(p1,p1),dot(p2,p2),dot(p3,p3)));
  p0*=norm.x;p1*=norm.y;p2*=norm.z;p3*=norm.w;
  vec4 m=max(0.6-vec4(dot(x0,x0),dot(x1,x1),dot(x2,x2),dot(x3,x3)),0.0);m=m*m;
  return 42.0*dot(m*m,vec4(dot(p0,x0),dot(p1,x1),dot(p2,x2),dot(p3,x3)));
}`;

const VERT = /* glsl */ `
void main(){ gl_Position=vec4(position.xy,0.0,1.0); }`;

const FRAG = /* glsl */ `
uniform vec2 uRes;      // canvas size, device pixels
uniform float uCell;    // dot pitch, device pixels
uniform float uTime;
uniform float uLevel;   // voice, 0..1, already boosted
uniform float uKick;    // a soft swell on each new syllable, 0..1
uniform float uBall;    // the ball's radius as a share of the canvas half-width
uniform float uAppear;
uniform float uSize;    // 0..1 growth while appearing
uniform float uWork;    // 0..1: Maven is working out the answer
uniform float uWorkT;   // a clock that only runs while working
uniform vec3 cCream;uniform vec3 cAmber;uniform vec3 cClay;uniform vec3 cRose;uniform vec3 cDeep;
${NOISE}
float hash(vec2 p){ return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5453); }
mat3 rotY(float a){ float c=cos(a),s=sin(a); return mat3(c,0.0,-s, 0.0,1.0,0.0, s,0.0,c); }
mat3 rotX(float a){ float c=cos(a),s=sin(a); return mat3(1.0,0.0,0.0, 0.0,c,s, 0.0,-s,c); }

float radius(vec2 q){
  float ang=atan(q.y,q.x);
  vec2 d=vec2(cos(ang),sin(ang));
  float wob=snoise(vec3(d*1.2,uTime*0.9))*(0.01+uLevel*0.07)+snoise(vec3(d*2.2,uTime*1.3))*uKick*0.04;
  // working: drawn in a little, breathing slowly
  float work=1.0-uWork*(0.16-0.03*sin(uWorkT*2.4));
  return uBall*(1.0+uLevel*0.12+uKick*0.06+wob)*uSize*work;
}

// One orbit: a tilted ring round the ball with a comet of light running
// along it, its tail fading behind. Returns the light at q; the far half
// of the ring hides behind the ball.
float orbit(vec2 q, float R, float tilt, float roll, float speed, float phase){
  float c=cos(roll),s=sin(roll);
  vec2 p=vec2(c*q.x+s*q.y,-s*q.x+c*q.y);
  vec2 ab=vec2(R*1.42,R*1.42*sin(tilt));
  vec2 e=p/ab;
  float f=length(e)-1.0;
  vec2 g=e/ab/max(length(e),0.0001);
  float d=abs(f)/max(length(g),0.0001);
  float line=1.0-smoothstep(0.018,0.042,d);
  float th=atan(-e.y,e.x);
  float z=sin(th);               // >0: in front of the ball
  float behind=step(z,0.0)*step(length(q),R*1.02);
  float head=mod(uWorkT*speed+phase,6.2831853);
  float lag=mod(head-th,6.2831853);
  float tail=exp(-lag*0.9);
  return line*(0.16+tail*1.4)*(1.0-behind);
}

// The sphere's colour at a point of the canvas (-1..1): a liquid, marbled
// inside under a glossy shell.
vec3 sphere(vec2 q, out float inside){
  float R=radius(q);
  float r=length(q)/R;
  inside=1.0-smoothstep(0.97,1.0,r);
  if(r>=1.0) return vec3(0.0);
  vec3 n=vec3(q/R,sqrt(1.0-r*r));
  vec3 o=rotX(0.35)*rotY(uTime*0.4)*n;
  float t=uTime;
  // Domain-warped flow: the colours fold and swirl like liquid, harder when you speak.
  float w=0.45+uLevel*0.5;
  vec3 warp=vec3(snoise(o*1.1+vec3(t*0.3,0.0,0.0)),snoise(o*1.1+vec3(5.2,t*0.27,1.3)),snoise(o*1.1+vec3(2.1,7.7,t*0.33)));
  vec3 m=o+warp*w;
  float flow=snoise(m*1.3+vec3(0.0,t*0.2,0.0))*0.5+0.5;
  float band=clamp(m.y*0.32+0.5+(flow-0.5)*0.9,0.0,1.0);
  vec3 col=mix(cDeep,cRose,smoothstep(0.0,0.25,band));
  col=mix(col,cClay,smoothstep(0.25,0.5,band));
  col=mix(col,cAmber,smoothstep(0.5,0.8,band));
  col=mix(col,cCream,smoothstep(0.86,1.0,band)*0.6);
  // thin bright veins where the flow folds
  float vein=1.0-smoothstep(0.0,0.06,abs(snoise(m*2.2-vec3(t*0.35))));
  col+=mix(cAmber,cCream,0.5)*vein*(0.25+uLevel*0.5);
  // soft dark lenses drifting through
  float cl=snoise(m*1.5+vec3(0.0,t*0.3,t*0.15));
  col*=mix(0.35,1.0,smoothstep(-0.6,-0.1,cl));
  // lighting: a glossy shell
  vec3 L=normalize(vec3(-0.45,0.6,0.65));
  float diff=max(dot(n,L),0.0);
  col*=0.55+0.7*diff;
  vec3 H=normalize(L+vec3(0.0,0.0,1.0));
  float nh=max(dot(n,H),0.0);
  col+=cCream*(pow(nh,60.0)*1.6+pow(nh,14.0)*0.45+pow(nh,4.0)*0.08);
  // a second, smaller glint low on the right, and a glassy reflection band
  vec3 L2=normalize(vec3(0.6,-0.45,0.65));
  col+=cCream*pow(max(dot(n,normalize(L2+vec3(0.0,0.0,1.0))),0.0),90.0)*0.7;
  float sweep=smoothstep(0.08,0.0,abs(n.y*0.8+n.x*0.6-0.55+sin(t*0.5)*0.05));
  col+=cCream*sweep*0.12*n.z;
  // bright rim
  col+=mix(cRose,cAmber,0.55)*pow(1.0-n.z,2.6)*(0.55+uLevel*1.0);
  // working: a bright band scans down the face, over and over
  float scan=fract(uWorkT*0.45);
  float sy=1.1-scan*2.2;
  col+=mix(cAmber,cCream,0.6)*exp(-pow((n.y-sy)*7.0,2.0))*uWork*0.55*n.z;
  col*=mix(0.6,1.0,smoothstep(1.0,0.7,r));
  return col*(1.12+uLevel*0.25+uKick*0.2);
}

void main(){
  vec2 frag=gl_FragCoord.xy;
  vec2 cell=floor(frag/uCell);
  vec2 cc=(cell+0.5)*uCell;
  vec2 q=cc/uRes*2.0-1.0;
  vec2 p=frag/uRes*2.0-1.0;
  float R=radius(q);

  // While you speak the picture flows under the dots: a smooth, slowly
  // turning displacement, a soft shimmer across neighbouring dots, and
  // gentle rings travelling out from the centre on each syllable.
  float sc=uLevel;
  vec2 flowOff=vec2(snoise(vec3(q/uBall*1.6,uTime*0.8)),snoise(vec3(q/uBall*1.6+9.0,uTime*0.8)))*sc*uBall*0.1;
  float inside;
  vec3 col=sphere(q+flowOff,inside);
  col*=1.0+snoise(vec3(q/uBall*3.0,uTime*1.6))*sc*0.22;
  float rn=length(q)/max(R,0.001);
  col*=1.0+sin(rn*11.0-uTime*5.0)*0.1*uKick*(1.0-rn);

  // Dots fill in from the top, a few at a time, as the globe appears.
  float order=(0.5-q.y/max(R,0.01)*0.5)*0.75+hash(cell)*0.25;
  float shown=smoothstep(order,order+0.06,uAppear*1.12);
  float fresh=shown*(1.0-smoothstep(0.0,0.18,uAppear*1.12-order));
  col=col*shown+mix(cAmber,cCream,0.6)*fresh*inside*0.9;

  // working: a few single dots flick on and off, like something computing
  float tick=floor(uWorkT*7.0);
  float tw=step(0.985,hash(cell+tick*1.37));
  col+=cCream*tw*inside*uWork*0.7;

  // each light is a small rounded square in its cell
  vec2 l=(frag-cc)/uCell;
  float d=length(max(abs(l)-0.2,0.0))-0.16;
  float dotMask=1.0-smoothstep(-0.06,0.06,d);
  vec3 lit=col*dotMask*inside;

  // a smooth glow behind the dots, breathing with your voice; it always
  // fades out well before the edge of the canvas
  float rr=length(p);
  float g=exp(-max(rr-R*0.7,0.0)/max(R,0.001)*(2.8-uLevel*0.6))*(0.4+uLevel*0.45+uKick*0.25+uWork*(0.12+0.1*sin(uWorkT*2.4)))*uAppear;
  g*=1.0-smoothstep(0.7,0.98,rr);
  vec3 glow=mix(cClay,cAmber,0.45)*g*0.6;

  // working: two comets of light on tilted orbits round the ball
  float ring=0.0;
  if(uWork>0.001){
    ring+=orbit(q,R,0.32,0.38,2.3,0.0);
    ring+=orbit(q,R,0.22,-0.52,-1.7,2.6)*0.8;
  }
  lit+=mix(cAmber,cCream,0.55)*ring*dotMask*uWork*uAppear;

  vec3 c=lit+glow;
  float a=clamp(max(c.r,max(c.g,c.b)),0.0,1.0);
  gl_FragColor=vec4(c/max(a,0.001),a);
}`;

// Colours go to the shader as they are written (sRGB), with no conversion.
const hex = (h: string) => {
  const n = parseInt(h.slice(1), 16);
  return new THREE.Vector3(((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255);
};

/** level: 0..1 voice loudness, updated as often as you like. */
/** size: the canvas, in CSS pixels; ball: the ball's radius as a share of half of it (room left for the glow). */
/** working: you've finished speaking and Maven is putting the answer together. */
export function Globe({ level, heard, size, ball = 0.36, working = false }: { level: number; heard: boolean; size: number; ball?: number; working?: boolean }) {
  const host = useRef<HTMLDivElement>(null);
  const target = useRef(level);
  target.current = working ? 0 : heard ? Math.max(level, 0.06) : level;
  const workRef = useRef(working);
  workRef.current = working;

  useEffect(() => {
    const el = host.current;
    if (!el) return;
    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({ antialias: false, alpha: true, premultipliedAlpha: false });
    } catch {
      return;
    }
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    renderer.setPixelRatio(dpr);
    renderer.setSize(size, size);
    renderer.setClearColor(0x000000, 0);
    el.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    const camera = new THREE.Camera();
    const uTime = { value: 0 };
    const uLevel = { value: 0 };
    const uAppear = { value: 0 };
    const uSize = { value: 0.3 };
    const uKick = { value: 0 };
    const uWork = { value: 0 };
    const uWorkT = { value: 0 };
    const quad = new THREE.Mesh(
      new THREE.PlaneGeometry(2, 2),
      new THREE.ShaderMaterial({
        vertexShader: VERT,
        fragmentShader: FRAG,
        transparent: true,
        depthTest: false,
        uniforms: {
          uRes: { value: new THREE.Vector2(size * dpr, size * dpr) },
          uCell: { value: 2 * dpr },
          uTime,
          uLevel,
          uAppear,
          uSize,
          uKick,
          uWork,
          uWorkT,
          uBall: { value: ball },
          cCream: { value: hex("#fff1d6") },
          cAmber: { value: hex("#ffb84d") },
          cClay: { value: hex("#f07a52") },
          cRose: { value: hex("#e0567f") },
          cDeep: { value: hex("#7a2f6b") },
        },
      }),
    );
    scene.add(quad);

    const born = performance.now();
    let raf = 0;
    let last = born;
    let lvl = 0;
    let prev = 0;
    let kick = 0;
    let kickTo = 0;
    const frame = (now: number) => {
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      // Speech sits around 0.2 to 0.6 here: lift it so ordinary talking moves the globe a lot.
      const raw = Math.min(1, Math.max(0, target.current));
      const want = Math.min(1, Math.pow(raw, 0.6) * 1.25);
      // quick to rise, slow to settle
      // eased both ways so nothing jumps
      const k = 1 - Math.pow(want > lvl ? 0.0005 : 0.04, dt);
      lvl += (want - lvl) * k;
      // each jump in loudness (a new syllable) starts a soft swell that eases in and out
      if (want - prev > 0.06) kickTo = Math.min(1, kickTo + (want - prev) * 1.8);
      prev = want;
      kickTo *= Math.pow(0.08, dt);
      kick += (kickTo - kick) * (1 - Math.pow(0.002, dt));
      // Ease into and out of working over about half a second.
      const w = workRef.current ? 1 : 0;
      uWork.value += (w - uWork.value) * (1 - Math.pow(0.002, dt));
      uWorkT.value += dt * uWork.value;
      uLevel.value = lvl;
      uKick.value = kick;
      uTime.value += dt * (1 + lvl * 1.8 + kick * 0.8 + uWork.value * 1.4);
      // Build up over about a second, growing a little as it fills in.
      const t = Math.min(1, (now - born) / 1000);
      const ease = 1 - Math.pow(1 - t, 3);
      uAppear.value = ease;
      uSize.value = (0.55 + 0.45 * ease) * (1 + Math.sin(now / 900) * 0.02);
      renderer.render(scene, camera);
      raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);
    return () => {
      cancelAnimationFrame(raf);
      quad.geometry.dispose();
      (quad.material as THREE.Material).dispose();
      renderer.dispose();
      renderer.forceContextLoss();
      renderer.domElement.remove();
    };
  }, [size, ball]);

  return <div ref={host} className="globe-gl" style={{ width: size, height: size }} />;
}
