/**
 * Fuzzy matching for the command palette and Go to File: the typed letters
 * must appear in order, not necessarily side by side ("rln" finds
 * "Relative Line Numbers", "ppmd" finds "projects/plan.md"). Case,
 * spaces in the query and accents on Latin letters are ignored.
 */

export interface FuzzyMatch {
  /** Higher is better. */
  score: number;
  /** Positions of the matched characters in the target, for bold highlighting. */
  indices: number[];
}

const SEPARATORS = new Set([" ", "/", "-", "_", ".", ":", "(", "["]);

/** Whether a match at `i` starts a word: after a separator, or a lowercase-to-uppercase change. */
function startsWord(target: string, i: number): boolean {
  if (i === 0) return true;
  const prev = target[i - 1];
  if (SEPARATORS.has(prev)) return true;
  return prev === prev.toLowerCase() && target[i] !== target[i].toLowerCase();
}

/**
 * Lowercase character by character without changing the length, so positions
 * found in the result are positions in the original. A character whose
 * lowercase is longer keeps the first character of it (`"İ"` lowercases to
 * "i" plus a dot: "i"); a final sigma `ς` folds to `σ` (`Σ` lowercases to `σ`,
 * so a Greek word typed with its final `ς` still finds it). Whole characters:
 * an emoji (two UTF-16 units) stays whole. A Latin letter loses its accent, so
 * "rose" finds "Rosé Pine".
 */
function lowerKeepingLength(s: string): string {
  let out = "";
  for (const ch of s) {
    const lower = String.fromCodePoint(ch.toLowerCase().codePointAt(0)!);
    const kept = lower.length === ch.length ? lower : ch;
    const plain = kept === "ς" ? "σ" : withoutAccents(kept);
    out += plain.length === ch.length ? plain : kept;
  }
  return out;
}

/** Latin letters without their accents: "Rosé" is "Rose". */
export function withoutAccents(s: string): string {
  return s.normalize("NFD").replace(/(\p{Script=Latin})\p{M}+/gu, "$1").normalize("NFC");
}

/** Match from one starting position, taking each next letter as early as possible. */
function matchFrom(query: string, target: string, lower: string, start: number): FuzzyMatch | null {
  const indices: number[] = [];
  let score = 0;
  let at = start;
  // Whole characters, found at UTF-16 positions in `lower` (as the highlight counts).
  for (const ch of query) {
    const i = lower.indexOf(ch, at);
    if (i < 0) return null;
    const previous = indices[indices.length - 1];
    if (previous !== undefined && i === previous + 1) score += 6;
    else if (previous !== undefined) score -= Math.min(i - previous - 1, 10) * 0.3;
    if (startsWord(target, i)) score += 8;
    score += 1;
    indices.push(i);
    at = i + ch.length;
  }
  return { score, indices };
}

/** The best match of `query` in `target`, or null when its letters aren't all there in order. */
export function fuzzyMatch(query: string, target: string): FuzzyMatch | null {
  const q = lowerKeepingLength(query.normalize("NFC").replace(/\s+/g, ""));
  if (!q) return { score: 0, indices: [] };
  const lower = lowerKeepingLength(target);
  let best: FuzzyMatch | null = null;
  // Try each place the first character appears: a later one may start a word.
  const first = String.fromCodePoint(q.codePointAt(0)!);
  for (let start = lower.indexOf(first); start >= 0; start = lower.indexOf(first, start + first.length)) {
    const m = matchFrom(q, target, lower, start);
    if (!m) break; // a later start can't fit the rest either
    if (!best || m.score > best.score) best = m;
  }
  if (best) best.score -= target.length * 0.05; // shorter targets first, all else equal
  return best;
}

/**
 * A path relative to the workspace, preferring matches in the file's own name:
 * "plan" finds "projects/plan.md" before "plans/notes.md".
 */
export function fuzzyMatchPath(query: string, relativePath: string): FuzzyMatch | null {
  const slash = relativePath.lastIndexOf("/");
  const name = relativePath.slice(slash + 1);
  const inName = fuzzyMatch(query, name);
  if (inName) {
    return {
      score: inName.score + 20,
      indices: inName.indices.map((i) => i + slash + 1),
    };
  }
  return fuzzyMatch(query, relativePath);
}
