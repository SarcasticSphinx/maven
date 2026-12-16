// The listening globe, drawn like a little dot-matrix screen: a glowing
// sphere in Maven's colours, seen through a fine grid of tiny square lights,
// with soft dark clouds drifting across it and a shiny highlight. It builds
// itself dot by dot from the top when it appears, and swells, brightens and
// ripples at the edge while you speak.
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
uniform float uLevel;
uniform float uAppear;
uniform float uSize;    // 0..1 growth while appearing
uniform vec3 cCream;uniform vec3 cAmber;uniform vec3 cClay;uniform vec3 cRose;uniform vec3 cDeep;
${NOISE}
float hash(vec2 p){ return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5453); }
mat3 rotY(float a){ float c=cos(a),s=sin(a); return mat3(c,0.0,-s, 0.0,1.0,0.0, s,0.0,c); }
mat3 rotX(float a){ float c=cos(a),s=sin(a); return mat3(1.0,0.0,0.0, 0.0,c,s, 0.0,-s,c); }

float radius(vec2 q){
  float ang=atan(q.y,q.x);
  float wob=snoise(vec3(cos(ang)*1.2,sin(ang)*1.2,uTime*0.9))*uLevel*0.05;
  return (0.6+uLevel*0.07+wob)*uSize;
}

// The sphere's colour at a point of the canvas (-1..1), lit and shiny.
vec3 sphere(vec2 q, out float inside){
  float R=radius(q);
  float r=length(q)/R;
  inside=1.0-smoothstep(0.96,1.0,r);
  if(r>=1.0) return vec3(0.0);
  vec3 n=vec3(q/R,sqrt(1.0-r*r));
  vec3 o=rotX(0.35)*rotY(uTime*0.45)*n;
  float t=uTime;
  // the gradient drifts around the ball
  float s=snoise(o*0.9+vec3(t*0.15,-t*0.1,t*0.07))*0.5+0.5;
  float band=clamp(dot(o,normalize(vec3(sin(t*0.2)*0.6,1.0,0.3)))*0.5+0.5+(s-0.5)*0.7,0.0,1.0);
  vec3 col=mix(cRose,cClay,smoothstep(0.2,0.5,band));
  col=mix(col,cAmber,smoothstep(0.55,0.88,band));
  col=mix(col,cCream,smoothstep(0.9,1.0,band)*0.45);
  // soft dark clouds drifting over it
  float cl=snoise(o*1.7+vec3(0.0,t*0.25,t*0.12));
  col*=mix(0.4,1.0,smoothstep(-0.55,-0.05,cl));
  // light from the top left, a shiny highlight, a bright rim
  vec3 L=normalize(vec3(-0.45,0.6,0.65));
  float diff=max(dot(n,L),0.0);
  col*=0.6+0.85*diff;
  vec3 H=normalize(L+vec3(0.0,0.0,1.0));
  col+=cCream*(pow(max(dot(n,H),0.0),28.0)*0.9+pow(max(dot(n,H),0.0),6.0)*0.1);
  col+=mix(cRose,cAmber,0.5)*pow(1.0-n.z,3.0)*(0.5+uLevel*0.8);
  // edges fade like a lens
  col*=mix(0.55,1.0,smoothstep(1.0,0.7,r));
  return col*(1.15+uLevel*0.35);
}

void main(){
  vec2 frag=gl_FragCoord.xy;
  vec2 cell=floor(frag/uCell);
  vec2 cc=(cell+0.5)*uCell;
  vec2 q=cc/uRes*2.0-1.0;
  vec2 p=frag/uRes*2.0-1.0;

  float inside;
  vec3 col=sphere(q,inside);
  // Dots fill in from the top, a few at a time, as the globe appears.
  float R=radius(q);
  float order=(0.5-q.y/max(R,0.01)*0.5)*0.75+hash(cell)*0.25;
  float shown=smoothstep(order,order+0.06,uAppear*1.12);
  float fresh=shown*(1.0-smoothstep(0.0,0.18,uAppear*1.12-order));
  col=col*shown+mix(cAmber,cCream,0.6)*fresh*inside*0.9;

  // each light is a small rounded square in its cell
  vec2 l=(frag-cc)/uCell;
  float d=length(max(abs(l)-0.2,0.0))-0.16;
  float dotMask=1.0-smoothstep(-0.06,0.06,d);
  vec3 lit=col*dotMask*inside;

  // a smooth glow behind the dots
  float rr=length(p);
  float g=exp(-max(rr-R*0.6,0.0)*5.0)*(0.45+uLevel*0.4)*uAppear;
  vec3 glow=mix(cClay,cAmber,0.45)*g*0.6;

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
export function Globe({ level, heard, size }: { level: number; heard: boolean; size: number }) {
  const host = useRef<HTMLDivElement>(null);
  const target = useRef(level);
  target.current = heard ? Math.max(level, 0.06) : level;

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
    const frame = (now: number) => {
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      const want = Math.min(1, Math.max(0, target.current));
      // quick to rise, slow to settle
      lvl += (want - lvl) * (want > lvl ? 0.3 : 0.06);
      uLevel.value = lvl;
      uTime.value += dt * (1 + lvl * 1.8);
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
  }, [size]);

  return <div ref={host} className="globe-gl" style={{ width: size, height: size }} />;
}
