export {};
// Dev-only: a fake Tauri bridge with an in-memory notes folder, so the notes
// library can be previewed and tested in a normal browser
// (pnpm dev → http://localhost:1420/notes-preview.html).

type Handler = (e: { event: string; payload: unknown }) => void;
const callbacks = new Map<number, Handler>();
const listeners = new Map<string, number[]>();
let nextId = 1;
const emit = (event: string, payload: unknown) => (listeners.get(event) ?? []).forEach((id) => callbacks.get(id)?.({ event, payload }));

const now = Date.now();
const H = 3600_000;

const binary = {
  maven: "lesson", v: 1, id: "L-binary", title: "How binary search halves the list", domain: "algorithms", level: "intermediate",
  created: now - 2 * H, updated: now - 2 * H,
  source: { app: "Safari", doc: "Binary search – Wikipedia", selection: "binary search compares the target value to the middle element of the array" },
  sources: [{ title: "Binary search algorithm", url: "https://en.wikipedia.org/wiki/Binary_search_algorithm" }, { title: "Binary Search – CP-Algorithms", url: "https://cp-algorithms.com/num_methods/binary_search.html" }],
  parts: [
    { kind: "lesson", steps: [
      { say: "Binary search finds a value in a sorted list by always looking at the middle and throwing away the half that can't contain it.", tone: "curious", board: [{ type: "structure", id: "bs", kind: "array", text: "binary search for 23", cells: [2, 5, 8, 12, 16, 23, 38, 56, 72, 91], pointers: { lo: 0, mid: 4, hi: 9 }, states: { "4": "active" }, vars: { target: 23 } }] },
      { say: "The middle is 16. Our target, 23, is bigger, so everything left of the middle is out. That's half the list gone in one look.", board: [{ type: "structure", id: "bs", cells: [2, 5, 8, 12, 16, 23, 38, 56, 72, 91], pointers: { lo: 5, mid: 7, hi: 9 }, states: { "0-4": "dim", "7": "active" }, vars: { target: 23 } }] },
      { say: "Now the middle is 56, too big, so the right side goes. Two looks, and only two numbers are left.", board: [{ type: "structure", id: "bs", cells: [2, 5, 8, 12, 16, 23, 38, 56, 72, 91], pointers: { "lo, mid": 5, hi: 6 }, states: { "0-4": "dim", "7-9": "dim", "5": "found" }, notes: { "5": "found in 3 looks" }, vars: { target: 23 } }] },
      { say: "Why is it so fast? Each look halves what's left, so a list of n items needs about log base two of n looks.", tone: "reveal", board: [{ type: "heading", text: "Why it takes log n steps" }, { type: "formula", id: "f1", latex: "T(n) = T\\!\\left(\\tfrac{n}{2}\\right) + 1 = \\log_2 n" }] },
      { say: "Let's unroll it. After k looks, n over two to the k items remain, and we stop when that reaches one.", board: [{ type: "derive", id: "d1", text: "how many looks?", lines: [{ latex: "\\frac{n}{2^k} = 1" }, { latex: "2^k = n", why: "multiply both sides by 2^k" }, { latex: "k = \\log_2 n", why: "take log base 2", box: true }] }] },
      { say: "A million items takes only about twenty looks. Compare that with up to a million for checking one by one.", board: [{ type: "graph", id: "g1", text: "looks needed", axes: { x: { label: "n items", min: 1, max: 64 }, y: { label: "looks", min: 0, max: 64 } }, series: [{ name: "linear", expr: "x" }, { name: "binary", expr: "log2(x)" }] }] },
      { say: "Watch out: it only works on a sorted list. On an unsorted list, throwing away half might throw away your answer.", tone: "warning" },
      { say: "Here it is in code. The key line is the middle, and the loop runs while low hasn't passed high.", board: [{ type: "code", id: "c1", lang: "python", text: "def search(a, t):\n    lo, hi = 0, len(a) - 1\n    while lo <= hi:\n        mid = (lo + hi) // 2\n        if a[mid] == t: return mid\n        if a[mid] < t: lo = mid + 1\n        else: hi = mid - 1\n    return -1", highlight: [4] }] },
      { say: "So: sorted list, look in the middle, keep the half that can hold the answer, and you're done in log n steps.", tone: "recap" },
    ] },
    { kind: "aside", ask: "What if the list has duplicates?", title: "Finding the first of many", steps: [
      { say: "With duplicates, plain binary search finds one of them, not necessarily the first. To get the first, keep going left even after a match.", board: [{ type: "structure", id: "dup", kind: "array", text: "first 7", cells: [1, 7, 7, 7, 9], pointers: { mid: 2 }, states: { "2": "active" } }] },
      { say: "Remember the match, then search the left half again. When the range is empty, the last match you saw is the first seven.", board: [{ type: "structure", id: "dup", cells: [1, 7, 7, 7, 9], pointers: { mid: 1 }, states: { "1": "found", "2-4": "dim" } }] },
    ] },
  ],
  notes: "Compare with [[Big O in one page]]. Classic exam question: why must the list be sorted? #exam",
};

