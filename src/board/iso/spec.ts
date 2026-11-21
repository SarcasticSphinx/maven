// The "scene" board item: what a lesson writes, and the clean model it becomes.
//
// A lesson names things and how they connect; it never gives coordinates:
//   {"type":"scene","id":"s1","text":"How a request travels",
//    "nodes":[{"id":"you","obj":"laptop","label":"you"},
//             {"id":"web","obj":"server","label":"Web Server","meter":30}],
//    "links":[{"from":"you","to":"web","label":"GET /products","flow":"request"}]}
// Sending the same id again in a later step adds, changes or removes parts.
// Everything is checked here, so a sloppy or half-written item still draws.

import { LIBRARY, lookup, type ObjDef } from "./library";
import { FLOW, isColor } from "./palette";

export type NodeIn = {
  id?: unknown;
  obj?: unknown;
  kind?: unknown;
  label?: unknown;
  text?: unknown;
  sub?: unknown;
  color?: unknown;
  icon?: unknown;
  tag?: unknown;
  meter?: unknown;
  state?: unknown;
  count?: unknown;
  on?: unknown;
  size?: unknown;
  ghost?: unknown;
};
export type LinkIn = { from?: unknown; to?: unknown; label?: unknown; text?: unknown; flow?: unknown; dashed?: unknown; color?: unknown; both?: unknown };
export type SceneIn = {
  type?: string;
  id?: string;
  text?: unknown;
  nodes?: unknown;
  objects?: unknown;
  links?: unknown;
  zones?: unknown;
  metrics?: unknown;
  card?: unknown;
  remove?: unknown;
  legend?: unknown;
};

export type SNode = {
  id: string;
  obj: string; // library key ("" = a generic block)
  def: ObjDef;
  word: string; // what the lesson called it (for the icon of a generic block)
  label: string;
  sub: string;
  color?: string;
  icon?: string;
  tag: string;
  meter?: number;
  state: string;
  count: number;
  on?: string;
  scale: number;
  ghost: boolean;
  seq: number; // order of arrival
};
export type SLink = { key: string; from: string; to: string; label: string; flow: string; dashed: boolean; color?: string; both: boolean; seq: number };
export type SZone = { key: string; around: string[]; label: string; color?: string };
export type SMetric = { label: string; value: string; state: string };
export type SCard = { title: string; rows: string[][]; good: number[]; bad: number[] };
export type SModel = { title: string; nodes: SNode[]; links: SLink[]; zones: SZone[]; metrics: SMetric[]; card: SCard | null; legend: boolean };

export const MAX_NODES = 60;
export const MAX_LINKS = 90;

export const emptyModel = (): SModel => ({ title: "", nodes: [], links: [], zones: [], metrics: [], card: null, legend: true });

/** A short clean string, or "" (numbers are fine; objects and arrays are not). */
export function str(v: unknown, max = 48): string {
  if (typeof v === "number" && Number.isFinite(v)) v = String(v);
  if (typeof v !== "string") return "";
  const s = v.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim();
  if (!s) return "";
  const chars = [...s];
  return chars.length > max ? chars.slice(0, max - 1).join("").trimEnd() + "…" : s;
}
const idOf = (v: unknown) => str(v, 40);

function num(v: unknown): number | undefined {
  if (typeof v === "number") return Number.isFinite(v) ? v : undefined;
  if (typeof v === "string") {
    const m = /-?\d[\d,]*(?:\.\d+)?/.exec(v);
    if (!m) return undefined;
    const n = Number(m[0].replace(/,/g, ""));
    return Number.isFinite(n) ? n : undefined;
  }
  return undefined;
}

/** A meter from 54, "54%", "0.54" (as a fraction), clamped to 0..100. */
function meterOf(v: unknown): number | undefined {
  if (v === null || v === undefined || v === false) return undefined;
  let n = num(v);
  if (n === undefined) return undefined;
  if (typeof v === "number" && n > 0 && n < 1) n *= 100;
  return Math.max(0, Math.min(100, Math.round(n)));
}

