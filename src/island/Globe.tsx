// The listening orb: a flat, soft disc in Maven's colours that floats under
// the notch while Maven listens. Colours drift slowly inside it; when you speak
// its edge ripples, it swells a little and its glow brightens. No lighting or
// depth on purpose: it should read as a calm glowing shape, not a 3D ball.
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
varying vec2 vUv;
void main(){ vUv=uv*2.0-1.0; gl_Position=vec4(position.xy,0.0,1.0); }`;

const FRAG = /* glsl */ `
uniform float uTime;
uniform float uLevel;
uniform vec3 cCream;uniform vec3 cAmber;uniform vec3 cClay;uniform vec3 cRose;
varying vec2 vUv;
${NOISE}
void main(){
  vec2 p=vUv;
  float r=length(p);
  vec2 dir=r>0.0001?p/r:vec2(1.0,0.0);
  // The edge ripples with your voice.
  float wob=snoise(vec3(dir*1.3,uTime*0.9))*(0.012+uLevel*0.075)+snoise(vec3(dir*2.2,uTime*1.4))*uLevel*0.018;
  float R=0.64+uLevel*0.06+wob;
  float aa=fwidth(r)*1.2;
  float inside=1.0-smoothstep(R-aa,R+aa,r);
  // Flat colour fields drifting inside the disc.
  float a=snoise(vec3(p*1.1,uTime*0.22))*0.5+0.5;
  float b=snoise(vec3(p*1.4+3.7,uTime*0.3))*0.5+0.5;
  vec3 col=mix(cRose,cClay,smoothstep(0.2,0.65,a));
  col=mix(col,cAmber,smoothstep(0.45,0.85,b)*0.85);
  col=mix(col,cCream,smoothstep(0.75,1.0,a*b*1.6)*0.5);
  // A soft halo just outside the edge.
  float halo=exp(-max(r-R,0.0)*11.0)*(1.0-inside)*(0.22+uLevel*0.5);
  vec3 glow=mix(cClay,cAmber,0.4);
  // Straight (not premultiplied) colour, so the halo never darkens the screen.
  vec3 rgb=mix(glow,col,inside);
  float alpha=inside+halo;
  gl_FragColor=vec4(rgb,clamp(alpha,0.0,1.0));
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
  target.current = heard ? Math.max(level, 0.05) : level;

  useEffect(() => {
    const el = host.current;
    if (!el) return;
    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, premultipliedAlpha: false });
    } catch {
      return;
    }
    renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
    renderer.setSize(size, size);
    renderer.setClearColor(0x000000, 0);
    el.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    const camera = new THREE.Camera();
    const uTime = { value: 0 };
    const uLevel = { value: 0 };
    const quad = new THREE.Mesh(
      new THREE.PlaneGeometry(2, 2),
      new THREE.ShaderMaterial({
        vertexShader: VERT,
        fragmentShader: FRAG,
        transparent: true,
        depthTest: false,
        uniforms: { uTime, uLevel, cCream: { value: hex("#fff1d6") }, cAmber: { value: hex("#ffb84d") }, cClay: { value: hex("#e8704c") }, cRose: { value: hex("#d9577a") } },
      }),
    );
    scene.add(quad);

    let raf = 0;
    let last = performance.now();
    let lvl = 0;
    const frame = (now: number) => {
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      const want = Math.min(1, Math.max(0, target.current));
      lvl += (want - lvl) * (want > lvl ? 0.3 : 0.06);
      uLevel.value = lvl;
      uTime.value += dt * (1 + lvl * 1.5);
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
  }, [size]);

  return <div ref={host} className="globe-gl" style={{ width: size, height: size }} />;
}
