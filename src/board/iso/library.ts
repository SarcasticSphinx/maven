// The object library: cozy 3D things built from a few soft primitives, stored
// here (and in ~/Maven/objects/*.json for your own) so a lesson only names
// them. "server", "database", "rocket", "house"… cost the model a word, not a
// drawing. Anything not in the library becomes a rounded block with a
// matching icon, so every name still draws something sensible.

import { ringPoint, type Decal, type PartSpec, type V3 } from "./geom";

export type Inst = { count: number; seed: number };
export type ObjDef = {
  parts: PartSpec[] | ((o: Inst) => PartSpec[]);
  main?: string; // default main colour ($main)
  alt?: string; // $alt
  accent?: string; // $accent
  icon?: string; // icon on the face / in the label pill
  face?: "label" | "icon"; // printed on the object: icon + name (nodes) or just the icon
  pill?: string; // icon for the label pill (defaults to `icon`)
  faceZ?: number; // where face text sits, as a fraction of the height
  float?: number; // hovering height (gets a ground shadow)
  stackGap?: number; // gap when something is stacked on it
  group?: string; // catalogue section
  aliases?: string[];
  count?: number; // default count for counted objects
};

// ---------------------------------------------------------------- helpers

const box = (at: V3, s: V3, c: string, x: Partial<PartSpec> = {}): PartSpec => ({ k: "box", at, s, c, ...x });
const cyl = (at: V3, r: number, h: number, c: string, x: Partial<PartSpec> = {}): PartSpec => ({ k: "cyl", at, r, h, c, ...x });
const sph = (at: V3, r: number, c: string, x: Partial<PartSpec> = {}): PartSpec => ({ k: "sphere", at, r, c, ...x });
const rod = (pts: V3[], c?: string, w = 2.2): PartSpec => ({ k: "rod", pts, c, w });
const win = (face: Decal["face"], rect: [number, number, number, number], grid: [number, number], c = "glass", gap = 0.32): Decal => ({ face, rect, grid, c, gap, ol: 1 });

/** The signature rounded block with an icon and its name printed on it. */
const node = (main: string, icon: string, group = "services", x: Partial<ObjDef> = {}): ObjDef => ({
  parts: [box([0, 0, 0], [1.6, 1.6, 0.9], "$main", { round: 0.3, bevel: 0.13 })],
  main,
  icon,
  face: "label",
  group,
  ...x,
});
const smallNode = (main: string, icon: string, group = "services", x: Partial<ObjDef> = {}): ObjDef => ({
  parts: [box([0, 0, 0], [1.1, 1.1, 0.62], "$main", { round: 0.22, bevel: 0.1 })],
  main,
  icon,
  face: "label",
  group,
  ...x,
});

/** A small seeded random generator so crowds look hand-placed but never change between frames. */
export function rng(seed: number) {
  let s = seed >>> 0 || 1;
  return () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return ((s >>> 0) % 10000) / 10000;
  };
}

const PAWN = ["green", "orange", "blue", "violet", "yellow", "orange", "teal", "pink"];

function crowd(o: Inst): PartSpec[] {
  const n = Math.max(1, Math.min(36, o.count));
  const cols = Math.max(1, Math.ceil(Math.sqrt(n * 1.5)));
  const rows = Math.ceil(n / cols);
  const sx = 0.44;
  const sy = 0.48;
  const w = cols * sx + 0.75;
  const d = rows * sy + 0.75;
  const r = rng(o.seed);
  const parts: PartSpec[] = [box([0, 0, 0], [w, d, 0.22], "cream", { round: Math.min(0.5, Math.min(w, d) * 0.22), bevel: 0.06 })];
  let i = 0;
  for (let ry = 0; ry < rows; ry++)
    for (let cx = 0; cx < cols && i < n; cx++, i++) {
      const x = (cx - (cols - 1) / 2) * sx + (r() - 0.5) * 0.1 + (ry % 2 ? sx * 0.25 : 0);
      const y = (ry - (rows - 1) / 2) * sy + (r() - 0.5) * 0.1;
      parts.push({ k: "pawn", at: [x, y, 0.22], c: PAWN[Math.floor(r() * PAWN.length)] });
    }
  return parts;
}

function rows(o: Inst): PartSpec[] {
  const n = Math.max(1, Math.min(18, o.count));
  const parts: PartSpec[] = [];
  for (let i = 0; i < n; i++) parts.push(box([(i - (n - 1) / 2) * 0.5, 0, 0], [0.42, 0.46, 0.2], "$main", { round: 0.09, bevel: 0.04 }));
  return parts;
}

function coins(o: Inst): PartSpec[] {
  const n = Math.max(1, Math.min(12, o.count));
  const parts: PartSpec[] = [];
  for (let i = 0; i < n; i++) parts.push(cyl([((i * 37) % 7) * 0.008 - 0.02, ((i * 53) % 5) * 0.008 - 0.016, i * 0.13], 0.42, 0.13, "$main", { bevel: 0.03 }));
  return parts;
}

function books(o: Inst): PartSpec[] {
  const n = Math.max(1, Math.min(8, o.count));
  const cols = ["red", "blue", "green", "yellow", "violet", "orange", "teal", "pink"];
  const parts: PartSpec[] = [];
  for (let i = 0; i < n; i++) {
    const t = (i % 2 ? 1 : -1) * 0.04;
    parts.push(box([t, -t, i * 0.2], [1.0 - (i % 3) * 0.05, 0.72, 0.2], cols[(i + o.seed) % cols.length], { round: 0.04, decals: [{ face: "x+", rect: [0.04, 0.2, 0.92, 0.6], c: "paper" }] }));
  }
  return parts;
}

function chain(o: Inst): PartSpec[] {
  const n = Math.max(2, Math.min(6, o.count));
  const parts: PartSpec[] = [];
  for (let i = 0; i < n; i++) {
    const x = (i - (n - 1) / 2) * 1.0;
    parts.push(box([x, 0, 0], [0.62, 0.62, 0.62], i % 2 ? "$alt" : "$main", { round: 0.12, bevel: 0.07 }));
    if (i) parts.push(rod([[x - 0.69, 0, 0.31], [x - 0.31, 0, 0.31]], "steel", 3));
  }
  return parts;
}

function queue(o: Inst): PartSpec[] {
  const n = Math.max(1, Math.min(8, o.count));
  const len = Math.max(2.2, n * 0.5 + 0.7);
  const parts: PartSpec[] = [box([0, 0, 0], [len, 0.9, 0.16], "$alt", { round: 0.12, bevel: 0.04 })];
  for (let i = 0; i < n; i++) parts.push(box([(i - (n - 1) / 2) * 0.5, 0, 0.16], [0.38, 0.56, 0.32], "$main", { round: 0.08, bevel: 0.05 }));
  return parts;
}

function stackSlabs(o: Inst): PartSpec[] {
  const n = Math.max(1, Math.min(7, o.count));
  const cols = ["violet", "blue", "green", "yellow", "orange", "teal", "pink"];
  const parts: PartSpec[] = [];
  for (let i = 0; i < n; i++) parts.push(box([0, 0, i * 0.5], [2.0, 1.5, 0.3], cols[(n - 1 - i) % cols.length], { round: 0.22, bevel: 0.06 }));
  return parts;
}

function servers(o: Inst): PartSpec[] {
  const n = Math.max(1, Math.min(6, o.count));
  const parts: PartSpec[] = [box([0, 0, 0], [n * 1.02 + 0.5, 1.4, 0.18], "cream", { round: 0.3, bevel: 0.05 })];
  for (let i = 0; i < n; i++) parts.push(rack([(i - (n - 1) / 2) * 1.02, 0, 0.18], 0.85, 1.5));
  return parts;
}

function rack(at: V3, w: number, h: number): PartSpec {
  return box(at, [w, w, h], "charcoal", {
    round: 0.05,
    bevel: 0.03,
    decals: [
      { face: "front", rect: [0.12, 0.1, 0.62, 0.82], grid: [1, 6], gap: 0.38, c: "slate" },
      { face: "front", rect: [0.78, 0.12, 0.1, 0.8], grid: [1, 6], gap: 0.5, c: "green", circ: true },
    ],
  });
}

function tree(at: V3, k = 1, c = "leaf"): PartSpec[] {
  return [cyl(at, 0.09 * k, 0.42 * k, "brown"), sph([at[0], at[1], at[2] + 0.3 * k], 0.42 * k, c)];
}

function pine(at: V3, k = 1): PartSpec[] {
  return [
    cyl(at, 0.08 * k, 0.3 * k, "brown"),
    { k: "cyl", at: [at[0], at[1], at[2] + 0.22 * k], r: 0.48 * k, rt: 0, h: 0.62 * k, c: "pine" },
    { k: "cyl", at: [at[0], at[1], at[2] + 0.56 * k], r: 0.38 * k, rt: 0, h: 0.52 * k, c: "pine" },
    { k: "cyl", at: [at[0], at[1], at[2] + 0.86 * k], r: 0.27 * k, rt: 0, h: 0.44 * k, c: "pine" },
  ];
}

const lift = (p: V3, dz: number): V3 => [p[0], p[1], p[2] + dz];

/** A swept-back rocket fin on one side (0 = +x, 1 = +y, 2 = -x, 3 = -y). */
function fin(dir: number): PartSpec {
  const prof: [number, number][] = [[0.26, 1.02], [0.26, 0.5], [0.64, 0.38], [0.64, 0.64]];
  const t = 0.045;
  const [ax, ay] = ([[1, 0], [0, 1], [-1, 0], [0, -1]] as const)[dir];
  const [px, py] = [-ay, ax];
  const verts: V3[] = [];
  for (const sd of [1, -1]) for (const [r, z] of prof) verts.push([ax * r + px * t * sd, ay * r + py * t * sd, z]);
  return { k: "poly", verts, faces: [[0, 1, 2, 3], [4, 5, 6, 7], [0, 1, 5, 4], [1, 2, 6, 5], [2, 3, 7, 6], [3, 0, 4, 7]], c: "$main" };
}

/** A shield standing on its point, its face turned to the viewer: flat top, pointed bottom. */
function shieldPart(z0: number): PartSpec {
  const prof: [number, number][] = [[-0.55, 1.35], [0.55, 1.35], [0.55, 0.62], [0, 0.0], [-0.55, 0.62]];
  const t = 0.1;
  const e1 = [Math.SQRT1_2, -Math.SQRT1_2];
  const e2 = [Math.SQRT1_2, Math.SQRT1_2];
  const verts: V3[] = [];
  for (const side of [1, -1]) for (const [u, z] of prof) verts.push([u * e1[0] + side * t * e2[0], u * e1[1] + side * t * e2[1], z0 + z]);
  const n = prof.length;
  const faces = [[0, 1, 2, 3, 4], [5, 6, 7, 8, 9]];
  for (let i = 0; i < n; i++) faces.push([i, (i + 1) % n, n + ((i + 1) % n), n + i]);
  return { k: "poly", verts, faces, c: "$main" };
}

// ---------------------------------------------------------------- the library