const FLOW_WORDS: Record<string, string> = {
  true: "request",
  yes: "request",
  request: "request",
  requests: "request",
  req: "request",
  send: "request",
  query: "request",
  call: "request",
  response: "response",
  reply: "response",
  answer: "response",
  result: "response",
  ok: "response",
  both: "both",
  roundtrip: "both",
  "round-trip": "both",
  handshake: "handshake",
  syn: "handshake",
  ping: "handshake",
  healthcheck: "handshake",
  health: "handshake",
  fail: "fail",
  failed: "fail",
  error: "fail",
  rejected: "fail",
  blocked: "fail",
  drop: "fail",
  dropped: "fail",
  write: "write",
  writes: "write",
  insert: "write",
  update: "write",
  read: "read",
  reads: "read",
  scan: "read",
  fetch: "read",
  event: "event",
  events: "event",
  message: "event",
  publish: "event",
  data: "data",
  stream: "data",
  sync: "data",
  replicate: "data",
  replication: "data",
  token: "token",
  key: "token",
  attack: "attack",
  exploit: "attack",
  malicious: "attack",
};

function flowOf(v: unknown): string {
  if (v === true) return "request";
  if (!v) return "";
  const k = str(v, 24).toLowerCase();
  if (!k || k === "false" || k === "no" || k === "none") return "";
  if (FLOW[k]) return k;
  return FLOW_WORDS[k] ?? FLOW_WORDS[k.replace(/s$/, "")] ?? "request";
}

const SIZE: Record<string, number> = { xs: 0.6, s: 0.78, small: 0.78, m: 1, medium: 1, l: 1.25, large: 1.25, big: 1.25, xl: 1.45, huge: 1.45 };

/** Crowds show a handful of people for "500,000 users"; the label keeps the real number. */
function countFor(def: ObjDef, raw: unknown, label: string): number {
  const base = def.count ?? 1;
  let n = num(raw);
  if (n === undefined && def.count !== undefined) n = num(label);
  if (n === undefined || n <= 0) return base;
  if (def.parts instanceof Function) {
    if (n <= 12) return Math.max(1, Math.round(n));
    return Math.min(30, 12 + Math.round(Math.log10(n) * 3.5));
  }
  return 1;
}

const GENERIC: ObjDef = LIBRARY.block;
const GHOSTLY = new Set(["ghost", "off", "future", "planned", "later", "hidden", "inactive", "disabled", "idle"]);

function readNode(raw: unknown, seq: number, prev?: SNode): SNode | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const o = raw as NodeIn;
  const id = idOf(o.id) || prev?.id || "";
  const word = str(o.obj, 40) || str(o.kind, 40) || prev?.word || "";
  const has = (k: keyof NodeIn) => Object.prototype.hasOwnProperty.call(o, k);
  const label = has("label") ? str(o.label) : has("text") ? str(o.text) : prev?.label ?? "";
  // the object: what it was called, else what it was before, else a guess from its label
  const objKey = word ? lookup(word) ?? "" : prev ? prev.obj : label ? lookup(label) ?? "" : "";
  const def = objKey ? LIBRARY[objKey] ?? GENERIC : GENERIC;
  const color = has("color") ? (isColor(o.color) ? (o.color as string).trim().toLowerCase() : undefined) : prev?.color;
  const state = has("state") ? str(o.state, 16).toLowerCase() : prev?.state ?? "";
  const sizeRaw = has("size") ? o.size : undefined;
  const scale =
    typeof sizeRaw === "number" && Number.isFinite(sizeRaw)
      ? Math.max(0.5, Math.min(1.6, sizeRaw))
      : typeof sizeRaw === "string" && SIZE[sizeRaw.toLowerCase()]
        ? SIZE[sizeRaw.toLowerCase()]
        : prev?.scale ?? 1;
  return {
    id,
    obj: objKey,
    def,
    word,
    label,
    sub: has("sub") ? str(o.sub, 32) : prev?.sub ?? "",
    color,
    icon: has("icon") ? str(o.icon, 32) || undefined : prev?.icon,
    tag: has("tag") ? str(o.tag, 40) : prev?.tag ?? "",
    meter: has("meter") ? meterOf(o.meter) : prev?.meter,
    state,
    count: has("count") || has("label") || has("text") || !prev || prev.obj !== objKey ? countFor(def, o.count, label) : prev.count,
    on: has("on") ? idOf(o.on) || undefined : prev?.on,
    scale,
    ghost: has("ghost") ? o.ghost === true || o.ghost === "true" : has("state") ? GHOSTLY.has(state) : prev?.ghost ?? false,
    seq: prev?.seq ?? seq,
  };
}

