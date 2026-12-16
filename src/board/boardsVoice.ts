// What you say when Maven asks, at the end of a lesson, whether to keep any
// boards: "keep boards one, three and five", "close all", "close two",
// "keep them all", "yes", "no thanks". Anything else is a question.

export type BoardsCommand =
  | { kind: "keep"; nums: number[] } // keep these, close the rest
  | { kind: "close"; nums: number[] } // close these, leave the rest
  | { kind: "keepAll" }
  | { kind: "closeAll" }
  | { kind: "offer" } // "yes": show a Keep button on every board
  | { kind: "leave" }; // "not now", "leave them": nothing changes

const WORDS: Record<string, number> = {
  zero: 0, one: 1, won: 1, first: 1, two: 2, to: 2, too: 2, second: 2, three: 3, tree: 3, third: 3,
  four: 4, for: 4, fore: 4, fourth: 4, five: 5, fifth: 5, six: 6, sixth: 6, seven: 7, seventh: 7,
  eight: 8, ate: 8, eighth: 8, nine: 9, ninth: 9, ten: 10, tenth: 10, eleven: 11, twelve: 12,
};

/** Words that are numbers only inside a list of numbers ("keep two for six"), not in a sentence. */
const LOOSE = new Set(["to", "too", "for", "fore", "won", "ate", "tree"]);
const TRIGGER = /^(boards?|numbers?|keep|close|save|remove|delete|only|just|except)$/;
const FILLER = /^(and|plus|also|the|board|boards|number|numbers|please|then|comma|or)$/;

const numOf = (w: string, loose: boolean): number | undefined => {
  if (/^\d+$/.test(w)) return Number(w);
  if (LOOSE.has(w) && !loose) return undefined;
  return WORDS[w];
};

/** The board numbers named in what was said ("1, 3 and 5", "one three five", "boards two to four"). */
export function boardNumbers(text: string): number[] {
  const toks = text.toLowerCase().replace(/[^a-z0-9\s]/g, " ").split(/\s+/).filter(Boolean);
  const out: number[] = [];
  let inList = false;
  for (let i = 0; i < toks.length; i++) {
    const w = toks[i];
    if (TRIGGER.test(w)) {
      inList = true;
      continue;
    }
    // "two to four": a range.
    if ((w === "to" || w === "through" || w === "till") && out.length && i + 1 < toks.length) {
      const next = numOf(toks[i + 1], false);
      const from = out[out.length - 1];
      if (next != null && next > from && next - from < 20) {
        for (let k = from + 1; k <= next; k++) out.push(k);
        i++;
        continue;
      }
    }
    const n = numOf(w, inList);
    if (n != null && n > 0 && n < 50) {
      out.push(n);
      inList = true;
    } else if (!FILLER.test(w)) inList = false;
  }
  return [...new Set(out)];
}

/** null: not about the boards (a question, or something else to answer). */
export function parseBoardsCommand(said: string): BoardsCommand | null {
  const t = said.toLowerCase().replace(/[’']/g, "").replace(/[^a-z0-9\s,]/g, " ").replace(/\s+/g, " ").trim();
  if (!t) return null;
  const nums = boardNumbers(t);
  const keep = /\b(keep|save|hold on to|leave open|pin)\b/.test(t);
  const close = /\b(close|remove|delete|clear|get rid of|throw away|dismiss|hide)\b/.test(t);
  const all = /\b(all|every|everything|them|both)\b/.test(t);
  const rest = /\b(the )?(rest|others|other ones)\b/.test(t);

  if (keep && nums.length) {
    // "keep 1 and 3, close the rest" and "keep 1 and 3" mean the same.
    return { kind: "keep", nums };
  }
  if (close && nums.length && !rest) return { kind: "close", nums };
  if (close && nums.length && rest && keep) return { kind: "keep", nums };
  if (keep && (all || /\b(keep (it|this|that))\b/.test(t))) return { kind: "keepAll" };
  if (close && (all || !keep)) return { kind: "closeAll" };
  if (keep) return { kind: "offer" };
  if (/^(yes|yeah|yep|yup|sure|ok(ay)?|please|i do|i want to|definitely)\b/.test(t)) return { kind: "offer" };
  if (/^(no|nope|nah|no thanks|none|nothing|not really|dont)\b/.test(t)) return { kind: "closeAll" };
  if (/\b(not now|later|leave (them|it)|as (they are|it is)|never mind)\b/.test(t)) return { kind: "leave" };
  // Just numbers ("one and three"): the ones to keep.
  if (nums.length && t.split(" ").length <= nums.length * 2 + 3) return { kind: "keep", nums };
  return null;
}