export const LIBRARY: Record<string, ObjDef> = {
  // ---------- services (rounded blocks with an icon and a name on them)
  server: node("blue", "server", "services", { aliases: ["app", "appserver", "backend", "service", "microservice", "host", "origin", "webserver", "web", "instance", "vm", "machine", "node"] }),
  api: node("blue", "plug", "services", { aliases: ["endpoint", "restapi", "graphql", "rpc", "grpc"] }),
  dns: node("yellow", "globe", "services", { aliases: ["resolver", "dnsresolver", "nameserver", "domain"] }),
  loadbalancer: node("orange", "split", "services", { aliases: ["lb", "balancer", "loadbalancing", "elb", "alb", "haproxy", "nginx"] }),
  proxy: node("orange", "arrow-left-right", "services", { aliases: ["reverseproxy", "forwardproxy"] }),
  gateway: node("orange", "gauge", "services", { aliases: ["apigateway", "ratelimiter", "limiter", "throttle"] }),
  worker: node("teal", "cog", "services", { aliases: ["job", "consumer", "processor", "daemon"] }),
  function: node("orange", "square-function", "services", { aliases: ["lambda", "serverless", "faas", "cloudfunction"] }),
  auth: node("green", "key-round", "services", { aliases: ["authserver", "identity", "idp", "oauth", "sso", "login", "authentication", "authorization", "iam"] }),
  cdn: node("teal", "earth", "services", { aliases: ["edge", "edgeserver", "pop", "cloudflare", "akamai"] }),
  search: node("yellow", "search", "services", { aliases: ["searchengine", "elasticsearch", "index", "lucene"] }),
  scheduler: node("violet", "clock", "services", { aliases: ["cron", "timer", "orchestrator"] }),
  monitoring: node("green", "activity", "services", { aliases: ["metrics", "logging", "logs", "observability", "prometheus", "grafana", "alerting"] }),
  ai: node("violet", "brain", "services", { aliases: ["llm", "model", "ml", "machinelearning", "neuralnet", "neuralnetwork", "gpt", "claude", "chatbot", "assistant"] }),
  bot: node("blue", "bot", "services", { aliases: ["crawler", "scraper", "agent"] }),
  mailserver: node("blue", "mail", "services", { aliases: ["smtp", "email", "mail", "inbox", "imap"] }),
  vpn: node("green", "lock", "services", { aliases: ["tunnel", "wireguard", "ipsec"] }),
  payment: node("green", "credit-card", "services", { aliases: ["payments", "checkout", "billing", "stripe", "paymentgateway"] }),
  notification: node("pink", "bell", "services", { aliases: ["notify", "push", "pushnotification", "alert"] }),
  pod: node("teal", "boxes", "services", { aliases: ["kubernetes", "k8s", "cluster", "deployment"] }),
  registry: node("slate", "package", "services", { aliases: ["artifact", "repository", "repo", "npm"] }),
  ci: node("green", "git-branch", "services", { aliases: ["cicd", "pipeline", "build", "github", "git"] }),
  storage: node("slate", "hard-drive", "services", { aliases: ["objectstorage", "s3", "bucket", "blob", "filestore", "nas"] }),
  hash: smallNode("yellow", "hash", "services", { aliases: ["hashing", "hashfunction", "digest"] }),
  shard: smallNode("yellow", "layers", "services", { aliases: ["partition", "bucketkey", "range", "indexnode"] }),
  malware: node("red", "bug", "security", { aliases: ["virus", "worm", "trojan", "ransomware", "exploit", "payload", "botnet"] }),
  evil: node("red", "skull", "security", { aliases: ["evilsite", "evilcom", "phishing", "phishingsite", "malicious", "attackersite", "c2"] }),
  firewallnode: node("red", "brick-wall-fire", "security", { aliases: ["waf", "ids", "ips"] }),
  block: { parts: [box([0, 0, 0], [1.6, 1.6, 0.9], "$main", { round: 0.3, bevel: 0.13 })], main: "blue", group: "shapes", aliases: ["cube", "thing", "component", "module", "unit"] },

  // ---------- data
  database: {
    parts: [cyl([0, 0, 0], 0.64, 0.48, "$alt"), cyl([0, 0, 0.48], 0.64, 0.46, "$main", { bevel: 0.08 })],
    main: "violet",
    alt: "mint",
    icon: "database",
    face: "icon",
    faceZ: 0.32,
    stackGap: 0,
    group: "data",
    aliases: ["db", "sql", "sqldatabase", "postgres", "postgresql", "mysql", "rdbms", "relational", "primary", "replica", "datastore", "table", "oracle", "sqlite", "mariadb"],
  },
  nosql: {
    parts: [cyl([0, 0, 0], 0.64, 0.48, "$alt"), cyl([0, 0, 0.48], 0.64, 0.46, "$main", { bevel: 0.08 })],
    main: "violet",
    alt: "sky",
    icon: "file-text",
    face: "icon",
    faceZ: 0.32,
    group: "data",
    aliases: ["documentstore", "document", "mongodb", "mongo", "dynamodb", "cassandra", "documentdb", "couchdb", "firestore"],
  },
  cache: {
    parts: [cyl([0, 0, 0], 0.6, 0.4, "$alt"), cyl([0, 0, 0.4], 0.6, 0.38, "$main", { bevel: 0.08 })],
    main: "violet",
    alt: "violet",
    icon: "zap",
    face: "icon",
    faceZ: 0.36,
    group: "data",
    aliases: ["redis", "memcached", "keyvalue", "kv", "kvstore", "session", "sessionstore", "memorycache", "incache"],
  },
  warehouse: {
    parts: [cyl([0, 0, 0], 0.78, 0.42, "$alt"), cyl([0, 0, 0.42], 0.78, 0.42, "$main"), cyl([0, 0, 0.84], 0.78, 0.4, "$alt", { bevel: 0.08 })],
    main: "blue",
    alt: "violet",
    icon: "warehouse",
    face: "icon",
    faceZ: 0.4,
    group: "data",
    aliases: ["datawarehouse", "datalake", "lake", "bigquery", "snowflake", "redshift", "olap", "analytics"],
  },
  queue: { parts: queue, main: "green", alt: "cream", icon: "list-ordered", pill: "list-ordered", count: 4, group: "data", aliases: ["messagequeue", "mq", "kafka", "rabbitmq", "sqs", "stream", "topic", "eventbus", "broker", "buffer", "pubsub"] },
  rows: { parts: rows, main: "violet", icon: "rows-3", count: 10, group: "data", aliases: ["records", "row", "tablerows", "entries", "list", "array", "items"] },
  stack: { parts: stackSlabs, icon: "layers", count: 4, group: "data", aliases: ["layers", "layer", "osi", "tcpip", "protocolstack", "stacklayers"] },
  slab: { parts: [box([0, 0, 0], [2.2, 1.6, 0.3], "$main", { round: 0.22, bevel: 0.06 })], main: "blue", stackGap: 0.55, group: "shapes", aliases: ["plate", "tier", "level", "floor", "deck"] },
  blockchain: { parts: chain, main: "yellow", alt: "orange", icon: "link", count: 4, group: "data", aliases: ["chain", "ledger", "blocks", "linkedlist"] },
  packet: { parts: [box([0, 0, 0], [0.62, 0.62, 0.5], "$main", { round: 0.12, bevel: 0.08 })], main: "orange", icon: "package", group: "data", aliases: ["message", "datagram", "frame", "segment", "payloadpacket", "event", "request", "response"] },
  file: {
    parts: [box([0, 0, 0], [0.16, 0.95, 1.2], "paper", { round: 0.03, decals: [{ face: "x+", rect: [0.12, 0.12, 0.56, 0.08], c: "$main" }, { face: "x+", rect: [0.12, 0.3, 0.76, 0.5], grid: [1, 5], gap: 0.5, c: "gray" }] })],
    main: "blue",
    icon: "file-text",
    group: "data",
    aliases: ["doc", "page", "pdf", "report", "form", "json", "csv", "config", "letter", "paper", "html", "webpagefile"],
  },
  folder: { parts: [box([0, 0, 0], [1.3, 1.0, 0.2], "$main", { round: 0.08, bevel: 0.03 }), box([-0.36, -0.25, 0.2], [0.5, 0.4, 0.06], "$main", { round: 0.05 })], main: "yellow", icon: "folder", group: "data", aliases: ["directory", "dir", "files"] },
  harddrive: { parts: [box([0, 0, 0], [1.0, 1.3, 0.24], "steel", { round: 0.06, bevel: 0.03, decals: [{ face: "top", rect: [0.15, 0.12, 0.7, 0.54], circ: true, c: "slate", ol: 1 }, { face: "top", rect: [0.42, 0.33, 0.16, 0.12], circ: true, c: "charcoal" }] })], icon: "hard-drive", group: "hardware", aliases: ["hdd", "disk", "drive", "ssd"] },

  // ---------- devices
  laptop: {
    parts: [
      box([0, 0, 0], [2.0, 1.8, 0.22], "cream", { round: 0.45, bevel: 0.06 }),
      box([0.1, 0, 0.22], [0.84, 1.22, 0.07], "white", {
        round: 0.05,
        decals: [
          { face: "top", rect: [0.08, 0.07, 0.5, 0.86], grid: [3, 9], gap: 0.3, c: "gray" },
          { face: "top", rect: [0.66, 0.34, 0.26, 0.32], c: "gray", round: 0.25 },
        ],
      }),
      box([-0.37, 0, 0.22], [0.07, 1.22, 0.84], "black", {
        round: 0.03,
        decals: [
          { face: "x+", rect: [0.06, 0.07, 0.88, 0.84], c: "paper" },
          { face: "x+", rect: [0.06, 0.07, 0.88, 0.11], c: "gray" },
          { face: "x+", rect: [0.13, 0.27, 0.74, 0.28], c: "violet", round: 0.15 },
          { face: "x+", rect: [0.13, 0.64, 0.5, 0.06], c: "gray" },
          { face: "x+", rect: [0.13, 0.75, 0.34, 0.06], c: "gray" },
        ],
      }),
    ],
    icon: "laptop",
    pill: "user",
    group: "devices",
    aliases: ["notebook", "you", "client", "browser", "computer", "macbook", "userdevice", "victim", "pc"],
  },
  desktop: {
    parts: [
      box([0, 0, 0], [0.7, 0.55, 0.06], "slate", { round: 0.12 }),
      box([0, 0, 0.06], [0.12, 0.16, 0.42], "slate"),
      box([0, 0, 0.42], [0.08, 1.5, 0.98], "black", {
        round: 0.04,
        decals: [
          { face: "x+", rect: [0.04, 0.06, 0.92, 0.84], c: "paper" },
          { face: "x+", rect: [0.04, 0.06, 0.92, 0.1], c: "gray" },
          { face: "x+", rect: [0.1, 0.24, 0.5, 0.36], c: "sky", round: 0.12 },
          { face: "x+", rect: [0.66, 0.24, 0.24, 0.6], grid: [1, 4], gap: 0.4, c: "gray" },
          { face: "x+", rect: [0.1, 0.68, 0.5, 0.06], c: "gray" },
        ],
      }),
    ],
    icon: "monitor",
    group: "devices",
    aliases: ["monitor", "screen", "display", "workstation", "imac", "website", "webpage", "webapp", "dashboard"],
  },
  terminal: {
    parts: [
      box([0, 0, 0], [0.7, 0.55, 0.06], "slate", { round: 0.12 }),
      box([0, 0, 0.06], [0.12, 0.16, 0.42], "slate"),
      box([0, 0, 0.42], [0.08, 1.5, 0.98], "black", {
        round: 0.04,
        decals: [
          { face: "x+", rect: [0.04, 0.06, 0.92, 0.84], c: "charcoal" },
          { face: "x+", rect: [0.1, 0.16, 0.4, 0.07], c: "green" },
          { face: "x+", rect: [0.1, 0.3, 0.62, 0.07], c: "mint" },
          { face: "x+", rect: [0.1, 0.44, 0.3, 0.07], c: "mint" },
          { face: "x+", rect: [0.1, 0.58, 0.5, 0.07], c: "yellow" },
          { face: "x+", rect: [0.1, 0.72, 0.08, 0.08], c: "green" },
        ],
      }),
    ],
    icon: "square-terminal",
    group: "devices",
    aliases: ["shell", "console", "cli", "bash", "command", "commandline", "hackerterminal"],
  },
  phone: {
    parts: [
      box([0, 0, 0], [0.9, 0.9, 0.12], "cream", { round: 0.3, bevel: 0.03 }),
      box([0, 0, 0.12], [0.1, 0.6, 1.12], "black", {
        round: 0.03,
        decals: [
          { face: "x+", rect: [0.08, 0.05, 0.84, 0.9], c: "paper", round: 0.1 },
          { face: "x+", rect: [0.16, 0.14, 0.68, 0.22], c: "pink", round: 0.15 },
          { face: "x+", rect: [0.16, 0.44, 0.68, 0.36], grid: [2, 3], gap: 0.35, c: "sky" },
        ],
      }),
    ],
    icon: "smartphone",
    pill: "user",
    group: "devices",
    aliases: ["smartphone", "mobile", "iphone", "android", "cellphone", "mobileapp", "app", "tablet", "ipad"],
  },
  router: {
    parts: [
      box([0, 0, 0], [1.3, 0.85, 0.3], "$main", { round: 0.1, bevel: 0.05, decals: [{ face: "x+", rect: [0.15, 0.4, 0.7, 0.2], grid: [4, 1], gap: 0.55, c: "green", circ: true }] }),
      rod([[-0.4, -0.3, 0.3], [-0.46, -0.3, 0.95]], "slate", 3),
      rod([[0.4, -0.3, 0.3], [0.46, -0.3, 0.95]], "slate", 3),
    ],
    main: "white",
    icon: "router",
    group: "network",
    aliases: ["wifi", "accesspoint", "modem", "homerouter", "wifirouter", "ap"],
  },
  switch: {
    parts: [box([0, 0, 0], [1.6, 0.8, 0.28], "$main", { round: 0.06, bevel: 0.03, decals: [{ face: "x+", rect: [0.1, 0.25, 0.8, 0.5], grid: [4, 2], gap: 0.3, c: "charcoal" }, { face: "top", rect: [0.75, 0.1, 0.12, 0.12], c: "green", circ: true }] })],
    main: "slate",
    icon: "network",
    group: "network",
    aliases: ["networkswitch", "hub", "lan", "ethernet"],
  },
  rack: { parts: [rack([0, 0, 0], 0.95, 1.9)], icon: "server", group: "hardware", aliases: ["serverrack", "racks", "baremetal", "hardware"] },
  datacenter: { parts: servers, icon: "building-2", count: 3, group: "hardware", aliases: ["datacentre", "dc", "region", "zone", "availabilityzone", "serverfarm", "colo"] },
  chip: {
    parts: [
      box([0, 0, 0], [1.2, 1.2, 0.16], "green", { round: 0.05, decals: [{ face: "sides", rect: [0.12, 0.1, 0.76, 0.8], grid: [5, 1], gap: 0.55, c: "gold" }] }),
      box([0, 0, 0.16], [0.82, 0.82, 0.14], "charcoal", { round: 0.05, bevel: 0.02, decals: [{ face: "top", rect: [0.3, 0.3, 0.4, 0.4], c: "slate", round: 0.2 }] }),
    ],
    icon: "cpu",
    group: "hardware",
    aliases: ["cpu", "processor", "microchip", "soc", "core", "cores", "ram", "memory", "transistor"],
  },
  gpu: {
    parts: [box([0, 0, 0], [1.8, 0.32, 0.8], "charcoal", { round: 0.06, bevel: 0.03, decals: [{ face: "y+", rect: [0.08, 0.14, 0.84, 0.72], grid: [2, 1], gap: 0.2, circ: true, c: "slate", ol: 1 }, { face: "x+", rect: [0.2, 0.3, 0.6, 0.4], c: "green" }] })],
    icon: "microchip",
    group: "hardware",
    aliases: ["graphicscard", "accelerator", "tpu", "cuda"],
  },
  battery: {
    parts: [
      box([0, 0, 0], [0.62, 0.62, 1.05], "charcoal", { round: 0.16, bevel: 0.05, decals: [{ face: "front", rect: [0.2, 0.42, 0.6, 0.5], grid: [1, 3], gap: 0.25, c: "green", round: 0.2 }] }),
      cyl([0, 0, 1.05], 0.13, 0.1, "steel"),
    ],
    icon: "battery-full",
    group: "hardware",
    aliases: ["power", "charge", "energy", "cell"],
  },
  lightbulb: { parts: [cyl([0, 0, 0], 0.17, 0.26, "steel", { bevel: 0.03 }), sph([0, 0, 0.18], 0.38, "yellow")], icon: "lightbulb", float: 0, group: "ideas", aliases: ["bulb", "idea", "insight", "lamp", "light"] },
  robot: {
    parts: [
      box([0, 0, 0], [0.8, 0.7, 0.75], "$main", { round: 0.18, bevel: 0.07, decals: [{ face: "y+", rect: [0.28, 0.3, 0.44, 0.3], c: "yellow", round: 0.3 }] }),
      box([0, 0, 0.8], [0.66, 0.6, 0.5], "$main", { round: 0.16, bevel: 0.06, decals: [{ face: "y+", rect: [0.18, 0.3, 0.64, 0.32], grid: [2, 1], gap: 0.45, c: "charcoal", circ: true }] }),
      rod([[0, 0, 1.3], [0, 0, 1.58]], "slate", 2.4),
      sph([0, 0, 1.52], 0.08, "red"),
    ],
    main: "slate",
    icon: "bot",
    group: "ideas",
    aliases: ["android", "automation", "droid", "machinebot"],
  },
  person: { parts: [cyl([0, 0, 0], 0.46, 0.14, "cream", { bevel: 0.03 }), { k: "pawn", at: [0, 0, 0.14], c: "$main", r: 1.25 }], main: "blue", icon: "user", group: "people", aliases: ["user", "human", "customer", "student", "learner", "me", "admin", "developer", "dev", "employee", "alice", "bob", "visitor", "player"] },
  attacker: { parts: [cyl([0, 0, 0], 0.46, 0.14, "rose", { bevel: 0.03 }), { k: "pawn", at: [0, 0, 0.14], c: "charcoal", r: 1.25 }], icon: "venetian-mask", group: "people", aliases: ["hacker", "adversary", "eve", "mallory", "intruder", "thief", "badactor", "criminal", "scammer"] },
  crowd: { parts: crowd, icon: "users", count: 9, group: "people", aliases: ["users", "people", "clients", "customers", "audience", "visitors", "traffic", "team", "employees", "players", "students", "crowds"] },

  // ---------- network & security
  firewall: {
    parts: [
      box([0, 0, 0], [1.9, 0.5, 1.0], "$main", {
        round: 0.04,
        bevel: 0.03,
        decals: [
          { face: "sides", rect: [0.0, 0.0, 1, 0.25], grid: [3, 1], gap: 0.12, c: "rose" },
          { face: "sides", rect: [-0.17, 0.25, 1.34, 0.25], grid: [4, 1], gap: 0.12, c: "rose" },
          { face: "sides", rect: [0.0, 0.5, 1, 0.25], grid: [3, 1], gap: 0.12, c: "rose" },
          { face: "sides", rect: [-0.17, 0.75, 1.34, 0.25], grid: [4, 1], gap: 0.12, c: "rose" },
        ],
      }),
      { k: "sprite", at: [0, 0, 1.0], shape: "flame", s: [0.55, 0, 0], c: "fire" },
    ],
    main: "red",
    icon: "brick-wall-fire",
    group: "security",
    aliases: ["wall", "brickwall", "networkfirewall", "barrier", "filter"],
  },
  lock: {
    parts: [
      { k: "rod", pts: [[0, -0.22, 0.6], [0, -0.22, 0.86], [0, -0.14, 0.98], [0, 0, 1.02], [0, 0.14, 0.98], [0, 0.22, 0.86], [0, 0.22, 0.6]], c: "steel", w: 5 },
      box([0, 0, 0], [0.45, 0.8, 0.68], "$main", { round: 0.12, bevel: 0.06, decals: [{ face: "x+", rect: [0.42, 0.3, 0.16, 0.24], c: "charcoal", circ: true }, { face: "x+", rect: [0.47, 0.48, 0.06, 0.24], c: "charcoal" }] }),
    ],
    main: "gold",
    icon: "lock",
    group: "security",
    aliases: ["padlock", "locked", "encryption", "encrypted", "secure", "tls", "ssl", "https", "privatekey"],
  },
  key: {
    parts: [
      cyl([-0.52, 0, 0], 0.34, 0.12, "$main", { bevel: 0.03 }),
      cyl([-0.52, 0, 0.12], 0.13, 0.01, "cream"),
      box([0.12, 0, 0], [0.95, 0.16, 0.12], "$main", { round: 0.03 }),
      box([0.38, 0.13, 0], [0.12, 0.14, 0.12], "$main"),
      box([0.54, 0.13, 0], [0.12, 0.2, 0.12], "$main"),
    ],
    main: "gold",
    icon: "key-round",
    group: "security",
    aliases: ["apikey", "secret", "password", "credential", "credentials", "publickey", "token", "jwt", "accesstoken"],
  },
  shield: {
    parts: [cyl([0, 0, 0], 0.34, 0.1, "slate", { bevel: 0.02 }), shieldPart(0.1)],
    main: "green",
    icon: "shield-check",
    face: "icon",
    faceZ: 0.62,
    group: "security",
    aliases: ["protection", "defense", "defence", "security", "antivirus", "guard", "csp", "sanitizer", "validation", "csrftoken", "check"],
  },
  safe: {
    parts: [box([0, 0, 0], [1.1, 1.0, 1.15], "$main", { round: 0.1, bevel: 0.05, decals: [{ face: "x+", rect: [0.3, 0.25, 0.4, 0.44], circ: true, c: "slate", ol: 1.2 }, { face: "x+", rect: [0.46, 0.43, 0.08, 0.08], circ: true, c: "charcoal" }, { face: "y+", rect: [0.1, 0.1, 0.8, 0.8], c: "steel", ol: 1 }] })],
    main: "steel",
    icon: "vault",
    group: "security",
    aliases: ["vault", "strongbox", "keyvault", "secretsmanager", "hsm"],
  },
  cookie: {
    parts: [
      cyl([0, 0, 0], 0.5, 0.14, "wood", { bevel: 0.04 }),
      sph([0.26, 0.06, 0.11], 0.065, "brown", { on: 0 }),
      sph([-0.06, 0.26, 0.11], 0.055, "brown", { on: 0 }),
      sph([-0.25, -0.05, 0.11], 0.06, "brown", { on: 0 }),
      sph([0.12, -0.21, 0.11], 0.05, "brown", { on: 0 }),
      sph([-0.07, -0.02, 0.11], 0.045, "brown", { on: 0 }),
    ],
    icon: "cookie",
    group: "security",
    aliases: ["cookies", "sessioncookie", "sessionid", "sid", "authcookie"],
  },
  certificate: {
    parts: [box([0, 0, 0], [0.14, 1.3, 0.95], "paper", { round: 0.03, decals: [{ face: "x+", rect: [0.12, 0.12, 0.76, 0.1], c: "$main" }, { face: "x+", rect: [0.12, 0.34, 0.5, 0.36], grid: [1, 4], gap: 0.5, c: "gray" }, { face: "x+", rect: [0.66, 0.5, 0.24, 0.34], c: "gold", circ: true, ol: 1 }] })],
    main: "blue",
    icon: "award",
    group: "security",
    aliases: ["cert", "x509", "ca", "certificateauthority", "signature", "license", "diploma"],
  },
  bug: {
    parts: [
      { k: "dome", at: [0, 0, 0.03], r: 0.42, c: "$main" },
      sph([0.31, 0.31, 0.02], 0.17, "charcoal"),
      { k: "rod", pts: [[-0.27, -0.27, 0.14], [-0.15, -0.15, 0.37], [0, 0, 0.45], [0.15, 0.15, 0.39], [0.24, 0.24, 0.27]], w: 1.4, on: 0 },
      sph([0.13, -0.11, 0.31], 0.065, "charcoal", { on: 0 }),
      sph([-0.11, 0.13, 0.31], 0.065, "charcoal", { on: 0 }),
      sph([-0.2, -0.05, 0.27], 0.06, "charcoal", { on: 0 }),
      sph([-0.05, -0.2, 0.27], 0.06, "charcoal", { on: 0 }),
      rod([[0.36, 0.3, 0.3], [0.52, 0.22, 0.47]], undefined, 1.4),
      rod([[0.3, 0.36, 0.3], [0.22, 0.52, 0.47]], undefined, 1.4),
    ],
    main: "red",
    icon: "bug",
    group: "security",
    aliases: ["ladybug", "beetle", "defect", "insect", "glitch", "vulnerability", "vuln", "cve"],
  },
  bomb: {
    parts: [
      sph([0, 0, 0], 0.46, "charcoal"),
      cyl([0, 0, 0.84], 0.11, 0.14, "slate", { bevel: 0.02 }),
      rod([[0, 0, 0.98], [0.06, -0.08, 1.1], [0.17, -0.2, 1.15]], "wood", 2.4),
      { k: "sprite", at: [0.2, -0.24, 1.06], shape: "sparkle", s: [0.38, 0, 0], c: "fire" },
    ],
    icon: "bomb",
    group: "security",
    aliases: ["explosive", "logicbomb", "zipbomb", "dos", "ddos", "crash", "overload"],
  },
  house: {
    parts: [
      box([0, 0, 0], [1.4, 1.2, 0.85], "paper", {
        edges: true,
        decals: [
          { face: "y+", rect: [0.38, 0.32, 0.24, 0.68], c: "wood", ol: 1.1 },
          { face: "x+", rect: [0.18, 0.25, 0.64, 0.36], grid: [2, 1], gap: 0.3, c: "glass" },
          { face: "y-", rect: [0.18, 0.25, 0.64, 0.36], grid: [2, 1], gap: 0.3, c: "glass" },
          { face: "x-", rect: [0.3, 0.25, 0.4, 0.36], c: "glass", ol: 1 },
        ],
      }),
      { k: "roof", at: [0, 0, 0.85], s: [1.58, 1.38, 0.62], c: "$main", axis: "x" },
      box([0.42, -0.3, 1.05], [0.2, 0.2, 0.42], "brick"),
    ],
    main: "red",
    icon: "house",
    group: "places",
    aliases: ["home", "cottage", "residence", "homenetwork", "apartment", "hut"],
  },
  building: {
    parts: [
      box([0, 0, 0], [1.4, 1.4, 2.3], "$main", { round: 0.06, edges: true, decals: [win("sides", [0.12, 0.08, 0.76, 0.76], [3, 5]), { face: "y+", rect: [0.36, 0.86, 0.28, 0.14], c: "wood", ol: 1 }] }),
      box([0, 0, 2.3], [1.15, 1.15, 0.16], "$main", { round: 0.04 }),
    ],
    main: "slate",
    icon: "building-2",
    group: "places",
    aliases: ["office", "company", "corporation", "headquarters", "hq", "business", "enterprise", "organization", "organisation"],
  },
  skyscraper: {
    parts: [
      box([0, 0, 0], [1.2, 1.2, 3.6], "$main", { round: 0.05, edges: true, decals: [win("sides", [0.12, 0.05, 0.76, 0.88], [3, 10], "glass", 0.4)] }),
      box([0, 0, 3.6], [0.8, 0.8, 0.3], "$main", { round: 0.04 }),
      rod([[0, 0, 3.9], [0, 0, 4.5]], "slate", 2.4),
    ],
    main: "blue",
    icon: "building",
    group: "places",
    aliases: ["highrise", "city", "downtown", "tallbuilding"],
  },
  bank: {
    parts: [
      box([0, 0, 0], [1.9, 1.5, 0.18], "paper", { edges: true }),
      box([0, 0, 0.18], [1.75, 1.35, 0.12], "paper", { edges: true }),
      box([-0.1, 0, 0.3], [1.1, 1.0, 0.86], "cream", { edges: true }),
      cyl([0.56, -0.48, 0.3], 0.09, 0.86, "white"),
      cyl([0.56, -0.16, 0.3], 0.09, 0.86, "white"),
      cyl([0.56, 0.16, 0.3], 0.09, 0.86, "white"),
      cyl([0.56, 0.48, 0.3], 0.09, 0.86, "white"),
      box([0.08, 0, 1.16], [1.6, 1.3, 0.14], "paper", { edges: true }),
      { k: "roof", at: [0.08, 0, 1.3], s: [1.6, 1.3, 0.48], c: "$main", axis: "x" },
    ],
    main: "yellow",
    icon: "landmark",
    group: "places",
    aliases: ["landmark", "government", "court", "museum", "university", "institution", "treasury", "federalreserve"],
  },
  store: {
    parts: [
      box([0, 0, 0], [1.5, 1.2, 1.0], "paper", { edges: true, decals: [{ face: "y+", rect: [0.1, 0.42, 0.45, 0.4], c: "glass", ol: 1 }, { face: "y+", rect: [0.64, 0.4, 0.24, 0.6], c: "wood", ol: 1 }, { face: "x+", rect: [0.15, 0.42, 0.7, 0.36], c: "glass", ol: 1 }] }),
      { k: "wedge", at: [0, 0.72, 0.62], s: [1.6, 0.3, 0.2], c: "$main", axis: "y" },
      box([0, 0, 1.0], [1.5, 1.2, 0.08], "$main"),
    ],
    main: "red",
    icon: "store",
    group: "places",
    aliases: ["shop", "ecommerce", "market", "retail", "shopfront", "marketplace", "amazon", "storefront", "seller"],
  },
  factory: {
    parts: [
      box([0, 0, 0], [1.9, 1.3, 0.7], "$main", { edges: true, decals: [win("x+", [0.15, 0.3, 0.7, 0.4], [3, 1])] }),
      { k: "wedge", at: [-0.62, 0, 0.7], s: [0.62, 1.3, 0.42], c: "$main", axis: "x" },
      { k: "wedge", at: [0, 0, 0.7], s: [0.62, 1.3, 0.42], c: "$main", axis: "x" },
      { k: "wedge", at: [0.62, 0, 0.7], s: [0.62, 1.3, 0.42], c: "$main", axis: "x" },
      cyl([0.62, -0.42, 0.7], 0.15, 1.05, "brick", { bevel: 0.02 }),
      { k: "sprite", at: [0.68, -0.42, 1.9], shape: "puff", s: [0.55, 0, 0], c: "white" },
    ],
    main: "steel",
    icon: "factory",
    group: "places",
    aliases: ["plant", "manufacturing", "production", "industry", "mill", "powerplant", "refinery"],
  },
  hospital: {
    parts: [
      box([0, 0, 0], [1.6, 1.3, 1.5], "white", { edges: true, decals: [win("sides", [0.12, 0.42, 0.76, 0.4], [3, 2]), { face: "y+", rect: [0.38, 0.84, 0.24, 0.16], c: "glass", ol: 1 }] }),
      box([0, 0, 1.5], [0.7, 0.2, 0.12], "red", { round: 0.03 }),
      box([0, 0, 1.5], [0.2, 0.7, 0.12], "red", { round: 0.03 }),
    ],
    icon: "hospital",
    group: "places",
    aliases: ["clinic", "health", "medical", "doctor", "healthcare", "pharmacy"],
  },
  school: {
    parts: [
      box([0, 0, 0], [1.8, 1.2, 0.95], "brick", { edges: true, decals: [win("x+", [0.12, 0.3, 0.76, 0.36], [3, 1]), win("y+", [0.1, 0.3, 0.8, 0.36], [2, 1]), { face: "y+", rect: [0.4, 0.62, 0.2, 0.38], c: "wood", ol: 1 }] }),
      { k: "roof", at: [0, 0, 0.95], s: [1.9, 1.3, 0.4], c: "slate", axis: "x" },
      rod([[0, 0, 1.3], [0, 0, 1.95]], "slate", 2.2),
      { k: "box", at: [0.0, 0.17, 1.66], s: [0.02, 0.34, 0.24], c: "$main" },
    ],
    main: "red",
    icon: "school",
    group: "places",
    aliases: ["classroom", "college", "academy", "education", "campus", "course", "lecture"],
  },
  castle: {
    parts: [
      box([0, 0, 0], [1.6, 1.6, 0.9], "$main", { edges: true, decals: [{ face: "y+", rect: [0.36, 0.45, 0.28, 0.55], c: "wood", ol: 1, round: 0.4 }] }),
      cyl([-0.75, -0.75, 0], 0.32, 1.35, "$main", { bevel: 0.02 }),
      { k: "cyl", at: [-0.75, -0.75, 1.35], r: 0.38, rt: 0, h: 0.5, c: "red" },
      cyl([0.75, -0.75, 0], 0.32, 1.35, "$main", { bevel: 0.02 }),
      { k: "cyl", at: [0.75, -0.75, 1.35], r: 0.38, rt: 0, h: 0.5, c: "red" },
      cyl([-0.75, 0.75, 0], 0.32, 1.35, "$main", { bevel: 0.02 }),
      { k: "cyl", at: [-0.75, 0.75, 1.35], r: 0.38, rt: 0, h: 0.5, c: "red" },
      cyl([0.75, 0.75, 0], 0.32, 1.35, "$main", { bevel: 0.02 }),
      { k: "cyl", at: [0.75, 0.75, 1.35], r: 0.38, rt: 0, h: 0.5, c: "red" },
    ],
    main: "gray",
    icon: "castle",
    group: "places",
    aliases: ["fortress", "fort", "kingdom", "citadel", "defenseindepth", "perimeter"],
  },
  lighthouse: {
    parts: [
      cyl([0, 0, 0], 0.62, 0.2, "slate", { bevel: 0.03 }),
      { k: "cyl", at: [0, 0, 0.2], r: 0.46, rt: 0.4, h: 0.5, c: "white" },
      { k: "cyl", at: [0, 0, 0.7], r: 0.4, rt: 0.34, h: 0.5, c: "$main" },
      { k: "cyl", at: [0, 0, 1.2], r: 0.34, rt: 0.28, h: 0.5, c: "white" },
      cyl([0, 0, 1.7], 0.36, 0.08, "charcoal"),
      cyl([0, 0, 1.78], 0.24, 0.36, "yellow"),
      { k: "dome", at: [0, 0, 2.14], r: 0.27, c: "$main" },
    ],
    main: "red",
    icon: "lamp",
    group: "places",
    aliases: ["beacon", "watchtower", "guide"],
  },
  windmill: {
    parts: [
      { k: "cyl", at: [0, 0, 0], r: 0.5, rt: 0.34, h: 1.5, c: "paper" },
      { k: "cyl", at: [0, 0, 1.5], r: 0.42, rt: 0, h: 0.5, c: "$main" },
      rod([[0.42, 0.42, 1.38], [0.42 + 0.0, 0.42, 2.25]], "wood", 4),
      rod([[0.42, 0.42, 1.38], [0.42, 0.42, 0.5]], "wood", 4),
      rod([[0.42, 0.42, 1.38], [0.98, -0.14, 1.38]], "wood", 4),
      rod([[0.42, 0.42, 1.38], [-0.14, 0.98, 1.38]], "wood", 4),
    ],
    main: "red",
    icon: "fan",
    group: "places",
    aliases: ["mill", "farm"],
  },
  windturbine: {
    parts: [
      { k: "cyl", at: [0, 0, 0], r: 0.14, rt: 0.08, h: 2.3, c: "white" },
      box([0, 0, 2.25], [0.5, 0.2, 0.2], "white", { round: 0.08 }),
      rod([[0.28, 0, 2.35], [0.28, 0, 3.2]], "white", 3.5),
      rod([[0.28, 0, 2.35], [0.28, -0.74, 1.93]], "white", 3.5),
      rod([[0.28, 0, 2.35], [0.28, 0.74, 1.93]], "white", 3.5),
    ],
    icon: "wind",
    group: "energy",
    aliases: ["turbine", "windpower", "renewable", "windenergy"],
  },
  solarpanel: {
    parts: [
      box([0, 0, 0], [0.18, 0.18, 0.62], "slate"),
      {
        k: "poly",
        verts: [[-0.72, -0.5, 0.98], [0.72, -0.5, 0.98], [0.72, 0.5, 0.46], [-0.72, 0.5, 0.46], [-0.72, -0.5, 0.92], [0.72, -0.5, 0.92], [0.72, 0.5, 0.4], [-0.72, 0.5, 0.4]],
        faces: [[0, 1, 2, 3], [4, 5, 6, 7], [0, 1, 5, 4], [1, 2, 6, 5], [2, 3, 7, 6], [3, 0, 4, 7]],
        c: "$main",
      },
      { k: "rod", pts: [[-0.24, -0.5, 0.99], [-0.24, 0.5, 0.47]], c: "sky", w: 1.3, noOutline: true, on: 1 },
      { k: "rod", pts: [[0.24, -0.5, 0.99], [0.24, 0.5, 0.47]], c: "sky", w: 1.3, noOutline: true, on: 1 },
      { k: "rod", pts: [[-0.72, 0, 0.73], [0.72, 0, 0.73]], c: "sky", w: 1.3, noOutline: true, on: 1 },
    ],
    main: "blue",
    icon: "sun",
    group: "energy",
    aliases: ["solar", "panel", "pv", "solarpower", "photovoltaic"],
  },
  tent: { parts: [{ k: "roof", at: [0, 0, 0], s: [1.3, 1.5, 1.0], c: "$main", axis: "y" }], main: "orange", icon: "tent", group: "places", aliases: ["camp", "camping", "basecamp", "shelter"] },

  // ---------- transport
  rocket: {
    parts: [
      cyl([0, 0, 0], 0.62, 0.12, "slate", { bevel: 0.03 }),
      { k: "sprite", at: [0, 0, 0.12], shape: "flame", s: [0.62, 0, 0], c: "fire" },
      fin(0),
      fin(1),
      fin(2),
      fin(3),
      cyl([0, 0, 0.55], 0.3, 1.2, "white"),
      { k: "cyl", at: [0, 0, 1.75], r: 0.3, rt: 0, h: 0.62, c: "$main" },
      sph([0.21, 0.21, 1.22], 0.1, "glass"),
    ],
    main: "red",
    icon: "rocket",
    group: "transport",
    aliases: ["launch", "spaceship", "spacecraft", "missile", "startup", "deploy", "deployment", "liftoff", "shipit"],
  },
  satellite: {
    parts: [
      box([0, 0, 0], [0.55, 0.55, 0.55], "gold", { round: 0.06, bevel: 0.03 }),
      box([0, -0.82, 0.18], [0.5, 0.95, 0.04], "$main", { decals: [{ face: "top", rect: [0.05, 0.05, 0.9, 0.9], grid: [2, 4], gap: 0.2, c: "sky" }] }),
      box([0, 0.82, 0.18], [0.5, 0.95, 0.04], "$main", { decals: [{ face: "top", rect: [0.05, 0.05, 0.9, 0.9], grid: [2, 4], gap: 0.2, c: "sky" }] }),
      { k: "cyl", at: [0, 0, 0.55], r: 0.08, rt: 0.26, h: 0.2, c: "white" },
    ],
    main: "blue",
    icon: "satellite",
    float: 1.1,
    group: "transport",
    aliases: ["orbit", "orbiter", "gps", "starlink", "spacestation"],
  },
  dish: {
    parts: [box([0, 0, 0], [0.5, 0.5, 0.22], "slate", { round: 0.06 }), cyl([0, 0, 0.22], 0.07, 0.4, "slate"), { k: "cyl", at: [0, 0, 0.6], r: 0.14, rt: 0.62, h: 0.3, c: "white" }, rod([[0, 0, 0.62], [0, 0, 1.12]], "slate", 2), sph([0, 0, 1.08], 0.06, "red")],
    icon: "satellite-dish",
    group: "network",
    aliases: ["satellitedish", "antennadish", "receiver", "radar", "groundstation"],
  },
  tower: {
    parts: [
      { k: "cyl", at: [0, 0, 0], r: 0.42, rt: 0.08, h: 2.4, c: "steel" },
      box([0, 0, 1.75], [0.36, 0.36, 0.3], "white", { round: 0.05 }),
      sph([0, 0, 2.36], 0.09, "red"),
      { k: "sprite", at: [0.55, 0, 1.9], shape: "wave", s: [0.5, 0, 0], c: "sky" },
    ],
    icon: "radio-tower",
    group: "network",
    aliases: ["celltower", "antenna", "radiotower", "basestation", "5g", "4g", "lte", "mast", "transmitter"],
  },
  car: {
    parts: [
      sph([0.5, 0.42, 0], 0.17, "charcoal"),
      sph([-0.5, 0.42, 0], 0.17, "charcoal"),
      sph([0.5, -0.42, 0], 0.17, "charcoal"),
      sph([-0.5, -0.42, 0], 0.17, "charcoal"),
      box([0, 0, 0.12], [1.55, 0.86, 0.36], "$main", { round: 0.16, bevel: 0.05, decals: [{ face: "x+", rect: [0.12, 0.25, 0.2, 0.3], c: "yellow", round: 0.3 }, { face: "x+", rect: [0.68, 0.25, 0.2, 0.3], c: "yellow", round: 0.3 }] }),
      box([-0.12, 0, 0.48], [0.86, 0.76, 0.34], "$main", { round: 0.14, bevel: 0.05, decals: [{ face: "sides", rect: [0.1, 0.1, 0.8, 0.62], c: "glass", round: 0.2 }] }),
    ],
    main: "red",
    icon: "car",
    group: "transport",
    aliases: ["vehicle", "taxi", "uber", "auto", "automobile", "driver"],
  },
  truck: {
    parts: [
      sph([0.62, 0.42, 0], 0.18, "charcoal"),
      sph([-0.62, 0.42, 0], 0.18, "charcoal"),
      sph([0.62, -0.42, 0], 0.18, "charcoal"),
      sph([-0.62, -0.42, 0], 0.18, "charcoal"),
      box([0.72, 0, 0.12], [0.6, 0.86, 0.72], "$main", { round: 0.12, bevel: 0.04, decals: [{ face: "x+", rect: [0.1, 0.1, 0.8, 0.4], c: "glass", round: 0.2 }, { face: "y+", rect: [0.15, 0.1, 0.7, 0.36], c: "glass", round: 0.2 }] }),
      box([-0.28, 0, 0.12], [1.3, 0.92, 0.95], "white", { round: 0.06, bevel: 0.03, decals: [{ face: "y+", rect: [0.12, 0.3, 0.76, 0.32], c: "$main", round: 0.3 }] }),
    ],
    main: "orange",
    icon: "truck",
    group: "transport",
    aliases: ["lorry", "delivery", "shipping", "logistics", "van", "courier", "fedex", "ups"],
  },
  bus: {
    parts: [
      sph([0.68, 0.42, 0], 0.17, "charcoal"),
      sph([-0.68, 0.42, 0], 0.17, "charcoal"),
      sph([0.68, -0.42, 0], 0.17, "charcoal"),
      sph([-0.68, -0.42, 0], 0.17, "charcoal"),
      box([0, 0, 0.12], [2.0, 0.92, 0.95], "$main", { round: 0.16, bevel: 0.05, decals: [win("y+", [0.06, 0.12, 0.88, 0.36], [4, 1], "glass", 0.2), { face: "x+", rect: [0.08, 0.12, 0.84, 0.4], c: "glass", round: 0.15 }] }),
    ],
    main: "yellow",
    icon: "bus",
    group: "transport",
    aliases: ["schoolbus", "coach", "transit", "shuttle"],
  },
  train: {
    parts: [
      box([0, 0, 0], [2.4, 0.5, 0.08], "slate"),
      box([0.3, 0, 0.08], [1.7, 0.82, 0.86], "$main", { round: 0.12, bevel: 0.05, decals: [win("y+", [0.08, 0.14, 0.84, 0.34], [3, 1], "glass", 0.2)] }),
      box([-0.82, 0, 0.08], [0.64, 0.82, 1.12], "$main", { round: 0.12, bevel: 0.05, decals: [{ face: "y+", rect: [0.15, 0.1, 0.7, 0.3], c: "glass", round: 0.2 }] }),
      cyl([0.92, 0, 0.94], 0.12, 0.28, "charcoal"),
    ],
    main: "green",
    icon: "train-front",
    group: "transport",
    aliases: ["locomotive", "railway", "metro", "subway", "tram"],
  },
  plane: {
    parts: [
      box([0, 0, 0], [1.9, 0.42, 0.42], "white", { round: 0.2, bevel: 0.08, decals: [{ face: "y+", rect: [0.14, 0.25, 0.66, 0.25], grid: [6, 1], gap: 0.45, c: "glass", circ: true }] }),
      box([0.08, 0.69, 0.2], [0.56, 0.96, 0.07], "$main", { round: 0.16 }),
      box([0.08, -0.69, 0.2], [0.56, 0.96, 0.07], "$main", { round: 0.16 }),
      box([-0.8, 0, 0.42], [0.36, 0.07, 0.46], "$main", { round: 0.06 }),
      box([-0.8, 0.37, 0.24], [0.3, 0.32, 0.05], "$main", { round: 0.08 }),
      box([-0.8, -0.37, 0.24], [0.3, 0.32, 0.05], "$main", { round: 0.08 }),
    ],
    main: "blue",
    icon: "plane",
    float: 1.0,
    group: "transport",
    aliases: ["airplane", "aeroplane", "jet", "flight", "aircraft", "airline"],
  },
  boat: {
    parts: [
      box([0, 0, 0], [1.8, 0.8, 0.34], "$main", { round: 0.36, bevel: 0.04 }),
      box([-0.3, 0, 0.34], [0.7, 0.56, 0.4], "white", { round: 0.06, decals: [win("y+", [0.1, 0.2, 0.8, 0.4], [2, 1])] }),
      cyl([-0.36, 0, 0.74], 0.1, 0.32, "red"),
    ],
    main: "blue",
    icon: "ship",
    group: "transport",
    aliases: ["ship", "ferry", "vessel", "cargo", "cargoship", "containership", "yacht"],
  },
  drone: {
    parts: [
      rod([[-0.5, -0.5, 0.2], [0.5, 0.5, 0.2]], "slate", 3),
      rod([[0.5, -0.5, 0.2], [-0.5, 0.5, 0.2]], "slate", 3),
      cyl([-0.5, -0.5, 0.2], 0.28, 0.04, "glass", { op: 0.85 }),
      cyl([0.5, -0.5, 0.2], 0.28, 0.04, "glass", { op: 0.85 }),
      box([0, 0, 0.08], [0.5, 0.5, 0.26], "$main", { round: 0.12, bevel: 0.04 }),
      cyl([0.5, 0.5, 0.2], 0.28, 0.04, "glass", { op: 0.85 }),
      cyl([-0.5, 0.5, 0.2], 0.28, 0.04, "glass", { op: 0.85 }),
    ],
    main: "white",
    icon: "plane",
    float: 0.9,
    group: "transport",
    aliases: ["quadcopter", "uav"],
  },
  container: {
    parts: [box([0, 0, 0], [2.0, 0.85, 0.85], "$main", { round: 0.03, edges: true, decals: [{ face: "sides", rect: [0.04, 0.08, 0.92, 0.84], grid: [9, 1], gap: 0.45, c: "$main", ol: 0.8 }] })],
    main: "blue",
    icon: "container",
    group: "transport",
    aliases: ["docker", "shippingcontainer", "dockercontainer", "image", "dockerimage"],
  },
  box: {
    parts: [box([0, 0, 0], [1.0, 0.9, 0.75], "wood", { round: 0.04, bevel: 0.02, edges: true, decals: [{ face: "top", rect: [0.42, 0, 0.16, 1], c: "sand" }, { face: "y+", rect: [0.42, 0, 0.16, 0.3], c: "sand" }, { face: "x+", rect: [0.15, 0.4, 0.4, 0.3], c: "paper", ol: 1 }] })],
    icon: "package",
    group: "things",
    aliases: ["package", "parcel", "cardboard", "order", "shipment", "dependency", "library", "bundle", "npmpackage", "delivery box"],
  },
  crate: { parts: [box([0, 0, 0], [1.0, 1.0, 0.85], "wood", { edges: true, decals: [{ face: "sides", rect: [0.04, 0.04, 0.92, 0.92], grid: [1, 4], gap: 0.18, c: "wood", ol: 0.9 }, { face: "top", rect: [0.04, 0.04, 0.92, 0.92], grid: [4, 1], gap: 0.18, c: "wood", ol: 0.9 }] })], icon: "box", group: "things", aliases: ["woodenbox", "cargo", "goods", "inventory"] },
  cart: {
    parts: [
      sph([0.35, 0.3, 0], 0.09, "charcoal"),
      sph([-0.35, 0.3, 0], 0.09, "charcoal"),
      sph([0.35, -0.3, 0], 0.09, "charcoal"),
      sph([-0.35, -0.3, 0], 0.09, "charcoal"),
      box([0, 0, 0.16], [1.0, 0.75, 0.55], "$main", { round: 0.05, decals: [{ face: "sides", rect: [0.06, 0.08, 0.88, 0.84], grid: [5, 3], gap: 0.4, c: "white" }] }),
      rod([[-0.5, 0, 0.7], [-0.75, 0, 0.98]], "slate", 3),
    ],
    main: "steel",
    icon: "shopping-cart",
    group: "things",
    aliases: ["shoppingcart", "basket", "trolley", "checkoutcart"],
  },

  // ---------- money
  coin: { parts: coins, main: "gold", icon: "coins", count: 4, group: "money", aliases: ["coins", "money", "cash", "currency", "payment", "price", "cost", "bitcoin", "crypto", "dollar", "budget", "revenue", "fee"] },
  card: {
    parts: [box([0, 0, 0], [1.3, 0.85, 0.07], "$main", { round: 0.1, decals: [{ face: "top", rect: [0.12, 0.2, 0.2, 0.26], c: "gold", round: 0.2 }, { face: "top", rect: [0.6, 0.15, 0.3, 0.7], grid: [1, 3], gap: 0.5, c: "white" }] })],
    main: "blue",
    icon: "credit-card",
    group: "money",
    aliases: ["creditcard", "debitcard", "visa", "mastercard", "paymentcard", "ticket", "badge", "idcard"],
  },
  wallet: { parts: [box([0, 0, 0], [1.1, 0.4, 0.8], "$main", { round: 0.14, bevel: 0.05, decals: [{ face: "x+", rect: [0.6, 0.35, 0.3, 0.3], c: "gold", round: 0.4 }] })], main: "brown", icon: "wallet", group: "money", aliases: ["purse", "account", "balance", "funds"] },
  chest: {
    parts: [box([0, 0, 0], [1.2, 0.85, 0.55], "wood", { round: 0.04, edges: true, decals: [{ face: "sides", rect: [0.1, 0, 0.08, 1], c: "gold" }, { face: "sides", rect: [0.82, 0, 0.08, 1], c: "gold" }, { face: "x+", rect: [0.44, 0.0, 0.12, 0.3], c: "gold", ol: 1 }] }), { k: "roof", at: [0, 0, 0.55], s: [1.2, 0.85, 0.28], c: "wood", axis: "x" }],
    icon: "gem",
    group: "money",
    aliases: ["treasure", "treasurechest", "reward", "loot", "prize"],
  },
  trophy: {
    parts: [box([0, 0, 0], [0.62, 0.62, 0.22], "wood", { round: 0.05, bevel: 0.03 }), cyl([0, 0, 0.22], 0.08, 0.28, "gold"), { k: "cyl", at: [0, 0, 0.5], r: 0.16, rt: 0.44, h: 0.52, c: "gold" }],
    icon: "trophy",
    group: "money",
    aliases: ["award", "winner", "cup", "achievement", "goal", "success", "win"],
  },

  // ---------- nature & science
  tree: { parts: tree([0, 0, 0], 1.2), icon: "tree-deciduous", group: "nature", aliases: ["oak", "plant", "forest", "park", "garden", "nature"] },
  pine: { parts: pine([0, 0, 0], 1.25), icon: "tree-pine", group: "nature", aliases: ["pinetree", "christmastree", "fir", "conifer", "spruce"] },
  bush: { parts: [sph([-0.22, 0.05, 0], 0.3, "leaf"), sph([0.24, -0.04, 0], 0.32, "leaf"), sph([0.02, 0.2, 0], 0.28, "pine")], icon: "leaf", group: "nature", aliases: ["shrub", "hedge", "leaves"] },
  mountain: {
    parts: [
      { k: "pyr", at: [0, 0, 0], s: [2.1, 1.9, 1.7], c: "$main" },
      { k: "pyr", at: [0, 0, 1.17], s: [0.66, 0.6, 0.54], c: "white" },
    ],
    main: "slate",
    icon: "mountain-snow",
    group: "nature",
    aliases: ["peak", "hill", "summit", "everest", "climb", "challenge"],
  },
  volcano: {
    parts: [{ k: "cyl", at: [0, 0, 0], r: 1.0, rt: 0.3, h: 1.1, c: "brown" }, cyl([0, 0, 1.1], 0.3, 0.02, "fire"), { k: "sprite", at: [0.05, 0, 1.2], shape: "puff", s: [0.6, 0, 0], c: "gray" }],
    icon: "flame",
    group: "nature",
    aliases: ["eruption", "lava", "disaster"],
  },
  rock: { parts: [{ k: "dome", at: [0, 0, 0], r: 0.5, c: "gray" }], icon: "mountain", group: "nature", aliases: ["stone", "boulder", "pebble"] },
  pond: { parts: [box([0, 0, 0], [1.8, 1.4, 0.08], "$main", { round: 0.6 })], main: "water", icon: "waves", group: "nature", aliases: ["lake", "water", "pool", "ocean", "sea", "river", "datapool"] },
  cloud: {
    parts: [sph([-0.42, 0.1, 0], 0.36, "white"), sph([0.38, -0.05, 0], 0.4, "white"), sph([0.02, -0.18, 0.14], 0.5, "white"), sph([0.05, 0.28, -0.04], 0.36, "white")],
    icon: "cloud",
    float: 0.75,
    group: "nature",
    aliases: ["internet", "aws", "azure", "gcp", "cloudprovider", "public cloud", "sky", "weather", "thecloud"],
  },
  globe: { parts: [box([0, 0, 0], [0.6, 0.6, 0.12], "wood", { round: 0.1 }), cyl([0, 0, 0.12], 0.05, 0.18, "slate"), sph([0, 0, 0.26], 0.55, "$main")], main: "water", icon: "earth", face: "icon", faceZ: 0.62, group: "nature", aliases: ["earth", "world", "planetearth", "global", "worldwide", "www", "internetglobe"] },
  planet: {
    parts: [sph([0, 0, 0], 0.55, "$main"), { k: "ring", at: [0, 0, 0.55], r: 0.98, c: "$alt", w: 4.5, tilt: 24 }],
    main: "orange",
    alt: "yellow",
    icon: "orbit",
    float: 0.7,
    group: "space",
    aliases: ["saturn", "jupiter", "mars", "space", "universe", "galaxy", "solarsystem"],
  },
  moon: { parts: [sph([0, 0, 0], 0.5, "gray")], icon: "moon", float: 0.8, group: "space", aliases: ["night", "lunar"] },
  sun: { parts: [sph([0, 0, 0], 0.62, "gold"), { k: "ring", at: [0, 0, 0.62], r: 0.98, c: "gold", w: 2.4, dash: true }], icon: "sun", float: 0.7, group: "space", aliases: ["sunlight", "day", "star", "solar"] },
  atom: {
    parts: [
      sph([0, 0, 0.47], 0.22, "red"),
      { k: "ring", at: [0, 0, 0.69], r: 0.74, c: "blue", w: 2.2, tilt: 68, spin: 0 },
      { k: "ring", at: [0, 0, 0.69], r: 0.74, c: "blue", w: 2.2, tilt: 68, spin: 60 },
      { k: "ring", at: [0, 0, 0.69], r: 0.74, c: "blue", w: 2.2, tilt: 68, spin: 120 },
      sph(lift(ringPoint(0.74, 68, 0, 0.9, [0, 0, 0.69]), -0.07), 0.07, "blue"),
      sph(lift(ringPoint(0.74, 68, 60, 3.4, [0, 0, 0.69]), -0.07), 0.07, "blue"),
      sph(lift(ringPoint(0.74, 68, 120, 5.3, [0, 0, 0.69]), -0.07), 0.07, "blue"),
    ],
    icon: "atom",
    group: "space",
    aliases: ["nucleus", "electron", "physics", "chemistry", "particle", "molecule", "quantum"],
  },
  flask: { parts: [{ k: "cyl", at: [0, 0, 0], r: 0.48, rt: 0.16, h: 0.75, c: "$main" }, cyl([0, 0, 0.75], 0.16, 0.36, "glass"), cyl([0, 0, 1.11], 0.2, 0.06, "glass")], main: "green", icon: "flask-conical", group: "space", aliases: ["beaker", "lab", "experiment", "science", "chemistrylab", "potion", "test", "testing"] },
  magnet: {
    parts: [box([-0.28, 0, 0], [0.24, 0.4, 0.28], "steel"), box([0.28, 0, 0], [0.24, 0.4, 0.28], "steel"), box([-0.28, 0, 0.28], [0.24, 0.4, 0.5], "$main"), box([0.28, 0, 0.28], [0.24, 0.4, 0.5], "$main"), box([0, 0, 0.78], [0.8, 0.4, 0.24], "$main", { round: 0.1 })],
    main: "red",
    icon: "magnet",
    group: "space",
    aliases: ["attraction", "magnetic", "pull"],
  },

  // ---------- everyday things
  clock: { parts: [cyl([0, 0, 0], 0.6, 0.22, "$main", { bevel: 0.05 }), cyl([0, 0, 0.22], 0.48, 0.02, "paper"), rod([[0, 0, 0.26], [0, -0.32, 0.26]], undefined, 2.6), rod([[0, 0, 0.26], [0.22, 0.05, 0.26]], undefined, 2.6)], main: "orange", icon: "clock", group: "things", aliases: ["time", "timeout", "latency", "deadline", "watch", "stopwatch", "ttl", "duration", "delay"] },
  hourglass: {
    parts: [box([0, 0, 0], [0.7, 0.7, 0.1], "wood", { round: 0.08 }), { k: "cyl", at: [0, 0, 0.1], r: 0.3, rt: 0.05, h: 0.45, c: "glass", op: 0.95 }, { k: "cyl", at: [0, 0, 0.55], r: 0.05, rt: 0.3, h: 0.45, c: "glass", op: 0.95 }, box([0, 0, 1.0], [0.7, 0.7, 0.1], "wood", { round: 0.08 })],
    icon: "hourglass",
    group: "things",
    aliases: ["waiting", "wait", "loading", "pending", "sand"],
  },
  calendar: { parts: [box([0, 0, 0], [0.16, 1.1, 1.1], "paper", { round: 0.04, decals: [{ face: "x+", rect: [0, 0, 1, 0.22], c: "$main" }, { face: "x+", rect: [0.1, 0.32, 0.8, 0.6], grid: [4, 3], gap: 0.3, c: "gray" }] })], main: "red", icon: "calendar", group: "things", aliases: ["date", "schedule", "day", "event", "plan", "agenda"] },
  bell: { parts: [{ k: "cyl", at: [0, 0, 0.12], r: 0.55, rt: 0.28, h: 0.62, c: "$main" }, { k: "dome", at: [0, 0, 0.74], r: 0.28, c: "$main" }, sph([0, 0, 0], 0.11, "brown")], main: "gold", icon: "bell", group: "things", aliases: ["alarm", "ring", "notificationbell", "reminder"] },
  mail: {
    parts: [
      box([0, 0, 0], [1.3, 0.9, 0.14], "paper", {
        round: 0.05,
        decals: [
          { face: "top", pts: [[0, 0], [1, 0], [0.5, 0.58]], c: "$main", ol: 1.1 },
          { face: "top", pts: [[0, 1], [0.5, 0.5], [1, 1]], ol: 0.9 },
        ],
      }),
    ],
    main: "rose",
    icon: "mail",
    group: "things",
    aliases: ["envelope", "letter", "emailmessage", "inboxmessage", "dm", "post"],
  },
  book: { parts: books, count: 3, icon: "book-open", group: "things", aliases: ["books", "docs", "documentation", "manual", "guide", "knowledge", "wiki", "reading", "study", "notes"] },
  cup: {
    parts: [cyl([0, 0, 0], 0.36, 0.56, "$main", { top: "brown", bevel: 0.03 }), rod([[0.27, -0.27, 0.46], [0.44, -0.44, 0.42], [0.44, -0.44, 0.2], [0.27, -0.27, 0.14]], "$main", 3.5)],
    main: "white",
    icon: "coffee",
    group: "things",
    aliases: ["coffee", "mug", "tea", "break", "java"],
  },
  plant: { parts: [{ k: "cyl", at: [0, 0, 0], r: 0.3, rt: 0.4, h: 0.5, c: "brick" }, sph([0, 0, 0.4], 0.36, "leaf"), sph([0.18, -0.1, 0.62], 0.22, "grass")], icon: "sprout", group: "nature", aliases: ["pottedplant", "growth", "sprout", "seed", "grow"] },
  gear: {
    parts: (() => {
      const p: PartSpec[] = [];
      for (let i = 0; i < 8; i++) {
        const a = (i / 8) * Math.PI * 2;
        p.push(box([Math.cos(a) * 0.56, Math.sin(a) * 0.56, 0], [0.2, 0.2, 0.26], "$main", { round: 0.04 }));
      }
      p.push(cyl([0, 0, 0], 0.55, 0.26, "$main", { bevel: 0.04 }), cyl([0, 0, 0.26], 0.18, 0.02, "charcoal"));
      return p;
    })(),
    main: "steel",
    icon: "cog",
    group: "things",
    aliases: ["cog", "settings", "config", "configuration", "engine", "mechanism", "process", "machinery"],
  },
  lamp: { parts: [cyl([0, 0, 0], 0.3, 0.06, "charcoal"), rod([[0, 0, 0.06], [0, 0, 1.7]], "charcoal", 3.2), box([0, 0, 1.68], [0.3, 0.3, 0.22], "yellow", { round: 0.06 })], icon: "lamp", group: "things", aliases: ["lamppost", "streetlight", "streetlamp", "lantern"] },
  traffic: {
    parts: [rod([[0, 0, 0], [0, 0, 0.6]], "charcoal", 3.2), box([0, 0, 0.6], [0.36, 0.36, 1.0], "charcoal", { round: 0.08, decals: [{ face: "front", rect: [0.2, 0.08, 0.6, 0.84], grid: [1, 3], gap: 0.25, circ: true, c: "red" }, { face: "front", rect: [0.2, 0.36, 0.6, 0.28], circ: true, c: "yellow" }, { face: "front", rect: [0.2, 0.64, 0.6, 0.28], circ: true, c: "green" }] })],
    icon: "traffic-cone",
    group: "things",
    aliases: ["trafficlight", "stoplight", "signal", "status", "state", "statemachine"],
  },
  cone: { parts: [box([0, 0, 0], [0.72, 0.72, 0.08], "orange", { round: 0.1 }), { k: "cyl", at: [0, 0, 0.08], r: 0.28, rt: 0.2, h: 0.32, c: "orange" }, { k: "cyl", at: [0, 0, 0.4], r: 0.2, rt: 0.13, h: 0.22, c: "white" }, { k: "cyl", at: [0, 0, 0.62], r: 0.13, rt: 0.02, h: 0.32, c: "orange" }], icon: "traffic-cone", group: "things", aliases: ["trafficcone", "warning", "construction", "caution", "underconstruction", "wip"] },
  sign: { parts: [rod([[0, 0, 0], [0, 0, 1.3]], "wood", 4), box([0, 0, 0.85], [0.1, 1.1, 0.42], "$main", { round: 0.05, decals: [{ face: "x+", rect: [0.1, 0.35, 0.8, 0.3], c: "white" }] })], main: "green", icon: "signpost", group: "things", aliases: ["signpost", "direction", "route", "routing", "redirect", "billboard"] },
  flag: { parts: [cyl([0, 0, 0], 0.22, 0.08, "slate"), rod([[0, 0, 0.08], [0, 0, 1.6]], "slate", 3), box([0, 0.36, 1.22], [0.03, 0.66, 0.4], "$main")], main: "red", icon: "flag", group: "things", aliases: ["milestone", "finish", "target", "checkpoint", "goalflag", "release"] },
  pin: { parts: [{ k: "sprite", at: [0, 0, 0], shape: "pin", s: [0.85, 0, 0], c: "$main" }], main: "red", icon: "map-pin", group: "things", aliases: ["location", "marker", "place", "address", "geo", "map", "gpslocation"] },
  desk: { parts: [box([0.6, 0.4, 0], [0.1, 0.1, 0.6], "wood"), box([-0.6, 0.4, 0], [0.1, 0.1, 0.6], "wood"), box([0.6, -0.4, 0], [0.1, 0.1, 0.6], "wood"), box([-0.6, -0.4, 0], [0.1, 0.1, 0.6], "wood"), box([0, 0, 0.6], [1.4, 1.0, 0.1], "wood", { round: 0.05 })], icon: "lamp-desk", group: "things", aliases: ["workbench", "workspace", "diningtable"] },
  sofa: { parts: [box([0, 0, 0], [1.6, 0.8, 0.36], "$main", { round: 0.12, bevel: 0.05 }), box([0, -0.29, 0.36], [1.6, 0.22, 0.42], "$main", { round: 0.1, bevel: 0.05 }), box([-0.7, 0.11, 0.36], [0.2, 0.58, 0.24], "$main", { round: 0.08, bevel: 0.04 }), box([0.7, 0.11, 0.36], [0.2, 0.58, 0.24], "$main", { round: 0.08, bevel: 0.04 })], main: "teal", icon: "sofa", group: "things", aliases: ["couch", "livingroom", "cozy", "relax", "comfort"] },
  bed: { parts: [box([0, 0, 0], [1.9, 1.2, 0.32], "wood", { round: 0.05 }), box([0.1, 0, 0.32], [1.6, 1.12, 0.14], "white", { round: 0.08 }), box([-0.62, 0, 0.46], [0.36, 0.8, 0.14], "paper", { round: 0.07 }), box([0.25, 0, 0.46], [1.0, 1.14, 0.06], "$main", { round: 0.05 }), box([-0.98, 0, 0], [0.1, 1.2, 0.85], "wood", { round: 0.04 })], main: "blue", icon: "bed", group: "things", aliases: ["sleep", "rest", "idle", "dormant", "hibernate"] },
  campfire: { parts: [{ k: "rod", pts: [[-0.36, -0.2, 0.08], [0.36, 0.2, 0.08]], c: "wood", w: 7 }, { k: "rod", pts: [[-0.36, 0.2, 0.08], [0.36, -0.2, 0.08]], c: "wood", w: 7 }, { k: "sprite", at: [0, 0, 0.06], shape: "flame", s: [0.6, 0, 0], c: "fire" }], icon: "flame-kindling", group: "things", aliases: ["fire", "flame", "hot", "burn", "heat", "bonfire"] },
  heart: { parts: [{ k: "sprite", at: [0, 0, 0.2], shape: "heart", s: [0.8, 0, 0], c: "$main" }], main: "red", icon: "heart", float: 0.2, group: "things", aliases: ["love", "like", "health", "favourite", "favorite", "care", "wellbeing"] },
  star: { parts: [{ k: "sprite", at: [0, 0, 0.2], shape: "star", s: [0.85, 0, 0], c: "$main" }], main: "gold", icon: "star", float: 0.2, group: "things", aliases: ["rating", "highlight", "bookmark", "important", "key point", "keypoint"] },
  bolt: { parts: [{ k: "sprite", at: [0, 0, 0.2], shape: "bolt", s: [0.85, 0, 0], c: "$main" }], main: "yellow", icon: "zap", float: 0.2, group: "things", aliases: ["lightning", "electricity", "fast", "speed", "instant", "quick", "spark"] },
  check: { parts: [cyl([0, 0, 0], 0.48, 0.16, "$main", { bevel: 0.04 }), { k: "sprite", at: [0, 0, 0.18], shape: "check", s: [0.55, 0, 0], c: "white" }], main: "green", icon: "circle-check", group: "things", aliases: ["ok", "yes", "valid", "approved", "pass", "passed", "done", "correct", "allowed", "success!"] },
  cross: { parts: [cyl([0, 0, 0], 0.48, 0.16, "$main", { bevel: 0.04 }), { k: "sprite", at: [0, 0, 0.18], shape: "cross", s: [0.52, 0, 0], c: "white" }], main: "red", icon: "circle-x", group: "things", aliases: ["no", "invalid", "rejected", "denied", "blocked", "fail", "error", "wrong", "forbidden"] },
  warning: { parts: [{ k: "pyr", at: [0, 0, 0], s: [0.9, 0.9, 0.9], c: "$main" }, { k: "sprite", at: [0.05, 0.05, 0.25], shape: "bang", s: [0.32, 0, 0], c: "charcoal" }], main: "yellow", icon: "triangle-alert", group: "things", aliases: ["alertsign", "danger", "risk", "attention", "careful", "hazard"] },
  idea: { parts: [cyl([0, 0, 0], 0.17, 0.26, "steel", { bevel: 0.03 }), sph([0, 0, 0.18], 0.38, "yellow"), { k: "sprite", at: [0.5, 0, 0.95], shape: "sparkle", s: [0.3, 0, 0], c: "gold" }], icon: "lightbulb", group: "ideas", aliases: ["eureka", "solution", "answer", "tip", "hint", "aha"] },
  brain: { parts: [sph([-0.2, 0.05, 0], 0.36, "$main"), sph([0.22, -0.05, 0.02], 0.38, "$main"), sph([0.02, 0.24, 0.12], 0.3, "$main"), sph([0, -0.22, 0.2], 0.3, "$main")], main: "pink", icon: "brain", group: "ideas", aliases: ["mind", "memory", "thinking", "neuron", "intelligence", "learning", "think"] },
  puzzle: { parts: [box([0, 0, 0], [0.9, 0.9, 0.22], "$main", { round: 0.08, bevel: 0.04 }), cyl([0.45, 0, 0], 0.17, 0.22, "$main"), cyl([0, -0.45, 0], 0.17, 0.22, "$main")], main: "violet", icon: "puzzle", group: "ideas", aliases: ["plugin", "extension", "integration", "piece", "addon", "missingpiece"] },
  target: { parts: [cyl([0, 0, 0], 0.7, 0.1, "white", { bevel: 0.02 }), cyl([0, 0, 0.1], 0.5, 0.04, "$main"), cyl([0, 0, 0.14], 0.32, 0.04, "white"), cyl([0, 0, 0.18], 0.14, 0.04, "$main")], main: "red", icon: "target", group: "ideas", aliases: ["aim", "objective", "bullseye", "focus", "precision", "accuracy"] },
  chart: { parts: [box([0, 0, 0], [1.6, 1.0, 0.1], "paper", { round: 0.08 }), box([-0.5, 0, 0.1], [0.3, 0.3, 0.4], "$main", { round: 0.04 }), box([0, 0, 0.1], [0.3, 0.3, 0.75], "$alt", { round: 0.04 }), box([0.5, 0, 0.1], [0.3, 0.3, 1.1], "$main", { round: 0.04 })], main: "blue", alt: "violet", icon: "chart-column", group: "ideas", aliases: ["barchart", "graph", "stats", "statistics", "growth", "kpi", "data", "analyticschart", "performance"] },
  scale: { parts: [box([0, 0, 0], [0.8, 0.5, 0.12], "wood", { round: 0.06 }), rod([[0, 0, 0.12], [0, 0, 1.1]], "gold", 3.5), rod([[-0.7, 0, 1.05], [0.7, 0, 1.05]], "gold", 3.5), cyl([-0.7, 0, 0.62], 0.28, 0.06, "gold"), cyl([0.7, 0, 0.62], 0.28, 0.06, "gold"), rod([[-0.7, 0, 1.05], [-0.7, 0, 0.68]], undefined, 1.2), rod([[0.7, 0, 1.05], [0.7, 0, 0.68]], undefined, 1.2)], icon: "scale", group: "ideas", aliases: ["balance", "law", "justice", "tradeoff", "trade-off", "compare", "fairness", "weigh"] },
};