const derivative = {
  maven: "lesson", v: 1, id: "L-deriv", title: "Why the derivative of x² is 2x", domain: "calculus", level: "beginner",
  created: now - 26 * H, updated: now - 26 * H, source: { app: "Preview", doc: "Calculus I – Chapter 3.pdf" }, sources: [],
  parts: [{ kind: "lesson", steps: [
    { say: "A derivative is the slope of a curve at one point: how fast it's climbing right there.", tone: "curious", board: [{ type: "graph", id: "p", text: "y = x²", axes: { x: { label: "x", min: -3, max: 3 }, y: { label: "y", min: 0, max: 9 } }, series: [{ name: "x²", expr: "x^2" }] }] },
    { say: "Take two points on the curve, x and x plus h, and work out the slope between them.", board: [{ type: "derive", id: "d", text: "slope between two points", lines: [{ latex: "\\frac{(x+h)^2 - x^2}{h}" }] }] },
    { say: "Expand the square and the x squared terms cancel.", board: [{ type: "derive", id: "d", lines: [{ latex: "\\frac{x^2 + 2xh + h^2 - x^2}{h} = \\frac{2xh + h^2}{h}", why: "expand (x+h)²" }] }] },
    { say: "Divide by h, then let h shrink to zero. What's left is two x.", tone: "reveal", board: [{ type: "derive", id: "d", lines: [{ latex: "2x + h \\;\\to\\; 2x", why: "let h → 0", box: true }] }] },
    { say: "So at x equals one the curve climbs at slope two, and at x equals three, slope six: steeper and steeper.", tone: "recap" },
  ] }],
};

const tcp = {
  maven: "lesson", v: 1, id: "L-tcp", title: "How TCP opens a connection", domain: "networks", level: "intermediate",
  created: now - 3 * 24 * H, updated: now - 3 * 24 * H, source: { app: "Chrome", doc: "RFC 9293" }, sources: [],
  pictures: [{ query: "network cables", image: "data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' width='480' height='240'><rect width='480' height='240' fill='%23dfe8f2'/><circle cx='120' cy='120' r='60' fill='%233b7dd8'/><rect x='300' y='60' width='120' height='120' fill='%232f9e6e'/></svg>", url: "https://commons.wikimedia.org/wiki/File:Network_switch.jpg", title: "Network switch", caption: "Ethernet cables in a switch", credit: "Wikimedia Commons, CC BY-SA" }],
  parts: [{ kind: "lesson", steps: [
    { say: "These messages travel between two real machines over cables like these.", board: [{ type: "image", id: "pic", query: "network cables", text: "Ethernet cables in a switch" }] },
    { say: "Before any data moves, the two sides agree on starting sequence numbers. That's the three-way handshake.", board: [{ type: "sequence", id: "s", text: "the handshake", actors: ["client", "server"], steps: [{ from: "client", to: "server", text: "SYN seq=100" }] }] },
    { say: "The server answers with its own number and acknowledges the client's.", board: [{ type: "sequence", id: "s", actors: ["client", "server"], steps: [{ from: "client", to: "server", text: "SYN seq=100" }, { from: "server", to: "client", text: "SYN-ACK seq=300 ack=101" }] }] },
    { say: "And the client confirms. Now both know where the other starts counting.", tone: "recap", board: [{ type: "sequence", id: "s", actors: ["client", "server"], steps: [{ from: "client", to: "server", text: "SYN seq=100" }, { from: "server", to: "client", text: "SYN-ACK seq=300 ack=101" }, { from: "client", to: "server", text: "ACK ack=301" }] }] },
  ] }],
};

