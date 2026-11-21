// Tests for the board's teaching pace, its 3D-object icons and its shapes
// (runs in Node, no DOM):
//   esbuild src/dev/board.test.ts --bundle --platform=node --format=esm --outfile=/tmp/board-test.mjs && node /tmp/board-test.mjs [count]
// * pace: parts appear when the speech names them, in that order, never
//   closer than the minimum gap, a stacked part after its base; thousands of
//   random scenes and sentences keep those promises.
// * still objects: every library object draws as a finite, non-empty icon of
//   the asked size; everyday names resolve; unknown words give nothing.
// * shapes: every shape at every size has a clean outline (no NaN).

import { mentionAt, paceReveal, speechMs, type PaceNode } from "../board/iso/pace";
import { LIBRARY } from "../board/iso/library";
import { stillObject } from "../board/iso/still";
import { SHAPES, shapeArt } from "../board/shapes";

const proc = (globalThis as unknown as { process: { argv: string[]; exit: (c: number) => never } }).process;
const N = Number(proc.argv[2] ?? 3000);
const fails: string[] = [];
const fail = (what: string) => {
  if (fails.length < 60) fails.push(what);
};
const check = (ok: boolean, what: string) => {
  if (!ok) fail(what);
};

// a tiny seeded random, so a failure can be replayed
function rng(seed: number) {
  let s = seed >>> 0 || 1;
  return () => {
    s ^= s << 13;
    s >>>= 0;
    s ^= s >>> 17;
    s ^= s << 5;
    s >>>= 0;
    return s / 4294967296;
  };
}

const node = (id: string, label: string, obj = "", seq = 0, on?: string): PaceNode => ({ id, label, word: obj, obj, seq, on });

// ---------------------------------------------------------------- pace: fixed cases

{
  const say = "First your browser asks the DNS resolver, then the web server, and the server asks its database.";
  const nodes = [node("db", "database", "database", 0), node("you", "your browser", "laptop", 1), node("dns", "DNS", "dns", 2), node("web", "Web Server", "server", 3)];
  const t = paceReveal(nodes, say, 1, 520);
  const order = [...t.entries()].sort((a, b) => a[1] - b[1]).map(([id]) => id);
  check(order.join(",") === "you,dns,web,db", `named parts appear in spoken order, got ${order}`);
  check(mentionAt(say, nodes[1]) < mentionAt(say, nodes[2]), "browser is named before DNS");
  // filler words inside a longer label name nothing; a whole short label ("you") does
  check(mentionAt("the cat sat on it", node("x", "the server box", "")) === -1, "a stop word inside a label names nothing");
  check(mentionAt("it starts with you, typing", node("you", "you", "laptop")) > 0, "a short whole label is named");
  check(mentionAt("it starts with your laptop", node("you", "you", "")) === -1, "'your' is not 'you'");
  check(mentionAt("we have dbs here", node("db", "db", "db")) === -1, "a word inside another word doesn't count");
  check(mentionAt("Redis, then Postgres.", node("pg", "Postgres", "database")) > mentionAt("Redis, then Postgres.", node("r", "Redis", "cache")), "punctuation around a name");
  check(mentionAt("", node("a", "anything", "")) === -1, "empty speech");
  check(mentionAt("n1 and n2", node("n1", "", "")) === -1, "made-up ids like n1 are not words");
}
{
  // two databases: "the database" means the one already there, not the new users table
  const say = "The database answers first. Later, the users table trusts it too.";
  const users = node("users", "users table", "database", 0);
  const at = say.toLowerCase().indexOf("users table") / say.length;
  check(Math.abs(mentionAt(say, users, new Set(["database"])) - at) < 1e-9, "a shared object word doesn't pick out the new part");
  check(mentionAt(say, users) < mentionAt(say, users, new Set(["database"])), "without the board, 'database' would have matched first");
  const t = paceReveal([users], say, 1, 520, ["database"]);
  const t2 = paceReveal([users], say, 1, 520, []);
  check(t.get("users")! > t2.get("users")!, `shared word: users table later (${t.get("users")} vs ${t2.get("users")})`);
  // two new parts of the same kind: each waits for its own name
  const both = paceReveal([node("a", "orders db", "database", 0), node("b", "users db", "database", 1)], "The database answers. Then the users db, and finally the orders db.", 1, 300);
  check(both.get("b")! < both.get("a")!, `same-kind parts follow their own names: ${[...both.entries()]}`);
}
{
  // nothing said: an even, calm build in the given order
  const nodes = [node("a", "a", "", 0), node("b", "b", "", 1), node("c", "c", "", 2)];
  const t = paceReveal(nodes, "", 1, 500);
  check(t.get("a") === 0 && t.get("b") === 500 && t.get("c") === 1000, `silent build ${[...t.values()]}`);
  check(paceReveal([], "anything", 1).size === 0, "no parts, no times");
  check(speechMs("", 1) === 0 && speechMs("one two three", 1) === 1500 && speechMs("word ".repeat(1000), 1) === 30000, "speech length limits");
  check(speechMs("a b c d e f g h i j", 2) < speechMs("a b c d e f g h i j", 1), "faster speech, shorter");
}
{
  // a part sitting on another never comes before it, even when named first
  const nodes = [node("srv", "server", "server", 0), node("lock", "lock", "lock", 1, "srv")];
  const t = paceReveal(nodes, "a lock on the server", 1, 520);
  check(t.get("lock")! >= t.get("srv")! + 520 * 0.8 - 1e-6, `stacked part after its base: ${[...t.entries()]}`);
}

// ---------------------------------------------------------------- pace: random sentences and scenes

