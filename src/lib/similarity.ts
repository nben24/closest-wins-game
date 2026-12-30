/**
 * Lightweight text similarity used for duplicate detection and for keeping
 * near-duplicate subjects apart in daily schedules.
 */

const STOPWORDS = new Set(
  "a an the of in on at to for from by with and or is are was were be been how many much what which who when where whose does do did it its this that these those there their about approximately roughly average typical standard per one".split(
    " ",
  ),
);

export function normalizePrompt(prompt: string): string {
  return prompt
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9%]+/g, " ")
    .trim()
    .replace(/\s+/g, " ");
}

export function contentTokens(text: string): Set<string> {
  return new Set(
    normalizePrompt(text)
      .split(" ")
      .filter((w) => w.length > 1 && !STOPWORDS.has(w))
      .map((w) => (w.length > 4 && w.endsWith("s") ? w.slice(0, -1) : w)),
  );
}

export function jaccard(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 && b.size === 0) return 1;
  let inter = 0;
  for (const x of a) if (b.has(x)) inter++;
  return inter / (a.size + b.size - inter);
}

function trigrams(s: string): Set<string> {
  const t = `  ${normalizePrompt(s)} `;
  const out = new Set<string>();
  for (let i = 0; i < t.length - 2; i++) out.add(t.slice(i, i + 3));
  return out;
}

/** 0..1, max of token Jaccard and character-trigram Jaccard. */
export function similarity(a: string, b: string): number {
  return Math.max(jaccard(contentTokens(a), contentTokens(b)), jaccard(trigrams(a), trigrams(b)));
}

export function normalizeSubject(s: string): string {
  return [...contentTokens(s)].sort().join(" ");
}

export function sameSubject(a: string, b: string): boolean {
  if (!a || !b) return false;
  const na = normalizeSubject(a);
  const nb = normalizeSubject(b);
  return na === nb || jaccard(new Set(na.split(" ")), new Set(nb.split(" "))) >= 0.6;
}

export interface Fact {
  prompt: string;
  subject: string;
  answer: number;
}

/**
 * Same fact in different words: the answers agree and either the subject keys
 * match or the prompts overlap noticeably (below the near-duplicate threshold,
 * which is why the answer has to back it up). Small counts are shared by many
 * unrelated facts, so for those only the subject counts.
 */
export function sameFact(a: Fact, b: Fact): boolean {
  if (!Number.isFinite(a.answer) || !Number.isFinite(b.answer)) return false;
  // Whole numbers up to 2100 include calendar years, where 1% would be 20 years.
  const exact = Number.isInteger(a.answer) && Number.isInteger(b.answer) && Math.max(Math.abs(a.answer), Math.abs(b.answer)) <= 2100;
  const gap = Math.abs(a.answer - b.answer);
  if (exact ? gap !== 0 : gap > Math.max(Math.abs(a.answer), Math.abs(b.answer)) * 0.01) return false;
  return sameSubject(a.subject, b.subject) || (Math.abs(a.answer) > 12 && similarity(a.prompt, b.prompt) >= 0.45);
}

export interface SimilarHit<T> {
  item: T;
  score: number;
}

export function mostSimilar<T>(prompt: string, items: T[], getText: (t: T) => string, limit = 5): SimilarHit<T>[] {
  return items
    .map((item) => ({ item, score: similarity(prompt, getText(item)) }))
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);
}

/** Threshold above which two prompts are treated as near-duplicates. */
export const NEAR_DUPLICATE_THRESHOLD = 0.62;

/** Normalize common ways of asking for the same measurement. Keep the entity
 * and qualifiers (e.g. blue whale vs humpback whale), not the display unit. */
const MEASUREMENTS = [
  ["speed", /\b(speed|fast|fastest|velocity|mph|kph|kmh|km h|miles per hour|kilomet(?:er|re)s per hour)\b/g,
      /\b(top|maximum|max|peak|sprints?|sprinting|run|runs|running|reach|reached|hit|travel|clocked|recorded|short|bursts?|during|miles|kilometers|kilometres|hour|km)\b/g],
  ["height", /\b(height|tall|high|elevation|altitude)\b/g,
      /\b(feet|foot|ft|meters?|metres?|above|sea|level|stands?|standing)\b/g],
  ["weight", /\b(weight|weighs?|heavy|mass)\b/g,
      /\b(pounds?|lbs?|kilograms?|kg|grams?|tons?|tonnes?)\b/g],
  ["runtime", /\b(runtime|running time)\b/g, /\b(minutes?|mins?|hours?|movie|film)\b/g],
  ["distance", /\b(distance|far)\b/g, /\b(apart|between|miles?|km|kilometers?|kilometres?|feet|meters?|metres?)\b/g],
] as const;

function measurementKey(text: string): string | null {
  const words = normalizePrompt(text);
  for (const [metric, names, units] of MEASUREMENTS) {
    if (!words.match(names)) continue;
    const entity = normalizeSubject(words.replace(names, " ").replace(units, " ").replace(/\b(can|could|has|have|around|estimated|known|record|total)\b/g, " "));
    if (entity) return metric + ":" + entity;
  }
  return null;
}

export function factKeys(f: Pick<Fact, "subject" | "prompt">): string[] {
  const subject = normalizeSubject(f.subject);
  return [normalizePrompt(f.prompt), subject && "subject:" + subject, measurementKey(f.subject), measurementKey(f.prompt)]
    .filter((k): k is string => Boolean(k));
}

/** Build once per bank scan. Exact keys catch changes of units or rounding.
 * Only compare fuzzy wording for plausible answers, never by number alone. */
export function factIndex<T extends Fact>(facts: T[]) {
  const keys = new Map<string, T>();
  const indexed: T[] = [];

  function add(f: T) {
    for (const k of factKeys(f)) keys.set(k, f);
    indexed.push(f);
  }
  function match(f: Fact): T | undefined {
    for (const k of factKeys(f)) {
      const hit = keys.get(k);
      if (hit) return hit;
    }
    return indexed.find((other) => sameFact(f, other));
  }
  for (const f of facts) add(f);
  return { add, match };
}
