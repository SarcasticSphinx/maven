// Sample lessons for the isometric scenes (dev preview and tests): each is a
// list of steps, each step the scene item a lesson would send at that point.

import type { SceneIn } from "../board/iso/spec";

export const SAMPLES: Record<string, SceneIn[]> = {
  request: [
    { type: "scene", id: "s1", text: "How a request travels", nodes: [{ id: "you", obj: "laptop", label: "you", tag: "https://shop.example" }] },
    { type: "scene", id: "s1", nodes: [{ id: "dns", obj: "dns", label: "DNS", sub: "resolver", tag: "→ 203.0.113.7" }], links: [{ from: "you", to: "dns", label: "cached · 5 min", dashed: true, both: true }], metrics: [["DNS lookup", "20 ms"], ["Connect", "–"], ["Total", "20 ms", "good"]] },
    { type: "scene", id: "s1", nodes: [{ id: "dns", tag: "" }, { id: "web", obj: "server", label: "Web Server", meter: 30, state: "ok" }], links: [{ from: "you", to: "web", label: "GET /products", flow: "request" }], metrics: [["Connect", "60 ms"], ["Total", "80 ms"]] },
    { type: "scene", id: "s1", nodes: [{ id: "db", obj: "database", label: "database" }], links: [{ from: "web", to: "db", label: "SELECT … FROM products", flow: "both" }], metrics: [["Request + server", "55 ms"], ["Total", "135 ms"]] },
    { type: "scene", id: "s1", card: { title: "Where the time went", rows: [["DNS lookup", "20 ms"], ["TCP + TLS handshake", "60 ms"], ["request + server", "55 ms"], ["download", "20 ms"], ["total", "155 ms", "good"]] }, metrics: [["Download", "20 ms"], ["Total", "155 ms", "good"]] },
  ],
  balancing: [
    { type: "scene", id: "lb", text: "Load balancing", nodes: [{ id: "u", obj: "crowd", label: "200,000 users" }, { id: "a", obj: "server", label: "Server A", meter: 96, state: "hot" }], links: [{ from: "u", to: "a", flow: "request" }], metrics: [["Users", "200,000"], ["p95 latency", "2.1 s", "bad"], ["Errors", "4%", "bad"]] },
    { type: "scene", id: "lb", nodes: [{ id: "lbn", obj: "loadbalancer", label: "Load Balancer" }, { id: "a", meter: 34, state: "" }, { id: "b", obj: "server", label: "Server B", meter: 36 }, { id: "c", obj: "server", label: "Server C", meter: 33 }], remove: ["u>a"], links: [{ from: "u", to: "lbn", flow: "request" }, { from: "lbn", to: "a", flow: "request" }, { from: "lbn", to: "b", flow: "request" }, { from: "lbn", to: "c", flow: "request" }], metrics: [["p95 latency", "90 ms", "good"], ["Errors", "0%", "good"], ["Healthy", "3 / 3", "good"]] },
    { type: "scene", id: "lb", zones: [{ around: ["a", "b", "c"], label: "auto-scaling group" }] },
  ],
  sharding: [
    { type: "scene", id: "sh", text: "Sharding by user id", nodes: [{ id: "app", obj: "server", label: "App" }, { id: "db", obj: "database", label: "one big database", meter: 92, state: "hot" }], links: [{ from: "app", to: "db", flow: "write" }] },
    {
      type: "scene",
      id: "sh",
      remove: ["db"],
      nodes: [
        { id: "router", obj: "gateway", label: "route by user_id", icon: "split" },
        { id: "s1", obj: "database", label: "A · ids 1–25M", meter: 50 },
        { id: "s2", obj: "database", label: "B · ids 25–50M", meter: 50 },
        { id: "s3", obj: "database", label: "C · ids 50–75M", meter: 50 },
        { id: "s4", obj: "database", label: "D · ids 75M+", meter: 50 },
      ],
      links: [{ from: "app", to: "router", flow: "write" }, { from: "router", to: "s1", flow: "write" }, { from: "router", to: "s2", flow: "write" }, { from: "router", to: "s3", flow: "write" }, { from: "router", to: "s4", flow: "write" }],
      zones: [{ around: ["s1", "s2", "s3", "s4"], label: "4 shards · 5 TB each" }],
    },
  ],
  csrf: [
    { type: "scene", id: "c", text: "CSRF: one click, your money moves", nodes: [{ id: "atk", obj: "attacker", label: "attacker" }, { id: "evil", obj: "evil", label: "evil.com" }, { id: "you", obj: "laptop", label: "your browser" }, { id: "bank", obj: "bank", label: "bank.com" }], links: [{ from: "atk", to: "evil", label: "hosts", color: "red" }, { from: "evil", to: "you", label: "hidden form" }] },
    { type: "scene", id: "c", nodes: [{ id: "ck", obj: "cookie", label: "session cookie", on: "you" }], links: [{ from: "you", to: "bank", label: "POST /transfer + cookie", flow: "attack" }] },
    { type: "scene", id: "c", nodes: [{ id: "tok", obj: "shield", label: "CSRF token check", on: "bank" }, { id: "bank", state: "ok" }], links: [{ from: "you", to: "bank", flow: "fail", label: "no token → 403" }] },
  ],
  stack: [
    {
      type: "scene",
      id: "tcp",
      text: "Your request going down the stack",
      nodes: [
        { id: "link", obj: "slab", label: "Link: Wi-Fi", color: "orange" },
        { id: "ip", obj: "slab", label: "Internet: IP", color: "green", on: "link" },
        { id: "tcp", obj: "slab", label: "Transport: TCP", color: "blue", on: "ip" },
        { id: "app", obj: "slab", label: "Application: HTTP", color: "violet", on: "tcp" },
      ],
      links: [{ from: "app", to: "tcp", flow: "data" }, { from: "tcp", to: "ip", flow: "data" }, { from: "ip", to: "link", flow: "data" }],
    },
  ],
  space: [
    { type: "scene", id: "sp", text: "Getting a satellite to orbit", nodes: [{ id: "pad", obj: "rocket", label: "Falcon 9" }, { id: "sat", obj: "satellite", label: "Starlink" }, { id: "gs", obj: "dish", label: "ground station" }, { id: "home", obj: "house", label: "your home" }], links: [{ from: "pad", to: "sat", label: "launch", flow: "data" }, { from: "sat", to: "gs", label: "downlink", flow: "data", dashed: true }, { from: "gs", to: "home", flow: "data" }] },
  ],
  city: [
    { type: "scene", id: "ci", text: "A small town's internet", nodes: [{ id: "h1", obj: "house" }, { id: "h2", obj: "house", color: "blue" }, { id: "school", obj: "school" }, { id: "office", obj: "building" }, { id: "tower", obj: "tower", label: "cell tower" }, { id: "dc", obj: "datacenter", label: "data centre" }, { id: "tree1", obj: "tree" }, { id: "tree2", obj: "pine" }], links: [{ from: "h1", to: "tower" }, { from: "h2", to: "tower" }, { from: "school", to: "tower" }, { from: "office", to: "dc", flow: "data" }, { from: "tower", to: "dc", flow: "data", label: "fiber" }] },
  ],
};
