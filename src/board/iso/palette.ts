// Colours for the cozy isometric scenes: warm pastels with three hand-picked
// tones each (top, left-facing side, right-facing side), so every object reads
// as a soft 3D block under the same light.

export type Tones = { top: string; left: string; right: string };

export const INK = "#1f1d1b";
export const BG = "#f4eee5";

export const PALETTE: Record<string, Tones> = {
  blue: { top: "#d8e5f8", left: "#afc7ee", right: "#93b0e2" },
  sky: { top: "#d9eefa", left: "#a9d6f2", right: "#8dc4ea" },
  yellow: { top: "#fbe4a6", left: "#f4cf7e", right: "#e8bb62" },
  orange: { top: "#f9d3b4", left: "#f1b289", right: "#e49b6d" },
  red: { top: "#f8cfc9", left: "#efa298", right: "#e2877d" },
  pink: { top: "#f9d6e4", left: "#f0b1ca", right: "#e499b7" },
  violet: { top: "#e3d9f6", left: "#c9b9ec", right: "#b4a1e1" },
  green: { top: "#d9eecb", left: "#acd79b", right: "#94c783" },
  mint: { top: "#d3f0e3", left: "#a3dcc3", right: "#88cdb0" },
  teal: { top: "#cdecea", left: "#9dd8d3", right: "#82c8c2" },
  cream: { top: "#f8f3ea", left: "#ebe3d5", right: "#ded4c3" },
  white: { top: "#ffffff", left: "#f0ece5", right: "#e3ddd3" },
  paper: { top: "#fffdf8", left: "#f3eee5", right: "#e7e0d4" },
  gray: { top: "#e7e5e1", left: "#d0cdc6", right: "#bebab2" },
  slate: { top: "#ccd4de", left: "#aab5c3", right: "#97a3b3" },
  charcoal: { top: "#5b5650", left: "#433f3a", right: "#36322e" },
  black: { top: "#3a3633", left: "#2e2b28", right: "#252220" },
  brown: { top: "#e6c4a0", left: "#d0a57d", right: "#bf9169" },
  wood: { top: "#eccfa8", left: "#d9b083", right: "#c79b6e" },
  glass: { top: "#e6f2fb", left: "#c3def3", right: "#a9cfec" },
  grass: { top: "#d2eab8", left: "#abd38a", right: "#95c475" },
  leaf: { top: "#bfe0a0", left: "#99cb7b", right: "#82ba66" },
  pine: { top: "#a9d3a0", left: "#7fb878", right: "#6aa665" },
  water: { top: "#cfe6f8", left: "#9fcbef", right: "#85b9e6" },
  sand: { top: "#f6e8c8", left: "#ead3a3", right: "#dcc18b" },
  gold: { top: "#fde59a", left: "#f5cd66", right: "#e8b84a" },
  fire: { top: "#ffd98a", left: "#f9b45e", right: "#ef9548" },
  steel: { top: "#e1e6ec", left: "#c2cad4", right: "#adb7c3" },
  skin: { top: "#fbf6ee", left: "#f1e8da", right: "#e6dbca" },
  rose: { top: "#f9d9d3", left: "#f2b5aa", right: "#e79c90" },
  lime: { top: "#e8f4b8", left: "#d0e78a", right: "#bcd970" },
  brick: { top: "#f2bea6", left: "#e29a7e", right: "#d2846a" },
};

const ALIASES: Record<string, string> = {
  purple: "violet", lavender: "violet", indigo: "violet", lilac: "violet",
  gold: "gold", amber: "yellow", lemon: "yellow",
  peach: "orange", tangerine: "orange", apricot: "orange",
  coral: "red", crimson: "red", danger: "red", salmon: "rose",
  magenta: "pink", fuchsia: "pink",
  cyan: "teal", turquoise: "teal", aqua: "teal",
  navy: "blue", azure: "sky", lightblue: "sky",
  emerald: "green", olive: "grass", forest: "pine",
  beige: "cream", ivory: "paper", tan: "sand",
  grey: "gray", silver: "steel", metal: "steel",
  dark: "charcoal", darkgray: "charcoal", darkgrey: "charcoal",
  wooden: "wood", timber: "wood",
};

/** Colours the lesson may name, in the order objects without one cycle through. */
export const CYCLE = ["blue", "yellow", "violet", "green", "orange", "teal", "pink", "red"];

const clamp01 = (n: number) => (n < 0 ? 0 : n > 1 ? 1 : n);