// names that are plain shapes for building anything else
LIBRARY.cylinder = { parts: [cyl([0, 0, 0], 0.6, 1.0, "$main", { bevel: 0.08 })], main: "blue", group: "shapes", aliases: ["tank", "drum", "barrel", "silo", "pillar", "column"] };
LIBRARY.ball = { parts: [sph([0, 0, 0], 0.5, "$main")], main: "orange", group: "shapes", aliases: ["sphere", "orb", "bubble", "dot", "circle"] };
LIBRARY.pyramid = { parts: [{ k: "pyr", at: [0, 0, 0], s: [1.4, 1.4, 1.2], c: "$main" }], main: "yellow", group: "shapes", aliases: ["triangle", "hierarchy", "maslow"] };
LIBRARY.platform = { parts: [box([0, 0, 0], [2.2, 1.8, 0.22], "$main", { round: 0.45, bevel: 0.06 })], main: "cream", stackGap: 0, group: "shapes", aliases: ["pad", "base", "ground", "stage", "area", "region"] };
LIBRARY.arrowblock = {
  parts: [
    box([-0.3, 0, 0], [1.2, 0.5, 0.3], "$main", { round: 0.08, bevel: 0.05 }),
    { k: "poly", verts: [[0.3, -0.5, 0], [0.3, 0.5, 0], [1.0, 0, 0], [0.3, -0.5, 0.3], [0.3, 0.5, 0.3], [1.0, 0, 0.3]], faces: [[0, 1, 2], [3, 4, 5], [0, 1, 4, 3], [1, 2, 5, 4], [2, 0, 3, 5]], c: "$main" },
  ],
  main: "green",
  group: "shapes",
  aliases: ["arrow3d", "direction3d", "next", "forward"],
};
LIBRARY.servers = { parts: servers, icon: "server", count: 3, group: "hardware", aliases: ["serverfleet", "fleet", "nodes", "replicas", "instances", "cluster3", "workers"] };


