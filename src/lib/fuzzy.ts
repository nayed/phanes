/**
 * Fuzzy matching for the command palette and Go to File: the typed letters
 * must appear in order, not necessarily side by side ("rln" finds
 * "Relative Line Numbers", "ppmd" finds "projects/plan.md"). Case and spaces in the query are
 * ignored.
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
 * Lowercase without changing the length, so positions found in the result are
 * positions in the original: a character whose lowercase is longer keeps only
 * its first character (`"İ".toLowerCase()` is "i" plus a dot, so it becomes "i").
 */
function lowerKeepingLength(s: string): string {
  let out = "";
  for (let i = 0; i < s.length; i++) out += s[i].toLowerCase()[0] ?? s[i];
  return out;
}

/** Match from one starting position, taking each next letter as early as possible. */
function matchFrom(query: string, target: string, lower: string, start: number): FuzzyMatch | null {
  const indices: number[] = [];
  let score = 0;
  let at = start;
  // By UTF-16 unit, like the positions in `lower`.
  for (let k = 0; k < query.length; k++) {
    const i = lower.indexOf(query[k], at);
    if (i < 0) return null;
    const previous = indices[indices.length - 1];
    if (previous !== undefined && i === previous + 1) score += 6;
    else if (previous !== undefined) score -= Math.min(i - previous - 1, 10) * 0.3;
    if (startsWord(target, i)) score += 8;
    score += 1;
    indices.push(i);
    at = i + 1;
  }
  return { score, indices };
}

/** The best match of `query` in `target`, or null when its letters aren't all there in order. */
export function fuzzyMatch(query: string, target: string): FuzzyMatch | null {
  const q = lowerKeepingLength(query.replace(/\s+/g, ""));
  if (!q) return { score: 0, indices: [] };
  const lower = lowerKeepingLength(target);
  let best: FuzzyMatch | null = null;
  // Try each place the first letter appears: a later one may start a word.
  for (let start = lower.indexOf(q[0]); start >= 0; start = lower.indexOf(q[0], start + 1)) {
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
