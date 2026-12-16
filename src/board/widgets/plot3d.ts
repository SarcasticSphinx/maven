// Real 3D plots on the board (Three.js, loaded only when a lesson uses one):
// a surface z = f(x, y) coloured by height, parametric curves, vectors,
// points and a vector field, inside a labelled box the learner can turn
// (drag) and zoom (pinch or ⌘-scroll). Formulas go through the same safe
// parser as the 2D plots: a model-written string never runs as code.

import * as THREE from "three";
import type { BoardItem } from "../../lib/api";
import { compileVars } from "../plot";

export type Plot3DHandle = { update: (item: BoardItem, params: Record<string, number>) => string | null; dispose: () => void };

type V3 = [number, number, number];
type Curve = { x?: string; y?: string; z?: string; t?: number[]; label?: string; color?: string };
type Vec = { from?: number[]; to?: number[]; label?: string; color?: string };
type Pt = { at?: number[]; label?: string; color?: string };
type Spec = {
  surface?: string;
  // "x"/"y" on a board item are its place on the board, so ranges are xrange/yrange/zrange
  xrange?: number[];
  yrange?: number[];
  zrange?: number[];
  curves?: Curve[];
  vectors?: Vec[];
  points?: Pt[];
  field?: { x?: string; y?: string; z?: string };
  axes?: { x?: string; y?: string; z?: string };
};