// ---------------------------------------------------------------- lookup

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "");
let index: Map<string, string> | null = null;
const custom = new Set<string>();
/** Bumped whenever the library changes, so cached shapes and layouts are rebuilt. */
export let libVersion = 0;
function buildIndex() {
  index = new Map();
  // names first, then your own aliases, then the built-in aliases
  for (const name of Object.keys(LIBRARY)) index.set(norm(name), name);
  for (const name of custom) for (const a of LIBRARY[name]?.aliases ?? []) if (!index.has(norm(a))) index.set(norm(a), name);
  for (const [name, def] of Object.entries(LIBRARY)) {
    if (custom.has(name)) continue;
    for (const a of def.aliases ?? []) if (!index.has(norm(a))) index.set(norm(a), name);
  }
}

/** Add or replace objects (your own, from ~/Maven/objects). */
export function register(defs: Record<string, ObjDef>) {
  for (const [name, def] of Object.entries(defs)) {
    const key = norm(name);
    if (!key) continue;
    LIBRARY[key] = def;
    custom.add(key);
  }
  index = null;
  libVersion++;
}

/** The library name for whatever a lesson called it, or null. */
export function lookup(name: string | undefined): string | null {
  if (!name) return null;
  if (!index) buildIndex();
  const k = norm(name);
  if (!k) return null;
  const hit = index!.get(k) ?? index!.get(k.replace(/s$/, "")) ?? index!.get(k.replace(/es$/, ""));
  if (hit) return hit;
  // "web server", "postgres db", "redis cache": try the last word, then the first
  const words = name.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  for (const w of [...words].reverse()) {
    const h = index!.get(norm(w)) ?? index!.get(norm(w).replace(/s$/, ""));
    if (h) return h;
  }
  return null;
}

/** Catalogue for the prompt and the objects README: names grouped by section. */
export function catalogue(): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const [name, def] of Object.entries(LIBRARY)) {
    const g = def.group ?? "other";
    (out[g] ??= []).push(name);
  }
  return out;
}
