// Icons for the scenes, from the board's Lucide set: the icon's own path data
// as SVG markup, so it can be printed on a block or inside a label pill.

import { findIcon } from "../icons";

const cache = new Map<string, string | null>();
const ATTR = /^[a-z][a-zA-Z0-9-]*$/;
const escAttr = (v: unknown) => String(v).replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");

type IconNode = [string, Record<string, unknown>][];

/** The icon's inner SVG (24 x 24 stroke icon), or null when nothing matches. */
export function iconMarkup(name: string): string | null {
  const key = name.trim().toLowerCase();
  if (cache.has(key)) return cache.get(key)!;
  let out: string | null = null;
  try {
    const C = findIcon(key) as unknown as { render?: (p: object, r: null) => { props?: { icon?: { node?: IconNode }; iconNode?: IconNode } } } | null;
    const el = C?.render?.({}, null);
    const node = el?.props?.icon?.node ?? el?.props?.iconNode ?? null;
    if (node && Array.isArray(node)) {
      out = node
        .filter(([tag]) => /^(path|circle|rect|line|polyline|polygon|ellipse)$/.test(tag))
        .map(([tag, attrs]) => `<${tag} ${Object.entries(attrs)
          .filter(([k]) => k !== "key" && ATTR.test(k))
          .map(([k, v]) => `${k}="${escAttr(v)}"`)
          .join(" ")}/>`)
        .join("");
      if (!out) out = null;
    }
  } catch {
    out = null;
  }
  if (cache.size > 800) cache.clear();
  cache.set(key, out);
  return out;
}
