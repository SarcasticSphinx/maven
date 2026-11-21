// Random and hostile scenes for testing the isometric engine (dev only).

import { LIBRARY, rng } from "../board/iso/library";
import type { SceneIn } from "../board/iso/spec";

const OBJS = Object.keys(LIBRARY);
const WORDS = ["api", "auth", "cache", "users", "orders", "billing", "search", "queue", "worker", "edge", "payments", "inventory", "Postgres primary", "read replica", "S3 bucket", "Kafka", "notification service", "a really quite long label for a thing", "ü n i c o d e ✓", "日本語ラベル", "x", "🔥 hot path", "Load Balancer", "DNS", "evil.com"];
const LINKW = ["", "", "GET /products", "INSERT", "201 Created", "token", "cache miss", "SELECT … FROM orders WHERE id = ?", "retry ×3", "→", "a fairly long link label that goes on"];
const FLOWS: unknown[] = ["", "request", "response", "both", "fail", "write", "read", "event", "handshake", true, "nonsense", 7, null];

/** A plausible scene of 1-25 nodes, with links, stacks, zones and the odd bad value. */
export function randomScene(seed: number): SceneIn[] {
  const r = rng(seed * 7919 + 13);
  const pick = <T,>(a: T[]) => a[Math.floor(r() * a.length)];
  const n = 1 + Math.floor(r() * (r() < 0.2 ? 24 : 9));
  const nodes = Array.from({ length: n }, (_, i) => ({
    id: `n${i}`,
    obj: r() < 0.85 ? pick(OBJS) : pick(["frobnicator", "quantum thing", "", "🙂", "server farm"]),
    label: r() < 0.9 ? pick(WORDS) : "",
    sub: r() < 0.2 ? "resolver" : undefined,
    meter: r() < 0.25 ? Math.floor(r() * 140) - 20 : undefined,
    tag: r() < 0.15 ? pick(["4 vCPU · 16 GB", "→ 203.0.113.7", "v2"]) : undefined,
    state: r() < 0.15 ? pick(["ok", "bad", "hot", "ghost", "new", "weird"]) : undefined,
    count: r() < 0.2 ? Math.floor(r() * 50) : undefined,
    on: r() < 0.08 && i > 0 ? `n${Math.floor(r() * i)}` : undefined,
    color: r() < 0.1 ? pick(["red", "#ff00aa", "notacolor", "purple"]) : undefined,
  }));
  const links: { from: string; to: string; label?: string; flow?: unknown; dashed?: boolean; both?: boolean }[] = [];
  const ln = Math.floor(r() * n * 1.4);
  for (let i = 0; i < ln; i++) {
    const a = Math.floor(r() * n);
    let b = Math.floor(r() * n);
    if (r() < 0.6) b = Math.min(n - 1, a + 1 + Math.floor(r() * 2));
    links.push({ from: `n${a}`, to: `n${b}`, label: pick(LINKW), flow: pick(FLOWS), dashed: r() < 0.15, both: r() < 0.1 });
  }
  const zones = r() < 0.25 && n > 2 ? [{ around: [`n${n - 1}`, `n${n - 2}`], label: "cluster · 2 nodes" }] : undefined;
  const metrics = r() < 0.2 ? [["p95 latency", "2.3 s", "bad"], ["errors", "0%", "good"]] : undefined;
  const card = r() < 0.15 ? { title: "Where the time went", rows: [["DNS", "20 ms"], ["total", "155 ms", "good"]] } : undefined;
  return [{ type: "scene", id: "f", text: `fuzz ${seed}`, nodes, links, zones, metrics, card } as SceneIn];
}