function parseHex(h: string): [number, number, number] | null {
  const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(h.trim());
  if (!m) return null;
  let s = m[1];
  if (s.length === 3) s = s.split("").map((c) => c + c).join("");
  return [parseInt(s.slice(0, 2), 16), parseInt(s.slice(2, 4), 16), parseInt(s.slice(4, 6), 16)];
}
const toHex = (r: number, g: number, b: number) =>
  "#" + [r, g, b].map((v) => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, "0")).join("");

const mixCache = new Map<string, string>();
/** Linear blend of two hex colours, t = 0 → a, t = 1 → b. */
export function mix(a: string, b: string, t: number): string {
  const k = clamp01(t);
  if (k === 0) return a;
  if (k === 1) return b;
  const key = `${a}${b}${k.toFixed(3)}`;
  const hit = mixCache.get(key);
  if (hit) return hit;
  const A = parseHex(a) ?? [0, 0, 0];
  const B = parseHex(b) ?? [0, 0, 0];
  const out = toHex(A[0] + (B[0] - A[0]) * k, A[1] + (B[1] - A[1]) * k, A[2] + (B[2] - A[2]) * k);
  if (mixCache.size > 4000) mixCache.clear();
  mixCache.set(key, out);
  return out;
}

/** Tones from any CSS hex colour: kept recognisable but softened to sit with the pastels. */
function fromHex(hex: string): Tones | null {
  const rgb = parseHex(hex);
  if (!rgb) return null;
  const base = mix(toHex(...rgb), "#ffffff", 0.28);
  return { top: mix(base, "#ffffff", 0.45), left: base, right: mix(base, "#3a2f25", 0.12) };
}

export function isColor(c: unknown): c is string {
  if (typeof c !== "string") return false;
  const k = c.trim().toLowerCase();
  return k in PALETTE || k in ALIASES || !!parseHex(k);
}

/** The tones for a colour name, alias or hex; the fallback name otherwise. */
export function tones(c: string | undefined, fallback = "blue"): Tones {
  const k = (c ?? "").trim().toLowerCase().replace(/[\s_-]+/g, "");
  const name = PALETTE[k] ? k : ALIASES[k];
  if (name && PALETTE[name]) return PALETTE[name];
  if (k.startsWith("#") || /^[0-9a-f]{6}$/i.test(k)) {
    const t = fromHex(k);
    if (t) return t;
  }
  return PALETTE[fallback] ?? PALETTE.blue;
}

const smooth = (t: number) => t * t * (3 - 2 * t);

/**
 * The tone for a face: `up` is how much it faces the sky (0 wall … 1 top),
 * `lat` how much it faces screen-right (-1 left … +1 right).
 */
export function toneFor(t: Tones, up: number, lat: number): string {
  if (up >= 0.995) return t.top;
  const k = clamp01((lat + 0.7071) / 1.4142);
  const side = mix(t.left, t.right, smooth(k));
  if (up <= 0) return side;
  return mix(side, t.top, Math.pow(up, 0.85));
}

/** A slightly darker or lighter variant (for bevels and highlights). */
export const shadeHex = (hex: string, by: number) => (by >= 0 ? mix(hex, "#ffffff", by) : mix(hex, "#2b2420", -by));

/** Colours of things that move or mark state. */
export const FLOW: Record<string, { fill: string; ring?: boolean; shape?: "dot" | "square" | "cross"; label: string }> = {
  request: { fill: "#eb9a5f", label: "request" },
  response: { fill: "#8fca7d", label: "response" },
  handshake: { fill: "#8fca7d", ring: true, label: "handshake" },
  fail: { fill: "#e05d5d", shape: "cross", label: "failed" },
  write: { fill: "#3a3633", shape: "square", label: "write" },
  read: { fill: "#e9bf5d", label: "read" },
  event: { fill: "#a993e3", label: "event" },
  data: { fill: "#86b4ea", label: "data" },
  token: { fill: "#f2c94c", ring: true, label: "token" },
  attack: { fill: "#e05d5d", label: "attack" },
};

/** Ground highlight colours for states. */
export const STATE_TINT: Record<string, string> = {
  ok: "#9fd38c",
  good: "#9fd38c",
  healthy: "#9fd38c",
  active: "#9fd38c",
  selected: "#9fd38c",
  warn: "#f2c46b",
  hot: "#f0a25e",
  busy: "#f0a25e",
  bad: "#e7766b",
  down: "#e7766b",
  error: "#e7766b",
  failed: "#e7766b",
  attack: "#e7766b",
  danger: "#e7766b",
  new: "#a993e3",
};
