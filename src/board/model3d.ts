// 3D scenes on the board (Three.js, loaded only when a lesson uses one).
//
// The lesson describes a scene and it is built here, on your Mac, for free:
//   * ready-made parts ("kind": server, laptop, person, attacker, database,
//     lock, atom…) and plain primitives (box, sphere, cylinder…),
//   * motion (spin, bob, pulse, orbit), links with arrowheads, arcs, labels
//     and packets flowing along them,
//   * a guided camera: `focus` flies to a part and dims the rest while Maven
//     talks about it,
//   * scenes that grow: sending the same model again with more parts adds
//     them without restarting.
// Everything is drawn in the whiteboard's style: flat toon shading with dark
// outlines on white. Drag to turn it; click a part to ask about it.

import type * as T from "three";
import type { BoardItem, Model3DObject } from "../lib/api";

export type Model3D = {
  start: (instant: boolean) => void;
  update: (item: BoardItem) => void;
  focus: (on?: string | string[] | null) => void;
  dispose: () => void;
};

const COLORS: Record<string, string> = {
  blue: "#74c0fc",
  green: "#8ce99a",
  yellow: "#ffd43b",
  violet: "#b197fc",
  red: "#ff8787",
  orange: "#ffa94d",
  cyan: "#66d9e8",
  pink: "#f783ac",
  gray: "#ced4da",
  white: "#f8f9fa",
  black: "#495057",
  brown: "#d9a066",
};
const CYCLE = ["blue", "green", "yellow", "violet", "orange", "cyan", "red", "pink"];
const INK = 0x1e1e1e;

const vec = (v: unknown, d: [number, number, number]): [number, number, number] =>
  Array.isArray(v) && v.length === 3 && v.every((n) => typeof n === "number" && isFinite(n)) ? (v as [number, number, number]) : d;
const dims = (s: Model3DObject["size"]): [number, number, number] =>
  typeof s === "number" && s > 0 ? [s, s, s] : (vec(s, [1, 1, 1]).map((n) => Math.min(40, Math.max(0.05, Math.abs(n)))) as [number, number, number]);
const colorOf = (c: string | undefined, fallback: string) => COLORS[c ?? ""] ?? (c?.startsWith("#") ? c : COLORS[fallback] ?? fallback);

/** Words a lesson might use for a ready-made part. */
const KIND: Record<string, string> = {
  server: "server", backend: "server", api: "server", host: "server",
  laptop: "laptop", notebook: "laptop",
  monitor: "monitor", desktop: "monitor", computer: "monitor", pc: "monitor", screen: "monitor", browser: "monitor",
  phone: "phone", smartphone: "phone", mobile: "phone",
  database: "database", db: "database", storage: "database",
  cloud: "cloud", internet: "cloud",
  person: "person", user: "person", victim: "person", human: "person", client: "person",
  attacker: "attacker", hacker: "attacker", adversary: "attacker",
  router: "router", switch: "router", gateway: "router",
  firewall: "firewall", wall: "firewall", waf: "firewall",
  lock: "lock", padlock: "lock",
  key: "key",
  shield: "shield",
  globe: "globe", earth: "globe", world: "globe", website: "globe", web: "globe",
  document: "document", file: "document", page: "document", form: "document", message: "document", request: "document",
  packet: "packet", data: "packet", token: "packet",
  cookie: "cookie",
  chip: "chip", cpu: "chip", processor: "chip",
  atom: "atom",
  sun: "sun", star: "sun",
  planet: "planet", moon: "planet",
  dna: "dna", helix: "dna",
};