/** A scene that grows over several steps (updates, changes, removals), like a real lesson. */
export function randomLesson(seed: number): SceneIn[] {
  const r = rng(seed * 104729 + 7);
  const base = randomScene(seed)[0] as { nodes: { id: string }[]; links: unknown[] };
  const steps: SceneIn[] = [];
  const nodes = base.nodes;
  const k = Math.max(1, Math.ceil(nodes.length / 3));
  for (let i = 0; i < nodes.length; i += k) {
    const chunk = nodes.slice(i, i + k);
    const ids = new Set(nodes.slice(0, i + k).map((n) => n.id));
    const links = (base.links as { from: string; to: string }[]).filter((l) => ids.has(l.from) && ids.has(l.to));
    steps.push({ type: "scene", id: "f", text: i ? undefined : `lesson ${seed}`, nodes: chunk, links } as SceneIn);
  }
  if (r() < 0.5 && nodes.length > 1) steps.push({ type: "scene", id: "f", nodes: [{ id: nodes[0].id, meter: 90, state: "hot" }] } as SceneIn);
  if (r() < 0.3 && nodes.length > 2) steps.push({ type: "scene", id: "f", remove: [nodes[1].id] } as SceneIn);
  return steps;
}

/** Hand-made hostile inputs: what a confused or truncated model might send. */
export const HOSTILE: { name: string; steps: unknown[] }[] = [
  { name: "empty", steps: [{ type: "scene", id: "e" }] },
  { name: "nodes not an array", steps: [{ type: "scene", id: "e", nodes: { id: "a" }, links: "nope" }] },
  { name: "nulls everywhere", steps: [{ type: "scene", id: "e", nodes: [null, undefined, 3, "x", [], { id: null, obj: null, label: null }], links: [null, [], ["a"], {}] }] },
  { name: "one node", steps: [{ type: "scene", id: "e", nodes: [{ id: "a", obj: "server", label: "only me" }] }] },
  { name: "no ids", steps: [{ type: "scene", id: "e", nodes: [{ obj: "server" }, { obj: "database" }, { obj: "laptop" }] }] },
  { name: "duplicate ids", steps: [{ type: "scene", id: "e", nodes: [{ id: "a", obj: "server", label: "one" }, { id: "a", obj: "database", label: "two" }] }] },
  { name: "links to nowhere", steps: [{ type: "scene", id: "e", nodes: [{ id: "a", obj: "server" }], links: [{ from: "a", to: "zzz" }, { from: "q", to: "a" }, { from: "a", to: "a" }] }] },
  { name: "cycle", steps: [{ type: "scene", id: "e", nodes: [{ id: "a" }, { id: "b" }, { id: "c" }], links: [{ from: "a", to: "b" }, { from: "b", to: "c" }, { from: "c", to: "a" }] }] },
  { name: "stack loop", steps: [{ type: "scene", id: "e", nodes: [{ id: "a", on: "b" }, { id: "b", on: "c" }, { id: "c", on: "a" }, { id: "d", on: "d" }] }] },
  { name: "deep stack", steps: [{ type: "scene", id: "e", nodes: Array.from({ length: 12 }, (_, i) => ({ id: `l${i}`, obj: "slab", label: `layer ${i}`, on: i ? `l${i - 1}` : undefined })), links: Array.from({ length: 11 }, (_, i) => ({ from: `l${i + 1}`, to: `l${i}`, flow: "data" })) }] },
  { name: "60 nodes no links", steps: [{ type: "scene", id: "e", nodes: Array.from({ length: 70 }, (_, i) => ({ id: `n${i}`, obj: "server", label: `S${i}` })) }] },
  { name: "star of 30", steps: [{ type: "scene", id: "e", nodes: [{ id: "hub", obj: "loadbalancer", label: "hub" }, ...Array.from({ length: 30 }, (_, i) => ({ id: `n${i}`, obj: "server", label: `S${i}` }))], links: Array.from({ length: 30 }, (_, i) => ({ from: "hub", to: `n${i}`, flow: "request", label: i % 3 ? "" : "GET /" })) }] },
  { name: "chain of 15", steps: [{ type: "scene", id: "e", nodes: Array.from({ length: 15 }, (_, i) => ({ id: `n${i}`, obj: i % 2 ? "server" : "database", label: `step ${i}` })), links: Array.from({ length: 14 }, (_, i) => ({ from: `n${i}`, to: `n${i + 1}`, label: "next", flow: "request" })) }] },
  { name: "complete graph 8", steps: [{ type: "scene", id: "e", nodes: Array.from({ length: 8 }, (_, i) => ({ id: `n${i}`, obj: "server", label: `N${i}` })), links: Array.from({ length: 8 }, (_, i) => Array.from({ length: 8 }, (_, j) => (i < j ? { from: `n${i}`, to: `n${j}` } : null)).filter(Boolean)).flat() }] },
  { name: "giant labels", steps: [{ type: "scene", id: "e", nodes: [{ id: "a", obj: "server", label: "A".repeat(500), sub: "s".repeat(300), tag: "t".repeat(300) }, { id: "b", obj: "laptop", label: "W ".repeat(200) }], links: [{ from: "a", to: "b", label: "L".repeat(400) }] }] },
  { name: "unicode and emoji", steps: [{ type: "scene", id: "e", nodes: [{ id: "a", obj: "服务器", label: "数据库 🔥" }, { id: "b", obj: "🙂", label: "مرحبا" }, { id: "c", obj: "server", label: "naïve café ✓" }], links: [{ from: "a", to: "b", label: "→ 日本 ←" }, { from: "b", to: "c" }] }] },
  { name: "html injection", steps: [{ type: "scene", id: "e", text: "<img src=x onerror=alert(1)>", nodes: [{ id: "a", obj: "server", label: "<script>alert(1)</script>", tag: "\"><svg onload=alert(1)>" }], links: [], metrics: [["<b>x</b>", "<i>y</i>"]], card: { title: "<u>t</u>", rows: [["<a>", "</a>"]] } }] },
  { name: "numbers as strings", steps: [{ type: "scene", id: "e", nodes: [{ id: 5, obj: "crowd", label: 500000, count: "1,000,000", meter: "54%" }, { id: "b", obj: "server", meter: 0.42, size: "huge" }, { id: "c", meter: Infinity, count: -5, size: 99 }], links: [{ from: 5, to: "b" }] }] },
  { name: "bad colors", steps: [{ type: "scene", id: "e", nodes: [{ id: "a", color: "#zzz" }, { id: "b", color: "rgb(1,2,3)" }, { id: "c", color: "#f0a" }], links: [{ from: "a", to: "b", color: "chartreuse" }] }] },
  { name: "zones odd", steps: [{ type: "scene", id: "e", nodes: [{ id: "a" }, { id: "b" }], zones: [{ around: [] }, { around: ["zz"] }, { around: ["a", "b"], label: "x".repeat(200) }, null, "z"] }] },
  { name: "many updates", steps: Array.from({ length: 60 }, (_, i) => ({ type: "scene", id: "e", nodes: [{ id: `n${i % 9}`, obj: "server", label: `v${i}`, meter: (i * 7) % 100 }], links: i > 1 ? [{ from: `n${(i - 1) % 9}`, to: `n${i % 9}`, flow: "request" }] : [] })) },
  { name: "remove everything", steps: [{ type: "scene", id: "e", nodes: [{ id: "a" }, { id: "b" }], links: [{ from: "a", to: "b" }] }, { type: "scene", id: "e", remove: ["a", "b", "nope"] }] },
  { name: "stack on removed", steps: [{ type: "scene", id: "e", nodes: [{ id: "a", obj: "server" }, { id: "b", obj: "lock", on: "a" }] }, { type: "scene", id: "e", remove: "a" }] },
  { name: "all flows", steps: [{ type: "scene", id: "e", nodes: [{ id: "a" }, { id: "b" }, { id: "c" }, { id: "d" }], links: ["request", "response", "both", "fail", "write", "read", "event", "data", "handshake", "attack", "token"].map((f, i) => ({ from: ["a", "b", "c"][i % 3], to: ["b", "c", "d"][i % 3], flow: f })) }] },
];