const HEX: Record<string, number> = { blue: 0x3d6bb3, green: 0x3e8a4f, yellow: 0xb8801c, violet: 0x6a55b5, red: 0xc4473b, orange: 0xc76a2c, cyan: 0x2b8580, pink: 0xb8507a, gray: 0x6f685f };
const CYCLE = ["red", "violet", "green", "orange", "cyan", "pink"];
const hex = (c: string | undefined, i: number): number => (c && HEX[c] !== undefined ? HEX[c] : c && /^#[0-9a-f]{6}$/i.test(c) ? parseInt(c.slice(1), 16) : HEX[CYCLE[i % CYCLE.length]]);
const N = 56; // surface grid

const range = (r: unknown, d: [number, number]): [number, number] => {
  if (Array.isArray(r) && r.length >= 2) {
    const a = Number(r[0]);
    const b = Number(r[1]);
    if (Number.isFinite(a) && Number.isFinite(b) && b > a) return [a, b];
  }
  return d;
};
const fin = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const v3 = (v: unknown): V3 | null => (Array.isArray(v) && v.length >= 2 && v.slice(0, 3).every((n) => Number.isFinite(Number(n))) ? [Number(v[0]), Number(v[1]), Number(v[2] ?? 0)] : null);

/** Warm height colours, low to high: blue, teal, sand, orange. */
function heat(k: number, out: THREE.Color) {
  const stops = [
    [0.24, 0.42, 0.7],
    [0.17, 0.52, 0.5],
    [0.93, 0.85, 0.6],
    [0.8, 0.42, 0.18],
  ];
  const s = Math.min(0.9999, Math.max(0, k)) * (stops.length - 1);
  const i = Math.floor(s);
  const f = s - i;
  out.setRGB(stops[i][0] + (stops[i + 1][0] - stops[i][0]) * f, stops[i][1] + (stops[i + 1][1] - stops[i][1]) * f, stops[i][2] + (stops[i + 1][2] - stops[i][2]) * f);
}

export async function mountPlot3D(host: HTMLDivElement, labelLayer: HTMLDivElement): Promise<Plot3DHandle> {
  const W = 360;
  const H = 300;
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
  renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
  renderer.setSize(W, H);
  renderer.domElement.className = "w-p3-canvas";
  host.prepend(renderer.domElement);
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(36, W / H, 0.1, 100);
  scene.add(new THREE.AmbientLight(0xffffff, 1.6));
  const sun = new THREE.DirectionalLight(0xffffff, 1.4);
  sun.position.set(3, 5, 4);
  scene.add(sun);
  const root = new THREE.Group();
  scene.add(root);

  // camera on a sphere around the box; drag turns, ⌘-scroll / pinch zooms
  let yaw = -0.75;
  let pitch = 0.5;
  let dist = 6.2;
  let spin = true;
  const place = () => {
    camera.position.set(dist * Math.cos(pitch) * Math.sin(yaw), dist * Math.sin(pitch), dist * Math.cos(pitch) * Math.cos(yaw));
    camera.lookAt(0, 0, 0);
  };
  let drag: { x: number; y: number } | null = null;
  const el = renderer.domElement;
  el.addEventListener("pointerdown", (e) => {
    drag = { x: e.clientX, y: e.clientY };
    spin = false;
    el.setPointerCapture(e.pointerId);
    e.stopPropagation();
  });
  el.addEventListener("pointermove", (e) => {
    if (!drag) return;
    yaw -= (e.clientX - drag.x) * 0.01;
    pitch = Math.min(1.45, Math.max(-1.45, pitch + (e.clientY - drag.y) * 0.01));
    drag = { x: e.clientX, y: e.clientY };
  });
  el.addEventListener("pointerup", () => (drag = null));
  el.addEventListener(
    "wheel",
    (e) => {
      if (!e.metaKey && !e.ctrlKey) return;
      e.preventDefault();
      e.stopPropagation();
      dist = Math.min(12, Math.max(2.5, dist * Math.exp(e.deltaY * 0.004)));
    },
    { passive: false },
  );

  // labels: DOM tags that follow 3D anchors
  let tags: { el: HTMLDivElement; at: THREE.Vector3 }[] = [];
  const tag = (text: string, at: THREE.Vector3, cls = "") => {
    const d = document.createElement("div");
    d.className = `w-p3-tag ${cls}`;
    d.textContent = text;
    labelLayer.appendChild(d);
    tags.push({ el: d, at });
  };

  let raf = 0;
  let born = performance.now();
  const frame = (now: number) => {
    if (spin) yaw += 0.0025;
    // grow in when it first appears
    const k = Math.min(1, (now - born) / 900);
    root.scale.set(1, 0.05 + 0.95 * (1 - Math.pow(1 - k, 3)), 1);
    place();
    renderer.render(scene, camera);
    const v = new THREE.Vector3();
    // Tags that would cover one another are nudged apart: a tick number moves
    // down, a name up (two ends of axes meet at the same corner).
    const placed: { x: number; y: number; w: number; h: number }[] = [];
    for (const t of tags) {
      v.copy(t.at).applyMatrix4(root.matrixWorld).project(camera);
      const x = ((v.x + 1) / 2) * W;
      let y = ((1 - v.y) / 2) * H;
      const w = t.el.offsetWidth || 20;
      const h = t.el.offsetHeight || 14;
      const dir = t.el.classList.contains("tick") ? 1 : -1;
      if (v.z < 1) {
        for (let n = 0; n < 6; n++) {
          const hit = placed.find((p) => Math.abs(p.x - x) < (p.w + w) / 2 + 1 && Math.abs(p.y - y) < (p.h + h) / 2 + 1);
          if (!hit) break;
          y = hit.y + dir * ((hit.h + h) / 2 + 1);
        }
        placed.push({ x, y, w, h });
      }
      t.el.style.transform = `translate(${x}px, ${y}px) translate(-50%, -50%)`;
      t.el.style.opacity = v.z < 1 ? "1" : "0";
    }
    raf = requestAnimationFrame(frame);
  };
  raf = requestAnimationFrame(frame);

  const clear = () => {
    root.traverse((o) => {
      const m = o as THREE.Mesh;
      m.geometry?.dispose?.();
      const mat = m.material as THREE.Material | THREE.Material[] | undefined;
      if (Array.isArray(mat)) mat.forEach((x) => x.dispose());
      else mat?.dispose?.();
    });
    root.clear();
    for (const t of tags) t.el.remove();
    tags = [];
  };

  let lastKey = "";
  const update = (item: BoardItem, params: Record<string, number>): string | null => {
    const s = item as unknown as Spec;
    const key = JSON.stringify([s.surface, s.xrange, s.yrange, s.zrange, s.curves, s.vectors, s.points, s.field, s.axes, params]);
    if (key === lastKey) return null;
    const first = !lastKey;
    lastKey = key;
    clear();
    if (first) born = performance.now();
    let err: string | null = null;

    // world ranges from what is drawn
    const xs: number[] = [];
    const ys: number[] = [];
    const zs: number[] = [];
    const add = (p: V3) => {
      xs.push(p[0]);
      ys.push(p[1]);
      zs.push(p[2]);
    };
    const hasX = Array.isArray(s.xrange);
    const hasY = Array.isArray(s.yrange);
    let [x0, x1] = range(s.xrange, [-2, 2]);
    let [y0, y1] = range(s.yrange, [-2, 2]);
    let f: ((x: number, y: number) => number) | null = null;
    if (s.surface !== undefined) {
      try {
        f = compileVars(String(s.surface), ["x", "y"], params);
      } catch (e) {
        err = `surface: ${(e as Error).message}`;
      }
    }
    const curves: { pts: V3[]; c: Curve }[] = [];
    (Array.isArray(s.curves) ? s.curves : []).slice(0, 4).forEach((c) => {
      try {
        const fx = compileVars(String(c.x ?? "t"), ["t"], params);
        const fy = compileVars(String(c.y ?? "0"), ["t"], params);
        const fz = compileVars(String(c.z ?? "0"), ["t"], params);
        const [t0, t1] = range(c.t, [0, 2 * Math.PI]);
        const pts: V3[] = [];
        for (let i = 0; i <= 300; i++) {
          const t = t0 + ((t1 - t0) * i) / 300;
          const p: V3 = [fx(t), fy(t), fz(t)];
          if (p.every(fin)) pts.push(p);
        }
        curves.push({ pts, c });
        if (!hasX && !f) pts.forEach(add);
      } catch (e) {
        err = `curve: ${(e as Error).message}`;
      }
    });
    const vecs = (Array.isArray(s.vectors) ? s.vectors : []).slice(0, 8).map((v) => ({ a: v3(v.from) ?? ([0, 0, 0] as V3), b: v3(v.to), v })).filter((v): v is { a: V3; b: V3; v: Vec } => !!v.b);
    const pts = (Array.isArray(s.points) ? s.points : []).slice(0, 10).map((p) => ({ at: v3(p.at), p })).filter((p): p is { at: V3; p: Pt } => !!p.at);
    if (!hasX && !hasY && !f) {
      vecs.forEach((v) => (add(v.a), add(v.b)));
      pts.forEach((p) => add(p.at));
      if (xs.length) {
        const pad = (a: number, b: number): [number, number] => (b - a < 1e-6 ? [a - 1, b + 1] : [a - (b - a) * 0.1, b + (b - a) * 0.1]);
        [x0, x1] = pad(Math.min(0, ...xs), Math.max(0, ...xs));
        [y0, y1] = pad(Math.min(0, ...ys), Math.max(0, ...ys));
      }
    }
    // the surface's heights, with spikes (poles) clipped by percentile
    const grid: number[] = [];
    if (f) {
      for (let j = 0; j <= N; j++)
        for (let i = 0; i <= N; i++) {
          const z = f(x0 + ((x1 - x0) * i) / N, y0 + ((y1 - y0) * j) / N);
          grid.push(z);
        }
      const ok = grid.filter(fin).sort((a, b) => a - b);
      if (ok.length) zs.push(ok[Math.floor(ok.length * 0.02)], ok[Math.ceil(ok.length * 0.98) - 1]);
      else err = err ?? "the surface has no real values in this range";
    }
    vecs.forEach((v) => zs.push(v.a[2], v.b[2]));
    pts.forEach((p) => zs.push(p.at[2]));
    curves.forEach((c) => c.pts.forEach((p) => zs.push(p[2])));
    let [z0, z1] = range(s.zrange, [Math.min(0, ...zs.filter(fin)), Math.max(0, ...zs.filter(fin))]);
    if (z1 - z0 < 1e-6) [z0, z1] = [z0 - 1, z1 + 1];

    // world -> box: x,y in [-1,1], z (up) in [-0.8,0.8]
    const S = (x: number, y: number, z: number) => new THREE.Vector3(-1 + (2 * (x - x0)) / (x1 - x0), -0.8 + (1.6 * (Math.min(z1, Math.max(z0, z)) - z0)) / (z1 - z0), 1 - (2 * (y - y0)) / (y1 - y0));

    // the box: floor grid, three axes with their ranges
    const ink = new THREE.LineBasicMaterial({ color: 0x8f877c, transparent: true, opacity: 0.55 });
    const floor: number[] = [];
    for (let i = 0; i <= 8; i++) {
      const u = -1 + i / 4;
      floor.push(u, -0.8, -1, u, -0.8, 1, -1, -0.8, u, 1, -0.8, u);
    }
    const fg = new THREE.BufferGeometry();
    fg.setAttribute("position", new THREE.Float32BufferAttribute(floor, 3));
    root.add(new THREE.LineSegments(fg, ink));
    const axisMat = new THREE.LineBasicMaterial({ color: 0x1f1d1b });
    const axis = (a: THREE.Vector3, b: THREE.Vector3) => root.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints([a, b]), axisMat));
    axis(new THREE.Vector3(-1, -0.8, 1), new THREE.Vector3(1.1, -0.8, 1));
    axis(new THREE.Vector3(-1, -0.8, 1), new THREE.Vector3(-1, -0.8, -1.1));
    axis(new THREE.Vector3(-1, -0.8, 1), new THREE.Vector3(-1, 0.9, 1));
    const names = s.axes ?? {};
    const n = (v: number) => String(+v.toPrecision(3));
    tag(names.x ?? "x", new THREE.Vector3(1.22, -0.8, 1), "axis");
    tag(names.y ?? "y", new THREE.Vector3(-1, -0.8, -1.22), "axis");
    tag(names.z ?? "z", new THREE.Vector3(-1, 1.0, 1), "axis");
    tag(n(x1), new THREE.Vector3(1, -0.92, 1.1), "tick");
    tag(n(x0), new THREE.Vector3(-1, -0.92, 1.12), "tick");
    tag(n(y1), new THREE.Vector3(-1.14, -0.92, -1), "tick");
    tag(n(z1), new THREE.Vector3(-1.12, 0.8, 1), "tick");
    tag(n(z0), new THREE.Vector3(-1.12, -0.8, 1.05), "tick");

    if (f && grid.some(fin)) {
      const pos: number[] = [];
      const colors: number[] = [];
      const c = new THREE.Color();
      for (let j = 0; j <= N; j++)
        for (let i = 0; i <= N; i++) {
          const z = grid[j * (N + 1) + i];
          const p = S(x0 + ((x1 - x0) * i) / N, y0 + ((y1 - y0) * j) / N, fin(z) ? z : z0);
          pos.push(p.x, p.y, p.z);
          heat(fin(z) ? (Math.min(z1, Math.max(z0, z)) - z0) / (z1 - z0) : 0, c);
          colors.push(c.r, c.g, c.b);
        }
      const idx: number[] = [];
      for (let j = 0; j < N; j++)
        for (let i = 0; i < N; i++) {
          const a = j * (N + 1) + i;
          if (![a, a + 1, a + N + 1, a + N + 2].every((q) => fin(grid[q]))) continue;
          idx.push(a, a + N + 1, a + 1, a + 1, a + N + 1, a + N + 2);
        }
      const g = new THREE.BufferGeometry();
      g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
      g.setAttribute("color", new THREE.Float32BufferAttribute(colors, 3));
      g.setIndex(idx);
      g.computeVertexNormals();
      root.add(new THREE.Mesh(g, new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide, transparent: true, opacity: 0.92 })));
      // contour-like wire every 4th row and column
      const wire: number[] = [];
      for (let j = 0; j <= N; j += 4)
        for (let i = 0; i < N; i++) {
          const a = j * (N + 1) + i;
          if (fin(grid[a]) && fin(grid[a + 1])) wire.push(pos[a * 3], pos[a * 3 + 1], pos[a * 3 + 2], pos[(a + 1) * 3], pos[(a + 1) * 3 + 1], pos[(a + 1) * 3 + 2]);
        }
      for (let i = 0; i <= N; i += 4)
        for (let j = 0; j < N; j++) {
          const a = j * (N + 1) + i;
          const b = a + N + 1;
          if (fin(grid[a]) && fin(grid[b])) wire.push(pos[a * 3], pos[a * 3 + 1], pos[a * 3 + 2], pos[b * 3], pos[b * 3 + 1], pos[b * 3 + 2]);
        }
      const wg = new THREE.BufferGeometry();
      wg.setAttribute("position", new THREE.Float32BufferAttribute(wire, 3));
      root.add(new THREE.LineSegments(wg, new THREE.LineBasicMaterial({ color: 0x1f1d1b, transparent: true, opacity: 0.18 })));
    }

    curves.forEach(({ pts: cp, c }, i) => {
      if (cp.length < 2) return;
      const path = new THREE.CatmullRomCurve3(cp.map((p) => S(p[0], p[1], p[2])));
      root.add(new THREE.Mesh(new THREE.TubeGeometry(path, Math.min(400, cp.length), 0.018, 6, false), new THREE.MeshLambertMaterial({ color: hex(c.color, i) })));
      if (c.label) tag(c.label, S(...cp[cp.length - 1]), "name");
    });
    const arrow = (a: THREE.Vector3, b: THREE.Vector3, color: number, scale = 1) => {
      const d = b.clone().sub(a);
      const len = d.length();
      if (len < 1e-6) return;
      root.add(new THREE.ArrowHelper(d.normalize(), a, len, color, Math.min(0.16, len * 0.35) * scale, Math.min(0.09, len * 0.2) * scale));
    };
    vecs.forEach(({ a, b, v }, i) => {
      arrow(S(...a), S(...b), hex(v.color, i));
      if (v.label) tag(v.label, S(...b), "name");
    });
    pts.forEach(({ at, p }, i) => {
      const m = new THREE.Mesh(new THREE.SphereGeometry(0.045, 16, 12), new THREE.MeshLambertMaterial({ color: hex(p.color, i + 1) }));
      m.position.copy(S(...at));
      root.add(m);
      if (p.label) tag(p.label, S(...at).add(new THREE.Vector3(0, 0.12, 0)), "name");
    });
    if (s.field) {
      try {
        const fx = compileVars(String(s.field.x ?? "0"), ["x", "y", "z"], params);
        const fy = compileVars(String(s.field.y ?? "0"), ["x", "y", "z"], params);
        const fz = compileVars(String(s.field.z ?? "0"), ["x", "y", "z"], params);
        const samples: [V3, V3][] = [];
        const zLevels = s.field.z && s.field.z !== "0" ? [z0, (z0 + z1) / 2, z1] : [0];
        for (const z of zLevels)
          for (let j = 0; j <= 6; j++)
            for (let i = 0; i <= 6; i++) {
              const p: V3 = [x0 + ((x1 - x0) * i) / 6, y0 + ((y1 - y0) * j) / 6, z];
              const d: V3 = [fx(...p), fy(...p), fz(...p)];
              if (d.every(fin)) samples.push([p, d]);
            }
        const big = Math.max(1e-9, ...samples.map(([, d]) => Math.hypot(...d)));
        const cell = Math.min(x1 - x0, y1 - y0) / 6;
        for (const [p, d] of samples) {
          const k = (0.8 * cell) / big;
          arrow(S(...p), S(p[0] + d[0] * k, p[1] + d[1] * k, p[2] + d[2] * k), 0x6a55b5, 0.6);
        }
      } catch (e) {
        err = `field: ${(e as Error).message}`;
      }
    }
    return err;
  };

  return {
    update,
    dispose() {
      cancelAnimationFrame(raf);
      clear();
      renderer.dispose();
      renderer.domElement.remove();
    },
  };
}