export async function mountModel(host: HTMLDivElement, labelLayer: HTMLDivElement, first: BoardItem, onPick?: (label: string) => void): Promise<Model3D> {
  const THREE = await import("three");
  let W = host.clientWidth || 380;
  let H = host.clientHeight || 280;

  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
  renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
  renderer.setSize(W, H);
  renderer.domElement.className = "m3d-canvas";
  host.prepend(renderer.domElement);

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(32, W / H, 0.05, 2000);
  scene.add(new THREE.AmbientLight(0xffffff, 0.85));
  const sun = new THREE.DirectionalLight(0xffffff, 1.25);
  sun.position.set(5, 9, 7);
  scene.add(sun);

  // Three-step light ramp: the flat "cel" look that matches a sketch.
  const ramp = new THREE.DataTexture(new Uint8Array([150, 150, 150, 255, 215, 215, 215, 255, 255, 255, 255, 255]), 3, 1);
  ramp.minFilter = ramp.magFilter = THREE.NearestFilter;
  ramp.needsUpdate = true;
  const trash: { dispose: () => void }[] = [ramp];

  const root = new THREE.Group();
  scene.add(root);

  // ------------------------------------------------------------ building blocks

  /** A toon-shaded mesh with ink outlines. */
  const solid = (geo: T.BufferGeometry, color: string, opacity = 1, edges = true) => {
    const mat = new THREE.MeshToonMaterial({ color, gradientMap: ramp, transparent: true, opacity });
    const m = new THREE.Mesh(geo, mat);
    trash.push(geo, mat);
    if (edges) {
      const eg = new THREE.EdgesGeometry(geo, 28);
      const em = new THREE.LineBasicMaterial({ color: INK, transparent: true, opacity: Math.max(0.35, opacity) });
      m.add(new THREE.LineSegments(eg, em));
      trash.push(eg, em);
    }
    return m;
  };
  const at = <O extends T.Object3D>(o: O, x: number, y: number, z: number) => {
    o.position.set(x, y, z);
    return o;
  };
  const box = (w: number, h: number, d: number, c: string, o = 1) => solid(new THREE.BoxGeometry(w, h, d), c, o);
  const ball = (r: number, c: string, o = 1) => solid(new THREE.SphereGeometry(r, 28, 16), c, o, false);
  const cyl = (r: number, h: number, c: string, o = 1, seg = 32) => solid(new THREE.CylinderGeometry(r, r, h, seg), c, o);

  type Tick = (t: number) => void;

  /** Ready-made parts, each about one unit tall, standing on y = -0.5. */
  function prefab(kind: string, color: string): { g: T.Group; tick?: Tick } {
    const g = new THREE.Group();
    const dark = "#495057";
    const light = "#f1f3f5";
    switch (kind) {
      case "server": {
        g.add(box(0.8, 1, 0.8, color));
        for (let i = 0; i < 3; i++) {
          g.add(at(box(0.62, 0.16, 0.02, dark), 0, 0.28 - i * 0.28, 0.41));
          g.add(at(ball(0.035, "#51cf66"), 0.24, 0.28 - i * 0.28, 0.43));
        }
        break;
      }
      case "laptop": {
        g.add(at(box(1.1, 0.06, 0.75, "#ced4da"), 0, -0.47, 0.1));
        const lid = box(1.1, 0.72, 0.05, "#ced4da");
        lid.add(at(box(0.98, 0.6, 0.02, color), 0, 0, 0.03));
        lid.position.set(0, -0.1, -0.29);
        lid.rotation.x = -0.25;
        g.add(lid);
        break;
      }
      case "monitor": {
        const scr = box(1.2, 0.76, 0.06, dark);
        scr.add(at(box(1.08, 0.64, 0.02, color), 0, 0, 0.035));
        g.add(at(scr, 0, 0.1, 0));
        g.add(at(cyl(0.05, 0.24, dark), 0, -0.36, 0));
        g.add(at(box(0.5, 0.04, 0.3, dark), 0, -0.48, 0));
        break;
      }
      case "phone": {
        const body = box(0.5, 0.95, 0.06, dark);
        body.add(at(box(0.42, 0.8, 0.02, color), 0, 0.02, 0.035));
        g.add(body);
        break;
      }
      case "database": {
        for (let i = 0; i < 3; i++) g.add(at(cyl(0.45, 0.28, color), 0, -0.34 + i * 0.33, 0));
        break;
      }
      case "cloud": {
        for (const [x, y, z, r] of [[-0.32, -0.08, 0, 0.3], [0, 0.08, 0, 0.4], [0.36, -0.06, 0, 0.3], [0.05, -0.12, 0.2, 0.3], [-0.1, -0.1, -0.2, 0.28]] as const)
          g.add(at(ball(r, color === COLORS.blue ? "#e7f5ff" : color), x, y, z));
        break;
      }
      case "person":
      case "attacker": {
        const c = kind === "attacker" ? "#e03131" : color;
        g.add(at(ball(0.2, kind === "attacker" ? "#ffc9c9" : "#ffe8cc"), 0, 0.28, 0));
        g.add(at(solid(new THREE.CapsuleGeometry(0.22, 0.32, 6, 16), c), 0, -0.2, 0));
        if (kind === "attacker") {
          // A hat and a dark mask: unmistakably the bad actor.
          g.add(at(cyl(0.3, 0.03, "#343a40"), 0, 0.42, 0));
          g.add(at(cyl(0.17, 0.16, "#343a40"), 0, 0.5, 0));
          g.add(at(box(0.3, 0.07, 0.06, "#343a40"), 0, 0.3, 0.17));
        }
        break;
      }
      case "router": {
        g.add(at(box(1, 0.2, 0.6, color), 0, -0.4, 0));
        for (const x of [-0.35, 0.35]) g.add(at(cyl(0.025, 0.6, dark), x, 0, -0.2));
        for (let i = 0; i < 4; i++) g.add(at(ball(0.03, "#51cf66"), -0.3 + i * 0.2, -0.4, 0.31));
        break;
      }
      case "firewall": {
        for (let r = 0; r < 4; r++)
          for (let c = 0; c < 3; c++) g.add(at(box(0.38, 0.2, 0.22, r % 2 ? "#ff8787" : "#ffa94d"), -0.42 + c * 0.42 + (r % 2 ? 0.1 : -0.1), -0.38 + r * 0.24, 0));
        break;
      }
      case "lock": {
        g.add(at(box(0.7, 0.55, 0.3, color), 0, -0.22, 0));
        const sh = solid(new THREE.TorusGeometry(0.22, 0.06, 12, 32, Math.PI), dark, 1, false);
        g.add(at(sh, 0, 0.06, 0));
        g.add(at(cyl(0.06, 0.04, dark), 0, -0.2, 0.16).rotateX(Math.PI / 2));
        break;
      }
      case "key": {
        g.add(at(solid(new THREE.TorusGeometry(0.2, 0.06, 12, 28), color, 1, false), -0.3, 0, 0));
        g.add(at(box(0.6, 0.08, 0.08, color), 0.2, 0, 0));
        g.add(at(box(0.08, 0.16, 0.08, color), 0.36, -0.1, 0));
        g.add(at(box(0.08, 0.12, 0.08, color), 0.48, -0.08, 0));
        g.rotation.z = 0.5;
        break;
      }
      case "shield": {
        const s = solid(new THREE.CylinderGeometry(0.5, 0.5, 0.12, 6), color);
        s.rotation.x = Math.PI / 2;
        s.scale.set(0.9, 1, 1.1);
        g.add(s);
        g.add(at(box(0.08, 0.5, 0.04, light), 0, 0, 0.08));
        g.add(at(box(0.36, 0.08, 0.04, light), 0, 0.08, 0.08));
        break;
      }
      case "globe": {
        g.add(ball(0.48, color));
        for (const rx of [Math.PI / 2, 0]) {
          const ring = solid(new THREE.TorusGeometry(0.49, 0.012, 6, 48), dark, 1, false);
          ring.rotation.x = rx;
          g.add(ring);
        }
        const tilt = solid(new THREE.TorusGeometry(0.49, 0.012, 6, 48), dark, 1, false);
        tilt.rotation.y = Math.PI / 2;
        g.add(tilt);
        break;
      }
      case "document": {
        g.add(box(0.7, 0.95, 0.04, light));
        for (let i = 0; i < 4; i++) g.add(at(box(i === 3 ? 0.3 : 0.5, 0.05, 0.02, i === 0 ? color : dark), i === 3 ? -0.1 : 0, 0.28 - i * 0.18, 0.03));
        break;
      }
      case "packet": {
        const p = box(0.4, 0.4, 0.4, color);
        p.rotation.set(0.5, 0.6, 0);
        g.add(p);
        break;
      }
      case "cookie": {
        const c = cyl(0.45, 0.12, COLORS.brown);
        g.add(c);
        for (const [x, z] of [[0.15, 0.1], [-0.2, 0.05], [0.02, -0.22], [-0.1, 0.25], [0.26, -0.12]]) g.add(at(ball(0.05, "#5c3d1e"), x, 0.07, z));
        g.rotation.x = 0.9;
        break;
      }
      case "chip": {
        g.add(box(0.8, 0.12, 0.8, dark));
        g.add(at(box(0.4, 0.04, 0.4, color), 0, 0.08, 0));
        for (let i = 0; i < 4; i++)
          for (const s of [-1, 1]) {
            g.add(at(box(0.06, 0.04, 0.16, "#adb5bd"), -0.3 + i * 0.2, -0.02, s * 0.46));
            g.add(at(box(0.16, 0.04, 0.06, "#adb5bd"), s * 0.46, -0.02, -0.3 + i * 0.2));
          }
        break;
      }
      case "atom": {
        for (const [x, y, z, c] of [[0.06, 0.04, 0, "#ff8787"], [-0.07, -0.03, 0.05, "#74c0fc"], [0, 0.02, -0.08, "#ff8787"], [0.03, -0.08, 0.02, "#74c0fc"]] as const)
          g.add(at(ball(0.1, c), x, y, z));
        const electrons: { m: T.Mesh; tilt: T.Euler; phase: number }[] = [];
        [[1.2, 0, 0], [-0.6, 0.9, 0], [0.5, -0.9, 0.4]].forEach(([rx, ry, rz], i) => {
          const ring = solid(new THREE.TorusGeometry(0.46, 0.012, 6, 64), dark, 1, false);
          ring.rotation.set(rx, ry, rz);
          g.add(ring);
          const e = ball(0.055, color);
          g.add(e);
          electrons.push({ m: e, tilt: new THREE.Euler(rx, ry, rz), phase: i * 2.1 });
        });
        const v = new THREE.Vector3();
        return {
          g,
          tick: (t) => {
            for (const e of electrons) {
              v.set(Math.cos(t * 2.4 + e.phase) * 0.46, Math.sin(t * 2.4 + e.phase) * 0.46, 0).applyEuler(e.tilt);
              e.m.position.copy(v);
            }
          },
        };
      }
      case "sun": {
        const mat = new THREE.MeshBasicMaterial({ color: "#ffd43b" });
        const geo = new THREE.SphereGeometry(0.5, 28, 16);
        trash.push(mat, geo);
        g.add(new THREE.Mesh(geo, mat));
        for (let i = 0; i < 8; i++) {
          const ray = box(0.05, 0.22, 0.05, "#fab005");
          const a = (i / 8) * Math.PI * 2;
          ray.position.set(Math.cos(a) * 0.68, Math.sin(a) * 0.68, 0);
          ray.rotation.z = a - Math.PI / 2;
          g.add(ray);
        }
        break;
      }
      case "planet": {
        g.add(ball(0.42, color));
        const ring = solid(new THREE.TorusGeometry(0.62, 0.02, 6, 48), dark, 1, false);
        ring.rotation.x = 1.2;
        g.add(ring);
        break;
      }
      case "dna": {
        for (let i = 0; i < 12; i++) {
          const a = i * 0.6;
          const y = -0.5 + i * 0.09;
          const p1: [number, number, number] = [Math.cos(a) * 0.28, y, Math.sin(a) * 0.28];
          const p2: [number, number, number] = [-p1[0], y, -p1[2]];
          g.add(at(ball(0.07, color), ...p1));
          g.add(at(ball(0.07, "#ff8787"), ...p2));
          const rung = cyl(0.018, 0.56, "#adb5bd", 1, 8);
          rung.position.set(0, y, 0);
          rung.rotation.set(0, -a, Math.PI / 2);
          g.add(rung);
        }
        break;
      }
      default:
        g.add(box(0.8, 0.8, 0.8, color));
    }
    return { g };
  }

  function primitive(o: Model3DObject, color: string, opacity: number): T.Object3D {
    const [sx, sy, sz] = dims(o.size);
    switch ((o.shape ?? "box").toLowerCase()) {
      case "sphere":
        return solid(new THREE.SphereGeometry(sx / 2, 32, 18), color, opacity, false);
      case "cylinder":
        return solid(new THREE.CylinderGeometry(sx / 2, sx / 2, sy, 36), color, opacity);
      case "cone":
        return solid(new THREE.ConeGeometry(sx / 2, sy, 36), color, opacity);
      case "torus":
      case "ring":
        return solid(new THREE.TorusGeometry(sx / 2, Math.max(0.03, (o.shape === "ring" ? 0.05 : 0.14) * sx), 14, 64), color, opacity, false);
      case "capsule":
        return solid(new THREE.CapsuleGeometry(sx / 2, Math.max(0.01, sy - sx), 8, 20), color, opacity);
      case "plane":
        return solid(new THREE.BoxGeometry(sx, sy, 0.04), color, opacity);
      default:
        return solid(new THREE.BoxGeometry(sx, sy, sz), color, opacity);
    }
  }

  // ------------------------------------------------------------ scene state

  type Part = {
    id: string;
    holder: T.Group;
    label?: HTMLDivElement;
    text: string;
    top: number;
    born: number; // seconds on the scene clock when it starts popping in
    base: T.Vector3;
    anim?: string;
    around?: string;
    radius: number;
    speed: number;
    tick?: Tick;
    phase: number;
  };
  type Link = { mesh: T.Mesh; head?: T.Mesh; curve: T.Curve<T.Vector3>; born: number; packets: T.Mesh[]; label?: HTMLDivElement; from: string; to: string };
  const parts: Part[] = [];
  const links: Link[] = [];
  const byId = new Map<string, Part>();
  let started = false;
  let clock0 = 0;
  const now = () => (started ? (performance.now() - clock0) / 1000 : 0);
  let nextBirth = 0;

  function addObject(o: Model3DObject, index: number) {
    const id = o.id ?? `#${index}`;
    if (byId.has(id)) return;
    const kindKey = KIND[(o.kind ?? "").toLowerCase()] ?? (o.kind && !o.shape ? KIND[(o.kind ?? "").toLowerCase().replace(/s$/, "")] : undefined);
    const color = colorOf(o.color, CYCLE[index % CYCLE.length]);
    const opacity = typeof o.opacity === "number" ? Math.min(1, Math.max(0.12, o.opacity)) : 1;
    const holder = new THREE.Group();
    let tick: Tick | undefined;
    let top = 0.5;
    if (kindKey) {
      const made = prefab(kindKey, color);
      // Ready-made parts are drawn a little larger than one unit so they read well.
      const k = 1.35 * (typeof o.scale === "number" && o.scale > 0 ? Math.min(8, o.scale) : typeof o.size === "number" && o.size > 0 ? Math.min(8, o.size) : 1);
      made.g.scale.setScalar(k);
      holder.add(made.g);
      tick = made.tick;
      top = 0.5 * k;
    } else {
      holder.add(primitive(o, color, opacity));
      top = dims(o.size)[1] / 2;
    }
    const pos = new THREE.Vector3(...vec(o.pos, [index * 1.8, 0, 0]));
    holder.position.copy(pos);
    const [rx, ry, rz] = vec(o.rot, [0, 0, 0]).map((d) => (d * Math.PI) / 180);
    holder.rotation.set(rx, ry, rz);
    holder.scale.setScalar(0.0001);
    holder.userData.id = id;
    root.add(holder);
    let label: HTMLDivElement | undefined;
    if (o.label) {
      label = document.createElement("div");
      label.className = "m3d-label";
      label.textContent = o.label;
      labelLayer.appendChild(label);
    }
    const p: Part = {
      id,
      holder,
      label,
      text: o.label ?? o.kind ?? o.shape ?? "this part",
      top,
      born: Math.max(nextBirth, now()),
      base: pos.clone(),
      anim: o.anim?.toLowerCase(),
      around: o.around,
      radius: typeof o.radius === "number" ? o.radius : 0,
      speed: typeof o.speed === "number" ? o.speed : 1,
      tick,
      phase: index * 1.3,
    };
    nextBirth = p.born + 0.14;
    parts.push(p);
    byId.set(id, p);
  }

  function addLink(l: NonNullable<BoardItem["links"]>[number]) {
    const spec = Array.isArray(l) ? { from: l[0], to: l[1] } : l;
    const A = byId.get(spec.from ?? "");
    const B = byId.get(spec.to ?? "");
    if (!A || !B || A === B) return;
    if (links.some((k) => k.from === A.id && k.to === B.id)) return;
    const a = A.base.clone();
    const b = B.base.clone();
    const len = a.distanceTo(b);
    if (len < 1e-3) return;
    const dir = b.clone().sub(a).normalize();
    // Stop short of each part so the line and arrowhead stay visible.
    const p0 = a.clone().addScaledVector(dir, Math.min(len * 0.3, A.top * 0.9 + 0.1));
    const p1 = b.clone().addScaledVector(dir, -Math.min(len * 0.3, B.top * 0.9 + 0.18));
    const lift = "arc" in spec && spec.arc ? Math.max(0.6, len * 0.28) : 0;
    const mid = p0.clone().add(p1).multiplyScalar(0.5).add(new THREE.Vector3(0, lift, 0));
    const curve: T.Curve<T.Vector3> = lift ? new THREE.QuadraticBezierCurve3(p0, mid, p1) : new THREE.LineCurve3(p0, p1);
    const col = "color" in spec && spec.color && COLORS[spec.color] ? new THREE.Color(COLORS[spec.color]).multiplyScalar(0.72) : new THREE.Color(0x495057);
    const dashed = "dashed" in spec && !!spec.dashed;
    const geo = new THREE.TubeGeometry(curve, lift ? 24 : 1, 0.035, 8, false);
    const mat = new THREE.MeshBasicMaterial({ color: col, transparent: true, opacity: dashed ? 0.45 : 1 });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.visible = false;
    root.add(mesh);
    trash.push(geo, mat);
    let head: T.Mesh | undefined;
    if (("arrow" in spec && spec.arrow) || ("flow" in spec && spec.flow)) {
      const hg = new THREE.ConeGeometry(0.1, 0.24, 14);
      head = new THREE.Mesh(hg, mat);
      const tan = curve.getTangent(1).normalize();
      head.position.copy(p1);
      head.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), tan);
      head.visible = false;
      root.add(head);
      trash.push(hg);
    }
    const packets: T.Mesh[] = [];
    if ("flow" in spec && spec.flow) {
      const pg = new THREE.SphereGeometry(0.1, 14, 10);
      const pm = new THREE.MeshBasicMaterial({ color: ("color" in spec && spec.color && COLORS[spec.color]) || "#f08c00" });
      trash.push(pg, pm);
      for (let k = 0; k < 2; k++) {
        const m = new THREE.Mesh(pg, pm);
        m.visible = false;
        root.add(m);
        packets.push(m);
      }
    }
    let label: HTMLDivElement | undefined;
    const text = "label" in spec ? spec.label : undefined;
    if (text) {
      label = document.createElement("div");
      label.className = "m3d-label link";
      label.textContent = text;
      labelLayer.appendChild(label);
    }
    links.push({ mesh, head, curve, born: Math.max(nextBirth, now()), packets, label, from: A.id, to: B.id });
    nextBirth += 0.1;
  }

  // A soft disc under everything gives the scene a floor to stand on.
  const groundGeo = new THREE.CircleGeometry(1, 48);
  const groundMat = new THREE.MeshBasicMaterial({ color: 0xf1f3f5, transparent: true, opacity: 0.9 });
  const ground = new THREE.Mesh(groundGeo, groundMat);
  ground.rotation.x = -Math.PI / 2;
  root.add(ground);
  trash.push(groundGeo, groundMat);

  // ------------------------------------------------------------ camera

  // The camera orbits a centre point: drag changes the angles, `focus` moves
  // the centre and the distance, the turntable drifts the yaw.
  const cam = { yaw: 0.38, pitch: 0.4, dist: 8, centre: new THREE.Vector3() };
  const goal = { dist: 8, centre: new THREE.Vector3() };
  let focused: Set<string> | null = null;

  /** How far back the camera must be for a box to fill the view (width or height, whichever binds). */
  function fitDistance(b: T.Box3, margin: number) {
    const size = b.getSize(new THREE.Vector3());
    const v = Math.tan(((camera.fov / 2) * Math.PI) / 180);
    const h = v * camera.aspect;
    const across = Math.max(1.6, Math.hypot(size.x, size.z)); // the scene can be turned, so allow its diagonal
    const tall = Math.max(1.6, size.y + 1.2); // room for labels above
    return Math.max(across / 2 / h, tall / 2 / v) * margin + across * 0.15;
  }

  function frameAll(snap: boolean) {
    const boxAll = new THREE.Box3();
    for (const p of parts) boxAll.expandByPoint(p.base.clone().addScalar(p.top)).expandByPoint(p.base.clone().addScalar(-p.top));
    if (boxAll.isEmpty()) boxAll.set(new THREE.Vector3(-1, -1, -1), new THREE.Vector3(1, 1, 1));
    const sphere = boxAll.getBoundingSphere(new THREE.Sphere());
    goal.centre.copy(sphere.center);
    goal.dist = fitDistance(boxAll, 1.22);
    ground.position.set(sphere.center.x, boxAll.min.y - 0.03, sphere.center.z);
    ground.scale.setScalar(Math.max(1.5, sphere.radius * 1.15));
    if (snap) {
      cam.centre.copy(goal.centre);
      cam.dist = goal.dist;
    }
  }

  function build(item: BoardItem) {
    (item.objects ?? []).slice(0, 60).forEach((o, i) => addObject(o, i));
    for (const l of (item.links ?? []).slice(0, 60)) addLink(l);
  }
  build(first);
  frameAll(true);
  // Scenes face you and stay put, with a slight sway so the depth reads. A
  // full turntable ("spin": true) is only for things worth seeing all round
  // (a molecule, a planet). Once you drag, it stays exactly where you put it.
  let spin = first.spin === true;
  let touched = false;
  const homeYaw = cam.yaw;

  // ------------------------------------------------------------ interaction

  let dragging = false;
  let moved = 0;
  let lastX = 0;
  let lastY = 0;
  const down = (e: PointerEvent) => {
    dragging = true;
    touched = true;
    moved = 0;
    lastX = e.clientX;
    lastY = e.clientY;
    host.setPointerCapture(e.pointerId);
    e.stopPropagation();
  };
  const move = (e: PointerEvent) => {
    if (!dragging) return;
    moved += Math.abs(e.clientX - lastX) + Math.abs(e.clientY - lastY);
    cam.yaw -= (e.clientX - lastX) * 0.011;
    cam.pitch = Math.max(-0.2, Math.min(1.3, cam.pitch + (e.clientY - lastY) * 0.008));
    lastX = e.clientX;
    lastY = e.clientY;
  };
  const ray = new THREE.Raycaster();
  const up = (e: PointerEvent) => {
    const wasDrag = moved > 5;
    dragging = false;
    if (wasDrag || !onPick) return;
    // A click (not a drag) on a part asks about it.
    const r = host.getBoundingClientRect();
    ray.setFromCamera(new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -(((e.clientY - r.top) / r.height) * 2 - 1)), camera);
    const hit = ray.intersectObjects(parts.map((p) => p.holder), true)[0];
    let o: T.Object3D | null = hit?.object ?? null;
    while (o && !o.userData.id) o = o.parent;
    const part = o ? byId.get(o.userData.id) : undefined;
    if (part) onPick(part.text);
  };
  const cancel = () => (dragging = false);
  host.addEventListener("pointerdown", down);
  host.addEventListener("pointermove", move);
  host.addEventListener("pointerup", up);
  host.addEventListener("pointercancel", cancel);

  // ------------------------------------------------------------ frame loop

  // The stage grows for bigger scenes: keep the picture and labels in step.
  const resize = new ResizeObserver(() => {
    const w = host.clientWidth;
    const h = host.clientHeight;
    if (!w || !h || (w === W && h === H)) return;
    W = w;
    H = h;
    renderer.setSize(W, H);
    camera.aspect = W / H;
    camera.updateProjectionMatrix();
  });
  resize.observe(host);

  let raf = 0;
  let alive = true;
  const pop = (t: number) => (t >= 1 ? 1 : t <= 0 ? 0 : 1 + 2.2 * Math.pow(t - 1, 3) + 1.2 * Math.pow(t - 1, 2)); // soft overshoot
  const tmp = new THREE.Vector3();
  // Labels that would overlap are stacked upward instead of covering each other.
  let placed: { x: number; y: number; w: number; h: number }[] = [];
  // a label's real size, measured once it is on screen (moving it never changes it)
  const sizes = new WeakMap<HTMLElement, { w: number; h: number }>();
  const sizeOf = (el: HTMLDivElement) => {
    let z = sizes.get(el);
    if (!z && el.offsetWidth) sizes.set(el, (z = { w: el.offsetWidth + 6, h: el.offsetHeight + 3 }));
    return z ?? { w: (el.textContent?.length ?? 6) * 7.4 + 22, h: 26 };
  };
  const project = (world: T.Vector3, el: HTMLDivElement, opacity: number) => {
    tmp.copy(world).project(camera);
    const { w, h } = sizeOf(el);
    // never cut off by the stage's edge: a label near a side slides in
    const x = Math.min(Math.max(((tmp.x + 1) / 2) * W, w / 2 + 2), Math.max(w / 2 + 2, W - w / 2 - 2));
    let y = Math.max(((1 - tmp.y) / 2) * H, h + 2);
    if (opacity > 0.05 && tmp.z <= 1) {
      for (let n = 0; n < 8; n++) {
        const hit = placed.find((p) => Math.abs(p.x - x) < (p.w + w) / 2 && y > p.y - p.h && y - h < p.y);
        if (!hit) break;
        y = hit.y - hit.h; // just above the label it would cover
      }
      placed.push({ x, y, w, h });
    }
    y = Math.max(y, h + 2);
    el.style.opacity = tmp.z > 1 ? "0" : String(opacity);
    el.style.transform = `translate(-50%, -100%) translate(${x}px, ${y}px)`;
  };
  const setOpacity = (o: T.Object3D, k: number) =>
    o.traverse((c) => {
      const m = (c as T.Mesh).material as T.Material | undefined;
      if (m && "opacity" in m) {
        if (m.userData.base === undefined) m.userData.base = m.opacity;
        m.opacity = m.userData.base * k;
      }
    });

  const frame = () => {
    if (!alive) return;
    raf = requestAnimationFrame(frame);
    if (!host.isConnected) return;
    const t = now();
    if (!dragging && started && !touched && !focused) {
      if (spin) cam.yaw += 0.0032;
      else cam.yaw = homeYaw + Math.sin(t * 0.5) * 0.1;
    }
    // Ease the camera toward where it should be.
    cam.centre.lerp(goal.centre, 0.07);
    cam.dist += (goal.dist - cam.dist) * 0.07;
    camera.position.set(
      cam.centre.x + cam.dist * Math.cos(cam.pitch) * Math.sin(cam.yaw),
      cam.centre.y + cam.dist * Math.sin(cam.pitch),
      cam.centre.z + cam.dist * Math.cos(cam.pitch) * Math.cos(cam.yaw),
    );
    camera.lookAt(cam.centre);

    placed = [];
    for (const p of parts) {
      const k = started ? pop((t - p.born) / 0.5) : 0;
      let s = Math.max(0.0001, k);
      if (p.anim === "pulse" || focused?.has(p.id)) s *= 1 + 0.05 * Math.sin(t * 4 + p.phase);
      p.holder.scale.setScalar(s);
      if (p.anim === "spin") p.holder.rotation.y = t * 0.9 * p.speed + p.phase;
      if (p.anim === "bob") p.holder.position.y = p.base.y + Math.sin(t * 1.8 * p.speed + p.phase) * 0.12;
      if (p.anim === "orbit") {
        const c = (p.around && byId.get(p.around)?.holder.position) || goal.centre;
        const r = p.radius || Math.max(0.8, Math.hypot(p.base.x - c.x, p.base.z - c.z));
        p.holder.position.set(c.x + Math.cos(t * 0.8 * p.speed + p.phase) * r, p.base.y, c.z + Math.sin(t * 0.8 * p.speed + p.phase) * r);
      }
      p.tick?.(t);
      const dim = focused && !focused.has(p.id) ? 0.22 : 1;
      if (p.holder.userData.dim !== dim) {
        p.holder.userData.dim = dim;
        setOpacity(p.holder, dim);
      }
      if (p.label) {
        p.holder.getWorldPosition(tmp);
        tmp.y += p.top * s + 0.2;
        project(tmp.clone(), p.label, Math.min(1, Math.max(0, (t - p.born - 0.35) / 0.3)) * (dim < 1 ? 0.35 : 1));
      }
    }
    for (const l of links) {
      const on = started && t >= l.born;
      l.mesh.visible = on;
      if (l.head) l.head.visible = on;
      l.packets.forEach((m, i) => {
        m.visible = on;
        if (on) m.position.copy(l.curve.getPoint(((t * 0.45 + i / l.packets.length) % 1 + 1) % 1));
      });
      if (l.label) project(l.curve.getPoint(0.5).add(new THREE.Vector3(0, 0.22, 0)), l.label, on ? 1 : 0);
    }
    renderer.render(scene, camera);
  };
  raf = requestAnimationFrame(frame);

  return {
    start(instant) {
      if (started) return;
      started = true;
      clock0 = performance.now() - (instant ? 60_000 : 0);
    },
    /** The same model sent again with more parts: add them, keep everything else. */
    update(item) {
      const before = parts.length + links.length;
      nextBirth = Math.max(nextBirth, now());
      build(item);
      if (item.spin !== undefined) spin = item.spin === true;
      if (parts.length + links.length !== before && !focused) frameAll(false);
    },
    /** Fly to one or more parts and dim the rest; nothing (or "all") shows everything again. */
    focus(on) {
      const ids = (Array.isArray(on) ? on : on ? [on] : []).filter((id) => byId.has(id));
      if (!ids.length) {
        focused = null;
        frameAll(false);
        return;
      }
      focused = new Set(ids);
      const b = new THREE.Box3();
      for (const id of ids) {
        const p = byId.get(id)!;
        b.expandByPoint(p.holder.position.clone().addScalar(p.top)).expandByPoint(p.holder.position.clone().addScalar(-p.top));
      }
      goal.centre.copy(b.getCenter(new THREE.Vector3()));
      goal.dist = Math.max(4.5, fitDistance(b, 1.7));
    },
    dispose() {
      alive = false;
      resize.disconnect();
      cancelAnimationFrame(raf);
      host.removeEventListener("pointerdown", down);
      host.removeEventListener("pointermove", move);
      host.removeEventListener("pointerup", up);
      host.removeEventListener("pointercancel", cancel);
      for (const d of trash) d.dispose();
      renderer.dispose();
      renderer.domElement.remove();
      labelLayer.replaceChildren();
    },
  };
}