function readLink(raw: unknown, seq: number): Omit<SLink, "key"> | null {
  let from: unknown, to: unknown, rest: LinkIn = {};
  if (Array.isArray(raw)) [from, to] = raw;
  else if (raw && typeof raw === "object") {
    rest = raw as LinkIn;
    from = rest.from;
    to = rest.to;
  } else return null;
  const f = idOf(from);
  const t = idOf(to);
  if (!f || !t || f === t) return null;
  return {
    from: f,
    to: t,
    label: str(rest.label ?? rest.text, 40),
    flow: flowOf(rest.flow),
    dashed: rest.dashed === true || rest.dashed === "true",
    color: isColor(rest.color) ? (rest.color as string).trim().toLowerCase() : undefined,
    both: rest.both === true || rest.both === "true",
    seq,
  };
}

/** Apply one scene item (first or later) to the model. Returns the model (mutated). */
export function mergeScene(m: SModel, item: SceneIn): SModel {
  if (!item || typeof item !== "object") return m;
  const title = str(item.text, 80);
  if (title) m.title = title;
  if (item.legend === false) m.legend = false;

  // removals first, so a step can swap one thing for another
  const rem = Array.isArray(item.remove) ? item.remove.map(idOf).filter(Boolean) : typeof item.remove === "string" ? [idOf(item.remove)] : [];
  if (rem.length) {
    const gone = new Set(rem);
    m.nodes = m.nodes.filter((n) => !gone.has(n.id));
    m.links = m.links.filter((l) => !gone.has(l.from) && !gone.has(l.to) && !gone.has(l.key));
    for (const z of m.zones) z.around = z.around.filter((a) => !gone.has(a));
    m.zones = m.zones.filter((z) => z.around.length && !gone.has(z.key));
    for (const n of m.nodes) if (n.on && gone.has(n.on)) n.on = undefined;
  }

  const rawNodes = Array.isArray(item.nodes) ? item.nodes : Array.isArray(item.objects) ? item.objects : [];
  let seq = m.nodes.reduce((s, n) => Math.max(s, n.seq), -1) + 1;
  let auto = m.nodes.length;
  for (const raw of rawNodes.slice(0, MAX_NODES * 2)) {
    const id0 = raw && typeof raw === "object" ? idOf((raw as NodeIn).id) : "";
    const at = id0 ? m.nodes.findIndex((n) => n.id === id0) : -1;
    const node = readNode(raw, seq, at >= 0 ? m.nodes[at] : undefined);
    if (!node) continue;
    if (!node.id) {
      do node.id = `n${++auto}`;
      while (m.nodes.some((n) => n.id === node.id));
    }
    if (at >= 0) m.nodes[at] = node;
    else if (m.nodes.length < MAX_NODES) {
      m.nodes.push(node);
      seq++;
    }
  }
  // stacking must point at a real node and never loop
  const ids = new Set(m.nodes.map((n) => n.id));
  for (const n of m.nodes) {
    if (n.on && (!ids.has(n.on) || n.on === n.id)) n.on = undefined;
    const seen = new Set([n.id]);
    let cur = n.on;
    while (cur) {
      if (seen.has(cur)) {
        n.on = undefined;
        break;
      }
      seen.add(cur);
      cur = m.nodes.find((x) => x.id === cur)?.on;
    }
  }

  const rawLinks = Array.isArray(item.links) ? item.links : [];
  let lseq = m.links.reduce((s, l) => Math.max(s, l.seq), -1) + 1;
  for (const raw of rawLinks.slice(0, MAX_LINKS * 2)) {
    const l = readLink(raw, lseq);
    if (!l) continue;
    const key = `${l.from}>${l.to}`;
    const at = m.links.findIndex((x) => x.key === key);
    if (at >= 0) m.links[at] = { ...m.links[at], ...l, seq: m.links[at].seq, key };
    else if (m.links.length < MAX_LINKS) {
      m.links.push({ ...l, key });
      lseq++;
    }
  }

  if (Array.isArray(item.zones)) {
    for (const raw of item.zones.slice(0, 12)) {
      if (!raw || typeof raw !== "object") continue;
      const z = raw as { id?: unknown; around?: unknown; label?: unknown; text?: unknown; color?: unknown };
      const around = (Array.isArray(z.around) ? z.around : []).map(idOf).filter(Boolean).slice(0, MAX_NODES);
      if (!around.length) continue;
      const key = idOf(z.id) || around.join("+");
      const zone: SZone = { key, around, label: str(z.label ?? z.text, 40), color: isColor(z.color) ? (z.color as string).toLowerCase() : undefined };
      const at = m.zones.findIndex((x) => x.key === key);
      if (at >= 0) m.zones[at] = zone;
      else m.zones.push(zone);
    }
  }

  if (Array.isArray(item.metrics)) {
    for (const raw of item.metrics.slice(0, 8)) {
      let label = "", value = "", state = "";
      if (Array.isArray(raw)) [label, value, state] = [str(raw[0], 22), str(raw[1], 18), str(raw[2], 8).toLowerCase()];
      else if (raw && typeof raw === "object") {
        const r = raw as { label?: unknown; value?: unknown; state?: unknown };
        [label, value, state] = [str(r.label, 22), str(r.value, 18), str(r.state, 8).toLowerCase()];
      }
      if (!label) continue;
      const at = m.metrics.findIndex((x) => x.label.toLowerCase() === label.toLowerCase());
      const mt = { label, value: value || "–", state };
      if (at >= 0) m.metrics[at] = mt;
      else if (m.metrics.length < 6) m.metrics.push(mt);
    }
  }

  if (item.card === null) m.card = null;
  else if (item.card && typeof item.card === "object") {
    const c = item.card as { title?: unknown; rows?: unknown; good?: unknown; bad?: unknown };
    const rows = (Array.isArray(c.rows) ? c.rows : [])
      .slice(0, 7)
      .map((r) => (Array.isArray(r) ? r : [r]).slice(0, 3).map((x) => str(x, 34)))
      .filter((r) => r.some(Boolean));
    const idx = (v: unknown) => (Array.isArray(v) ? v : typeof v === "number" ? [v] : []).map((x) => num(x)).filter((x): x is number => x !== undefined).map((x) => Math.round(x));
    if (rows.length || str(c.title)) m.card = { title: str(c.title, 34), rows, good: idx(c.good), bad: idx(c.bad) };
  }
  return m;
}

/** A one-line description for the board summary (so follow-up questions can refer to parts). */
export function describe(m: SModel): string {
  const parts = m.nodes.map((n) => `${n.id}=${n.label || n.obj || n.word || "block"}`).join(", ");
  const links = m.links.map((l) => `${l.from}->${l.to}${l.label ? ` (${l.label})` : ""}`).join(", ");
  return `3D scene "${m.title}" [${parts}]${links ? ` links: ${links}` : ""}`;
}
