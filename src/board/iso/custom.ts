// Your own objects, from ~/Maven/objects/*.json. Each file is one object named
// after the file. Everything is checked and clamped here, so a typo in a file
// only drops that object (or that part); it never breaks a lesson.
//
//   { "aliases": ["espresso machine"], "main": "red", "icon": "coffee",
//     "parts": [ { "k": "box", "at": [0,0,0], "s": [1,0.8,1.2], "c": "$main", "round": 0.1 } ] }
//   { "like": "server", "main": "pink", "icon": "heart" }     (restyle a built-in)

import type { Decal, PartSpec, V3 } from "./geom";
import { LIBRARY, lookup, register, type ObjDef } from "./library";
import { isColor } from "./palette";

const KINDS = new Set(["box", "cyl", "sphere", "dome", "pyr", "roof", "hex", "tile", "pawn", "rod", "sprite", "wedge", "ring", "poly"]);
const FACES = new Set(["x+", "x-", "y+", "y-", "top", "sides", "front"]);

const num = (v: unknown, lo: number, hi: number): number | undefined => (typeof v === "number" && Number.isFinite(v) ? Math.max(lo, Math.min(hi, v)) : undefined);
const v3 = (v: unknown, lo: number, hi: number): V3 | undefined =>
  Array.isArray(v) && v.length === 3 && v.every((n) => typeof n === "number" && Number.isFinite(n)) ? (v.map((n) => Math.max(lo, Math.min(hi, n))) as V3) : undefined;
const str = (v: unknown, max = 40): string | undefined => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : undefined);
const col = (v: unknown): string | undefined => {
  const s = str(v, 24);
  if (!s) return undefined;
  return s === "$main" || s === "$alt" || s === "$accent" || s === "none" || isColor(s) ? s : undefined;
};

function decal(raw: unknown): Decal | null {
  if (!raw || typeof raw !== "object") return null;
  const o = raw as Record<string, unknown>;
  const face = str(o.face, 8);
  if (!face || !FACES.has(face)) return null;
  const d: Decal = { face: face as Decal["face"], c: col(o.c), ol: num(o.ol, 0, 4), round: num(o.round, 0, 0.5), gap: num(o.gap, 0, 0.9), circ: o.circ === true };
  if (Array.isArray(o.rect) && o.rect.length === 4 && o.rect.every((n) => typeof n === "number" && Number.isFinite(n))) d.rect = o.rect.map((n) => Math.max(-1, Math.min(2, n as number))) as Decal["rect"];
  if (Array.isArray(o.grid) && o.grid.length === 2) d.grid = [Math.round(num(o.grid[0], 1, 20) ?? 1), Math.round(num(o.grid[1], 1, 20) ?? 1)];
  if (Array.isArray(o.pts))
    d.pts = o.pts
      .slice(0, 24)
      .filter((p): p is [number, number] => Array.isArray(p) && p.length === 2 && p.every((n) => typeof n === "number" && Number.isFinite(n)))
      .map(([u, v]) => [Math.max(0, Math.min(1, u)), Math.max(0, Math.min(1, v))]);
  return d;
}

function part(raw: unknown, count: number): PartSpec | null {
  if (!raw || typeof raw !== "object") return null;
  const o = raw as Record<string, unknown>;
  const k = str(o.k, 8);
  if (!k || !KINDS.has(k)) return null;
  const p: PartSpec = { k: k as PartSpec["k"] };
  p.at = v3(o.at, -20, 20);
  p.s = v3(o.s, 0.01, 20);
  p.r = num(o.r, 0.01, 10);
  p.rt = num(o.rt, 0, 10);
  p.h = num(o.h, 0.005, 20);
  p.round = num(o.round, 0, 5);
  p.bevel = num(o.bevel, 0, 2);
  p.c = col(o.c);
  p.top = col(o.top);
  p.edges = o.edges === true;
  p.op = num(o.op, 0.05, 1);
  p.noOutline = o.noOutline === true;
  p.shape = str(o.shape, 16);
  p.w = num(o.w, 0.2, 12);
  p.dash = o.dash === true;
  p.q = num(o.q, 0, 3);
  p.tilt = num(o.tilt, -90, 90);
  p.spin = num(o.spin, -360, 360);
  const on = num(o.on, 0, count - 1);
  if (on !== undefined) p.on = Math.round(on);
  if (o.axis === "x" || o.axis === "y") p.axis = o.axis;
  if (Array.isArray(o.pts)) p.pts = o.pts.slice(0, 40).map((q) => v3(q, -20, 20)).filter((q): q is V3 => !!q);
  if (Array.isArray(o.decals)) p.decals = o.decals.slice(0, 40).map(decal).filter((d): d is Decal => !!d);
  if (Array.isArray(o.verts)) p.verts = o.verts.slice(0, 64).map((q) => v3(q, -20, 20)).filter((q): q is V3 => !!q);
  if (Array.isArray(o.faces)) p.faces = o.faces.slice(0, 64).filter((fc): fc is number[] => Array.isArray(fc) && fc.length >= 3 && fc.length <= 32 && fc.every((i) => Number.isInteger(i)));
  if (k === "rod" && (!p.pts || p.pts.length < 2)) return null;
  if (k === "poly" && (!p.verts || p.verts.length < 4 || !p.faces?.length)) return null;
  // drop the fields that were not given, so the defaults apply
  for (const key of Object.keys(p) as (keyof PartSpec)[]) if (p[key] === undefined || p[key] === false) delete p[key];
  return p;
}

/** One object from its JSON, or null when nothing usable is in it. */
export function toDef(raw: unknown): ObjDef | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const o = raw as Record<string, unknown>;
  const likeKey = str(o.like) ? lookup(str(o.like)) : null;
  const base: ObjDef | undefined = likeKey ? LIBRARY[likeKey] : undefined;
  const rawParts = Array.isArray(o.parts) ? o.parts.slice(0, 80) : [];
  const parts = rawParts.map((p) => part(p, rawParts.length)).filter((p): p is PartSpec => !!p);
  if (!parts.length && !base) return null;
  const face = o.face === "label" || o.face === "icon" ? o.face : o.face === "none" ? undefined : base?.face;
  return {
    ...(base ?? {}),
    parts: parts.length ? parts : base!.parts,
    main: col(o.main) ?? base?.main,
    alt: col(o.alt) ?? base?.alt,
    accent: col(o.accent) ?? base?.accent,
    icon: str(o.icon, 40) ?? base?.icon,
    pill: str(o.pill, 40) ?? base?.pill,
    face,
    faceZ: num(o.faceZ, 0, 1) ?? base?.faceZ,
    float: num(o.float, 0, 5) ?? base?.float,
    stackGap: num(o.stackGap, 0, 3) ?? base?.stackGap,
    group: "yours",
    aliases: (Array.isArray(o.aliases) ? o.aliases : []).filter((a): a is string => typeof a === "string" && !!a.trim()).slice(0, 30).map((a) => a.trim().slice(0, 40)),
  };
}

/** Add every valid file to the library; returns what was taken and what was skipped. */
export function loadCustom(files: Record<string, string> | null | undefined): { ok: string[]; skipped: string[] } {
  const ok: string[] = [];
  const skipped: string[] = [];
  const defs: Record<string, ObjDef> = {};
  for (const [name, body] of Object.entries(files ?? {})) {
    try {
      const d = toDef(JSON.parse(body));
      if (d) {
        defs[name] = d;
        ok.push(name);
      } else skipped.push(name);
    } catch {
      skipped.push(name);
    }
  }
  if (ok.length) register(defs);
  return { ok, skipped };
}