const bigO = `# Big O in one page

How running time grows with input size:

| class | example |
| --- | --- |
| $O(1)$ | array index |
| $O(\\log n)$ | [[How binary search halves the list]] |
| $O(n)$ | scan a list |
| $O(n \\log n)$ | merge sort |

- [x] Learn the common classes
- [ ] Practice deriving them from code

$$T(n) = 2T(n/2) + n = O(n \\log n)$$

#exam #algorithms
`;

const files = new Map<string, string>([
  ["Algorithms/How binary search halves the list.maven", JSON.stringify(binary)],
  ["Calculus/Why the derivative of x² is 2x.maven", JSON.stringify(derivative)],
  ["Networks/How TCP opens a connection.maven", JSON.stringify(tcp)],
  ["Exam prep/Big O in one page.md", bigO],
  ["Exam prep/Revision plan.md", "# Revision plan\n\n1. Re-read [[How binary search halves the list]]\n2. Do the derivative drills from [[Why the derivative of x² is 2x]]\n3. Ask Maven about [[Merge sort]]\n"],
  [".library.json", JSON.stringify({ starred: ["Algorithms/How binary search halves the list.maven"], colors: { "Exam prep": "#d0496b" } })],
]);
const extraFolders = new Set<string>();
const mtimes = new Map<string, number>([
  ["Algorithms/How binary search halves the list.maven", now - 2 * H],
  ["Calculus/Why the derivative of x² is 2x.maven", now - 26 * H],
  ["Networks/How TCP opens a connection.maven", now - 3 * 24 * H],
  ["Exam prep/Big O in one page.md", now - 5 * H],
  ["Exam prep/Revision plan.md", now - 30 * H],
]);

