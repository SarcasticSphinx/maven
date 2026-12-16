// The listening globe: a small 3D sphere in Maven's colours that hangs under
// the notch while Maven listens. It builds itself when it appears: pieces of
// the surface fill in from the top down while its shell of dots flies in. Its surface swirls through a cream, amber,
// terracotta and rose gradient, and swells into soft ripples with your voice.
// A shell of tiny dots orbits it and spreads out as you get louder.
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
uniform float uTime;
uniform float uLevel;
varying vec3 vObj;
varying vec3 vNormal;
varying vec3 vView;
varying float vDisp;
${NOISE}
float field(vec3 p){
  return snoise(p*1.25+vec3(0.0,uTime*0.45,0.0))*0.8+snoise(p*2.4-vec3(uTime*0.7))*0.2;
}
void main(){
  vec3 p=position;
  float amp=0.03+uLevel*0.17;
  float d=field(p);
  vec3 moved=p+normal*d*amp;
  // Approximate the bent normal from two nearby points on the surface.
  vec3 t=normalize(cross(normal,abs(normal.y)<0.99?vec3(0.0,1.0,0.0):vec3(1.0,0.0,0.0)));
  vec3 b=cross(normal,t);
  float e=0.02;
  vec3 pt=normalize(p+t*e);vec3 pb=normalize(p+b*e);
  vec3 mt=pt+pt*field(pt)*amp;vec3 mb=pb+pb*field(pb)*amp;
  vec3 n=normalize(cross(mt-moved,mb-moved));
  if(dot(n,normal)<0.0)n=-n;
  vObj=p;
  vDisp=d;
  vNormal=normalize(normalMatrix*n);
  vec4 mv=modelViewMatrix*vec4(moved,1.0);
  vView=normalize(-mv.xyz);
  gl_Position=projectionMatrix*mv;
}`;

const FRAG = /* glsl */ `
uniform float uTime;
uniform float uLevel;
uniform float uAppear;
uniform vec3 cCream;uniform vec3 cAmber;uniform vec3 cClay;uniform vec3 cRose;uniform vec3 cDeep;
varying vec3 vObj;
varying vec3 vNormal;
varying vec3 vView;
varying float vDisp;
${NOISE}
void main(){
  // Building up: patches of the surface fill in, top first.
  vec3 u=normalize(vObj);
  float order=(0.5-u.y*0.5)*0.7+(snoise(u*3.2)*0.5+0.5)*0.3;
  float edge=uAppear*1.15-order;
  if(edge<0.0)discard;
  vec3 n=normalize(vNormal);
  // The gradient runs along a slowly wandering axis, bent by a soft swirl,
  // so the colours drift around the ball instead of sitting in bands.
  float s=snoise(vObj*0.85+vec3(uTime*0.16,-uTime*0.11,uTime*0.07))*0.5+0.5;
  vec3 axis=normalize(vec3(sin(uTime*0.23)*0.7,1.0,cos(uTime*0.19)*0.5));
  float band=clamp(dot(normalize(vObj),axis)*0.5+0.5+(s-0.5)*0.7,0.0,1.0);
  vec3 col=mix(cDeep,cRose,smoothstep(0.0,0.22,band));
  col=mix(col,cClay,smoothstep(0.25,0.52,band));
  col=mix(col,cAmber,smoothstep(0.55,0.82,band));
  col=mix(col,cCream,smoothstep(0.86,1.0,band)*0.8);
  // Ripple crests catch light as you speak.
  col+=cAmber*max(vDisp,0.0)*uLevel*0.9;
  // Key light from the top left, soft fill, so it reads as a solid ball.
  vec3 L=normalize(vec3(-0.5,0.75,0.6));
  float diff=max(dot(n,L),0.0);
  // Shadows fall into plum rather than black.
  vec3 lit=mix(cDeep*0.55,col*1.08,0.35+0.65*diff);
  vec3 H=normalize(L+vView);
  lit+=cCream*pow(max(dot(n,H),0.0),36.0)*0.55;
  // Faint globe lines: parallels and meridians.
  float lat=asin(clamp(normalize(vObj).y,-1.0,1.0));
  float lon=atan(vObj.z,vObj.x);
  float gl=max(1.0-smoothstep(0.0,0.035,abs(fract(lat*7.0/3.14159)-0.5)*2.0-0.93),
               1.0-smoothstep(0.0,0.035,abs(fract(lon*6.0/3.14159)-0.5)*2.0-0.93));
  lit=mix(lit,cCream,gl*0.08);
  // Rim glow, brighter when you're loud.
  float fr=pow(1.0-max(dot(n,vView),0.0),2.4);
  lit+=mix(cRose,cAmber,0.6)*fr*(0.55+uLevel*0.9);
  // The freshly built edge glows for a moment.
  lit+=mix(cAmber,cCream,0.5)*(1.0-smoothstep(0.0,0.12,edge))*(1.0-uAppear*0.6);
  gl_FragColor=vec4(lit,1.0);
}`;

const DOT_VERT = /* glsl */ `
uniform float uTime;
uniform float uLevel;
uniform float uDpr;
uniform float uAppear;
attribute float aSeed;
varying float vSeed;
void main(){
  vSeed=aSeed;
  float r=1.0+0.16+uLevel*0.32+sin(uTime*1.7+aSeed*20.0)*0.025*(1.0+uLevel*3.0);
  // Flying in from further out while the globe builds.
  float late=clamp(uAppear*1.6-aSeed*0.6,0.0,1.0);
  r*=1.0+(1.0-late)*(1.0-late)*2.2;
  vec4 mv=modelViewMatrix*vec4(position*r,1.0);
  gl_Position=projectionMatrix*mv;
  gl_PointSize=(1.1+aSeed*1.2+uLevel*1.4)*uDpr;
}`;

const DOT_FRAG = /* glsl */ `
uniform float uLevel;
uniform float uAppear;
uniform vec3 cAmber;uniform vec3 cCream;
varying float vSeed;
void main(){
  vec2 c=gl_PointCoord-0.5;
  float a=smoothstep(0.5,0.1,length(c));
  gl_FragColor=vec4(mix(cAmber,cCream,vSeed),a*(0.12+uLevel*0.6)*smoothstep(0.0,0.5,uAppear));
}`;

// Colours go to the shader as they are written (sRGB), with no conversion.
const hex = (h: string) => {
  const n = parseInt(h.slice(1), 16);
  return new THREE.Vector3(((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255);
};

/** level: 0..1 voice loudness, updated as often as you like. */
export function Globe({ level, heard, size }: { level: number; heard: boolean; size: number }) {
  const host = useRef<HTMLDivElement>(null);
  const target = useRef(level);
  target.current = heard ? Math.max(level, 0.06) : level;

  useEffect(() => {
    const el = host.current;
    if (!el) return;
    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, premultipliedAlpha: true });
    } catch {
      return; // no WebGL: the notch still shows the words
    }
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    renderer.setPixelRatio(dpr);
    renderer.setSize(size, size);
    renderer.setClearColor(0x000000, 0);
    el.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(30, 1, 0.1, 20);
    camera.position.set(0, 0, 6.2);

    const colours = {
      cCream: { value: hex("#fff1d6") },
      cAmber: { value: hex("#ffb84d") },
      cClay: { value: hex("#f07a52") },
      cRose: { value: hex("#e0567f") },
      cDeep: { value: hex("#7a2f6b") },
    };
    const uTime = { value: 0 };
    const uLevel = { value: 0 };
    const uAppear = { value: 0 };
    const born = performance.now();

    const ball = new THREE.Mesh(
      new THREE.IcosahedronGeometry(1, 48),
      new THREE.ShaderMaterial({ vertexShader: VERT, fragmentShader: FRAG, uniforms: { uTime, uLevel, uAppear, ...colours } }),
    );
    scene.add(ball);

    // A fibonacci shell of dots around the ball.
    const N = 360;
    const pos = new Float32Array(N * 3);
    const seed = new Float32Array(N);
    for (let i = 0; i < N; i++) {
      const y = 1 - (2 * (i + 0.5)) / N;
      const r = Math.sqrt(1 - y * y);
      const th = i * Math.PI * (3 - Math.sqrt(5));
      pos.set([Math.cos(th) * r, y, Math.sin(th) * r], i * 3);
      const h = Math.sin(i * 12.9898) * 43758.5453;
      seed[i] = h - Math.floor(h);
    }
    const dotsGeo = new THREE.BufferGeometry();
    dotsGeo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    dotsGeo.setAttribute("aSeed", new THREE.BufferAttribute(seed, 1));
    const dots = new THREE.Points(
      dotsGeo,
      new THREE.ShaderMaterial({
        vertexShader: DOT_VERT,
        fragmentShader: DOT_FRAG,
        uniforms: { uTime, uLevel, uAppear, uDpr: { value: dpr }, cAmber: colours.cAmber, cCream: colours.cCream },
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      }),
    );
    scene.add(dots);
    ball.rotation.z = dots.rotation.z = 0.35; // a tilted axis, like a globe

    let raf = 0;
    let last = performance.now();
    let lvl = 0;
    const frame = (now: number) => {
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      const want = Math.min(1, Math.max(0, target.current));
      // quick to rise, slow to settle
      lvl += (want - lvl) * (want > lvl ? 0.35 : 0.06);
      uLevel.value = lvl;
      uTime.value += dt * (1 + lvl * 2.2);
      ball.rotation.y += dt * (0.35 + lvl * 0.9);
      dots.rotation.y -= dt * (0.22 + lvl * 0.6);
      // Build up over about a second, growing from small with a little overshoot.
      const t = Math.min(1, (now - born) / 1000);
      uAppear.value = 1 - Math.pow(1 - t, 3);
      const grow = t >= 1 ? 1 : 0.35 + 0.65 * (1 - Math.pow(1 - t, 3)) + Math.sin(t * Math.PI) * 0.08;
      // breathe gently when quiet, swell when loud
      const sc = grow * (1 + Math.sin(now / 900) * 0.025 + lvl * 0.1);
      ball.scale.setScalar(sc);
      renderer.render(scene, camera);
      raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);

    return () => {
      cancelAnimationFrame(raf);
      ball.geometry.dispose();
      (ball.material as THREE.Material).dispose();
      dotsGeo.dispose();
      (dots.material as THREE.Material).dispose();
      renderer.dispose();
      renderer.forceContextLoss();
      renderer.domElement.remove();
    };
  }, [size]);

  return <div ref={host} className="globe-gl" style={{ width: size, height: size }} />;
}