const WORDS = ["browser", "server", "database", "cache", "queue", "attacker", "cookie", "token", "bank", "proxy", "worker", "shard", "lock", "shield", "laptop", "phone", "router", "cdn", "api", "dns"];
const FILL = ["the", "then", "and", "it", "asks", "sends", "so", "your", "a", "which", "back", "to", "from", "with", "quickly", "now"];
for (let s = 0; s < N; s++) {
  const r = rng(s + 1);
  const n = 1 + Math.floor(r() * 9);
  const nodes: PaceNode[] = [];
  for (let i = 0; i < n; i++) {
    const w = WORDS[Math.floor(r() * WORDS.length)];
    const on = i > 0 && r() < 0.25 ? nodes[Math.floor(r() * i)].id : undefined;
    nodes.push(node(`n${i}_${w}`, r() < 0.8 ? w : "", w, Math.floor(r() * 20), on));
  }
  const len = Math.floor(r() * 40);
  const words: string[] = [];
  for (let i = 0; i < len; i++) words.push(r() < 0.3 ? WORDS[Math.floor(r() * WORDS.length)] : FILL[Math.floor(r() * FILL.length)]);
  const say = r() < 0.1 ? "" : words.join(" ") + ".";
  const gap = 300 + Math.floor(r() * 400);
  const rate = 0.6 + r() * 1.2;
  let t: Map<string, number>;
  try {
    t = paceReveal(nodes, say, rate, gap);
  } catch (e) {
    fail(`seed ${s}: threw ${e}`);
    continue;
  }
  check(t.size === nodes.length, `seed ${s}: every part gets a time`);
  const times = nodes.map((x) => t.get(x.id)!);
  check(times.every((v) => Number.isFinite(v) && v >= 0), `seed ${s}: finite, not negative ${times}`);
  const sorted = [...times].sort((a, b) => a - b);
  for (let i = 1; i < sorted.length; i++) check(sorted[i] - sorted[i - 1] >= gap - 1e-6, `seed ${s}: gap ${sorted[i] - sorted[i - 1]} < ${gap}`);
  for (const x of nodes) if (x.on && t.has(x.on)) check(t.get(x.id)! > t.get(x.on)!, `seed ${s}: ${x.id} before its base ${x.on}`);
  // the build finishes within the speech plus the room the gaps need (a part
  // waiting for its base can add one more gap)
  const dur = speechMs(say, rate);
  const stacked = nodes.filter((x) => x.on).length;
  check(sorted[sorted.length - 1] <= Math.max(dur, 0) + (nodes.length + stacked) * gap + 1, `seed ${s}: ends late ${sorted[sorted.length - 1]} vs ${dur}`);
  // deterministic
  const again = paceReveal(nodes, say, rate, gap);
  check(nodes.every((x) => again.get(x.id) === t.get(x.id)), `seed ${s}: not deterministic`);
}

// ---------------------------------------------------------------- still objects (board icons)

const icon = (name: string) => (name ? `<path d="M4 4h16v16H4z"/>` : null);
let stills = 0;
for (const name of Object.keys(LIBRARY)) {
  for (const px of [40, 64, 78]) {
    const st = stillObject(name, px, icon);
    if (!st) {
      fail(`still: ${name} drew nothing`);
      continue;
    }
    stills++;
    check(Number.isFinite(st.w) && Number.isFinite(st.h) && st.w > 0 && st.h > 0, `still ${name}@${px}: size ${st.w}x${st.h}`);
    check(Math.abs(Math.max(st.w, st.h) - px) < 0.6, `still ${name}@${px}: longer side ${Math.max(st.w, st.h)}`);
    check(!/NaN|Infinity|undefined/.test(st.svg), `still ${name}@${px}: bad numbers in svg`);
    check(st.svg.startsWith("<svg") && st.svg.endsWith("</svg>") && st.svg.includes("<path"), `still ${name}@${px}: not a drawing`);
    check(stillObject(name, px, icon) === st, `still ${name}@${px}: not cached`);
  }
}
for (const word of ["db", "hacker", "web server", "postgres db", "users", "Database", "databases"]) check(!!stillObject(word, 64, icon), `still: "${word}" should name a library object`);
for (const word of ["", "zzqx", "the", undefined]) check(stillObject(word as string, 64, icon) === null, `still: "${word}" should draw nothing`);
check(stillObject("database", 64, icon, "red")?.svg !== stillObject("database", 64, icon)?.svg, "still: a colour changes the drawing");

// ---------------------------------------------------------------- shapes

let shapes = 0;
for (const sh of SHAPES)
  for (const w of [8, 20, 64, 133.7, 210, 400])
    for (const h of [8, 22, 44, 61.3, 120]) {
      const a = shapeArt(sh, w, h);
      shapes++;
      check(!!a.outline && !/NaN|Infinity|undefined/.test(a.outline + a.details.join(" ")), `shape ${sh} ${w}x${h}: bad path`);
      check(a.outline.startsWith("M") && /Z$/.test(a.outline), `shape ${sh} ${w}x${h}: outline not closed`);
    }
check(shapeArt("rect", 100, 50) === shapeArt("rect", 100.2, 49.9), "shapes are cached by rounded size");

// ---------------------------------------------------------------- report

console.log(`pace: ${N} random builds · still objects: ${stills} drawings of ${Object.keys(LIBRARY).length} objects · shapes: ${shapes}`);
if (fails.length) {
  console.log(`FAILED (${fails.length}${fails.length >= 60 ? "+" : ""}):\n  ` + fails.join("\n  "));
  proc.exit(1);
}
console.log("all board checks passed");