const dirOf = (p: string) => (p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "");
const stem = (p: string) => p.split("/").pop()!.replace(/\.[^.]+$/, "");
const wikilinks = (t: string) => [...t.matchAll(/\[\[([^\]|#\n]+)/g)].map((m) => m[1].trim());
const tags = (t: string) => [...new Set([...t.matchAll(/(?:^|\s)#([a-z][\w/-]*)/gi)].map((m) => m[1].toLowerCase()))];

function listing() {
  const folders = new Set<string>(extraFolders);
  const pages: unknown[] = [];
  for (const [path, body] of files) {
    if (path.startsWith(".")) continue;
    let d = dirOf(path);
    while (d) {
      folders.add(d);
      d = dirOf(d);
    }
    const modified = mtimes.get(path) ?? now;
    if (path.endsWith(".maven")) {
      const p = JSON.parse(body);
      const text = p.parts.flatMap((pt: { ask?: string; steps: { say?: string }[] }) => [pt.ask ?? "", ...pt.steps.map((s) => s.say ?? "")]).join("\n") + (p.notes ?? "");
      pages.push({ path, name: stem(path), kind: "lesson", title: p.title, created: p.created, modified, domain: p.domain, level: p.level, steps: p.parts.reduce((n: number, pt: { steps: unknown[] }) => n + pt.steps.length, 0), thumb: null, tags: tags(p.notes ?? ""), links: wikilinks(p.notes ?? ""), sources: p.sources.length, excerpt: text.slice(0, 220), text });
    } else {
      const title = /^# (.*)/m.exec(body)?.[1] ?? stem(path);
      pages.push({ path, name: stem(path), kind: "md", title, created: modified, modified, domain: null, level: null, steps: 0, thumb: null, tags: tags(body), links: wikilinks(body), sources: 0, excerpt: body.replace(/^# .*\n/, "").replace(/^[\s|:-]+$/gm, "").replace(/\[\[|\]\]/g, "").replace(/[#*>`|$\\]/g, " ").replace(/\s+/g, " ").trim().slice(0, 220), text: body });
    }
  }
  return { root: "~/Maven/notes", folders: [...folders].sort().map((path) => ({ path, name: path.split("/").pop(), modified: now })), pages, library: JSON.parse(files.get(".library.json") ?? "{}") };
}

const free = (dir: string, name: string, ext: string) => {
  let p = `${dir ? `${dir}/` : ""}${name}${ext}`;
  let n = 2;
  while (files.has(p) || extraFolders.has(p)) p = `${dir ? `${dir}/` : ""}${name} ${n++}${ext}`;
  return p;
};

(window as any).__notesFiles = files;
(window as any).__mavenEmitEvent = emit;
(window as any).__TAURI_INTERNALS__ = {
  metadata: { currentWindow: { label: "notes" }, currentWebview: { windowLabel: "notes", label: "notes" } },
  transformCallback(cb: Handler) {
    const id = nextId++;
    callbacks.set(id, cb);
    return id;
  },
  unregisterCallback(id: number) {
    callbacks.delete(id);
  },
  async invoke(cmd: string, args: any) {
    if (cmd === "plugin:event|listen") {
      listeners.set(args.event, [...(listeners.get(args.event) ?? []), args.handler]);
      return args.handler;
    }
    if (cmd === "plugin:event|unlisten") return;
    if (cmd === "plugin:event|emit" || cmd === "plugin:event|emit_to") return emit(args.event, args.payload);
    if (cmd === "notes_list") return listing();
    if (cmd === "notes_read") {
      if (!files.has(args.path)) throw new Error(`no such page: ${args.path}`);
      return files.get(args.path);
    }
    if (cmd === "notes_write") {
      files.set(args.path, args.content);
      mtimes.set(args.path, Date.now());
      return null;
    }
    if (cmd === "notes_image") throw new Error("no images in the preview");
    if (cmd === "notes_new_folder") {
      const p = free(args.parent, args.name, "");
      extraFolders.add(p);
      return p;
    }
    if (cmd === "notes_new_page") {
      const p = free(args.parent, args.title, ".md");
      files.set(p, `# ${args.title}\n\n`);
      mtimes.set(p, Date.now());
      return p;
    }
    if (cmd === "notes_rename") {
      const { from, to } = args;
      if (files.has(to)) throw new Error(`${to} already exists`);
      if (files.has(from)) {
        files.set(to, files.get(from)!);
        files.delete(from);
        mtimes.set(to, mtimes.get(from) ?? now);
        return to;
      }
      for (const k of [...files.keys()])
        if (k.startsWith(`${from}/`)) {
          files.set(to + k.slice(from.length), files.get(k)!);
          files.delete(k);
        }
      for (const f of [...extraFolders]) if (f === from || f.startsWith(`${from}/`)) (extraFolders.delete(f), extraFolders.add(to + f.slice(from.length)));
      return to;
    }
    if (cmd === "notes_trash") {
      for (const k of [...files.keys()]) if (k === args.path || k.startsWith(`${args.path}/`)) files.delete(k);
      extraFolders.delete(args.path);
      return null;
    }
    if (cmd === "notes_reveal" || cmd === "open_url") return null;
    if (cmd === "get_settings") return {};
    return null;
  },
};
