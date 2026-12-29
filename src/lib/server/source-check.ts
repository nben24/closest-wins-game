import "server-only";
import dns from "node:dns/promises";
import net from "node:net";

/**
 * Independent source check: fetch the cited page ourselves and confirm that
 * the quoted excerpt is really on it and that it contains the answer number.
 *
 * Fetched content is untrusted data. It is never executed, never rendered as
 * HTML, and never passed to a model as instructions. Requests are limited to
 * public http(s) hosts (SSRF guard), small bodies and short timeouts.
 * A pass means "the quote exists and mentions the number" — not that the
 * question is correct. Pages we can't read (paywalls, JS-only sites) are
 * reported as inaccessible so a human reviews them.
 */

export type SourceCheckStatus = "supported" | "excerpt_not_found" | "number_not_in_excerpt" | "inaccessible" | "invalid_url";

export interface SourceCheck {
  status: SourceCheckStatus;
  detail: string;
  checkedAt: string;
  finalUrl?: string;
  pageTitle?: string;
}

const MAX_BYTES = 3_000_000;
const TIMEOUT_MS = 12_000;

function isPrivateIp(ip: string): boolean {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split(".").map(Number);
    return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
  }
  const v = ip.toLowerCase();
  return v === "::1" || v === "::" || v.startsWith("fc") || v.startsWith("fd") || v.startsWith("fe80") || v.startsWith("::ffff:127.") || v.startsWith("::ffff:10.") || v.startsWith("::ffff:192.168.");
}

async function assertPublicUrl(raw: string): Promise<URL> {
  const url = new URL(raw);
  if (url.protocol !== "https:" && url.protocol !== "http:") throw new Error("only http(s) URLs are allowed");
  if (url.username || url.password) throw new Error("credentials in URL are not allowed");
  if (url.port && !["80", "443"].includes(url.port)) throw new Error("non-standard ports are not allowed");
  const host = url.hostname;
  if (host === "localhost" || host.endsWith(".local") || host.endsWith(".internal")) throw new Error("private host");
  const addrs = net.isIP(host) ? [{ address: host }] : await dns.lookup(host, { all: true });
  if (addrs.some((a) => isPrivateIp(a.address))) throw new Error("private address");
  return url;
}

export function htmlToText(html: string): { text: string; title: string } {
  const title = (/<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1] ?? "").trim();
  const text = html
    .replace(/<(script|style|noscript|svg|template)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<br\s*\/?>|<\/(p|div|li|tr|h\d|td|th|section|article)>/gi, "\n")
    .replace(/<\/?(a|b|i|em|strong|span|sup|sub|abbr|small|mark|code|u|s|cite|q|time|data)\b[^>]*>/gi, "")
    .replace(/<[^>]+>/g, " ");
  return { text: decodeEntities(text), title: decodeEntities(title) };
}

function decodeEntities(s: string): string {
  return s
    .replace(/&nbsp;|&#160;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;|&rsquo;|&#8217;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&ndash;|&#8211;/g, "–")
    .replace(/&mdash;|&#8212;/g, "—")
    .replace(/&minus;/g, "−")
    .replace(/&plusmn;/g, "±")
    .replace(/&asymp;/g, "≈")
    .replace(/&le;/g, "≤")
    .replace(/&ge;/g, "≥")
    .replace(/&deg;/g, "°")
    .replace(/&#(?:x([0-9a-f]{1,6})|(\d{1,7}));/gi, (_, hex, dec) => {
      const n = hex ? parseInt(hex, 16) : Number(dec);
      return n <= 0x10ffff ? String.fromCodePoint(n) : " ";
    });
}

/** Normalize for quote matching: case, whitespace, quotes, dashes, footnote markers. */
export function normalizeForMatch(s: string): string {
  return s
    .toLowerCase()
    .normalize("NFKC")
    .replace(/\[\d+\]|\[citation needed\]/g, "")
    .replace(/[‘’‚′]/g, "'")
    .replace(/[“”„″]/g, '"')
    .replace(/[‐-―−]/g, "-")
    .replace(/\s+/g, " ")
    // Keep a numeric minus attached even when HTML/typography spaces it out.
    // A dash following another number still denotes a range ("1990 - 95").
    .replace(/(?<![a-z0-9.])- (?=\.?\d)/g, (match, offset: number, text: string) => /\d $/.test(text.slice(0, offset)) ? match : "-")
    .replace(/ ([,.;:!?)])/g, "$1")
    .trim();
}

/** "1,630" → "1630", so a number is one piece. */
const joinDigits = (s: string) => s.replace(/(\d),(?=\d{3}(?!\d))/g, "$1");

/** Words that change what a number or sentence says when they're left out of a quote. */
const NEGATIONS = /^(not|no|never|nor|neither|without|cannot|hardly|barely|false|untrue|\w+n't)$/;
const BOUNDS =
  /^(up|to|upto|until|over|under|above|below|beyond|within|between|from|than|least|most|more|less|fewer|greater|higher|lower|almost|nearly|approximately|approx|about|around|roughly|circa|maximum|minimum|max|min|average|estimated|minus|negative|plus|except|excluding|half|quarter|third|twice|double|triple|hundred|thousand|million|billion|trillion|dozen|percent|per|or)$/;
const isNumber = (t: string | undefined) => t !== undefined && /\d/.test(t);
/** Numbers, signs and comparison symbols. */
const isExact = (t: string) => /[^a-z']/.test(t);

/** Words, whole numbers with their sign, and the symbols that change a number. A dash between numbers is a range, not a minus. */
const TOKEN = /(?<![a-z0-9.])-(?=\.?\d)(?:\d+(?:\.\d+)?|\.\d+)|\d+(?:\.\d+)?|[a-z]+(?:'[a-z]+)?|[<>≤≥~≈±+%$€£¥]|(?<=\d ?)-(?= ?\d)/g;
interface Token {
  text: string;
  start: number;
  end: number;
}
const tokenize = (s: string): Token[] => [...s.matchAll(TOKEN)].map((m) => ({ text: m[0], start: m.index, end: m.index + m[0].length }));

/**
 * May a quote be cut out of `page` at [start, end)? Not when the cut leaves out
 * something that changes it: a minus sign or digits, "up to" or "not" just
 * before it, "million", "or less" or "below zero" just after it.
 */
function cleanCut(page: string, start: number, end: number): boolean {
  const before = page.slice(Math.max(0, start - 80), start);
  const after = page.slice(end, end + 80);
  const quote = page.slice(start, end);
  if (/^[a-z0-9]/.test(quote) && /[a-z0-9]$/.test(before)) return false;
  if (/[a-z0-9]$/.test(quote) && /^[a-z0-9]/.test(after)) return false;
  // Only the same sentence counts, and for "up to" and the like the same clause ("Over the years, 630 people…").
  const lead = (end: RegExp) => tokenize(before.split(end).pop()!).slice(-3).map((t) => t.text);
  const tokens = tokenize(quote).map((t) => t.text);
  if (lead(/[.!?;:|]\s/).some((t) => NEGATIONS.test(t))) return false;
  if (tokens.slice(0, 3).some(isNumber)) {
    if (/^[.\d]/.test(quote) && /(?:[-.,<>≤≥~≈±]|\d[ -]+)$/.test(before)) return false;
    if (lead(/[.!?;:|,]\s/).some((t) => BOUNDS.test(t) || /^[<>≤≥~≈±]$/.test(t))) return false;
  }
  if (tokens.slice(-3).some(isNumber)) {
    if (/\d$/.test(quote) && /^(?:[.,]\d| ?[-+%±⁄/]| ?- ?\d| (?:hundred|thousand|million|billion|trillion|dozen|percent|bn|m|k)\b)/.test(after)) return false;
    // "630 feet or less", "40 degrees below zero", "630 feet to 700 feet"
    if (/^ ?(?:°? ?[a-z]+ )?(?:or (?:less|more|fewer|under|over|above|below|so)|at (?:most|least)|(?:is|are|was|were) not|below|and a (?:half|quarter|third)|to -?\d)\b/.test(after)) return false;
  }
  return true;
}

/** Does `excerpt` appear in `page`? Allows "…"-separated fragments in the page's order, each ≥ 20 chars (a bare number is not evidence). */
export function excerptInText(excerpt: string, page: string): boolean {
  const hay = normalizeForMatch(page);
  const parts = normalizeForMatch(excerpt)
    .split(/\.\.\.|…/)
    .map((p) => p.trim())
    .filter((p) => p.length > 0);
  if (parts.length === 0) return false;
  let from = 0;
  return parts.every((p) => {
    if (p.length < 20) return false;
    for (let i = hay.indexOf(p, from); i >= 0; i = hay.indexOf(p, i + 1)) {
      if (cleanCut(hay, i, i + p.length)) {
        from = i + p.length;
        return true;
      }
    }
    return false;
  });
}

/** Small words that never change a fact. Next to a number, only these may be missing from a quote. */
const FILLER = /^(the|a|an|of|on|is|are|was|were|it|its|that|which|also)$/;

/**
 * Fallback for quotes copied with a few words left out: every word and number
 * of the quote must appear on the page in the same order, close together.
 * What was skipped can't be a number, a sign, a "not" or a word like "up to",
 * and next to a number nothing but filler may be missing. Swapped, changed or
 * added words never pass, so "630 tall, 400 wide" isn't "400 tall, 630 wide".
 * Pure.
 */
export function passageInText(excerpt: string, page: string): boolean {
  const quote = tokenize(joinDigits(normalizeForMatch(excerpt))).map((t) => t.text);
  if (quote.length < 8) return false; // too little to go on
  const hay = joinDigits(normalizeForMatch(page));
  const words = tokenize(hay);
  const maxSkipped = Math.max(2, Math.floor(quote.length * 0.2));
  const maySkip = (i: number) => {
    const w = words[i].text;
    if (isExact(w) || NEGATIONS.test(w) || BOUNDS.test(w)) return false;
    if (FILLER.test(w) || (w === "in" && isNumber(words[i + 1]?.text))) return true; // "in 1965", but not "6 in"
    return ![-2, -1, 1, 2].some((d) => isNumber(words[i + d]?.text));
  };
  for (let start = 0; start < words.length; start++) {
    if (words[start].text !== quote[0]) continue;
    let q = 1;
    let skipped = 0;
    let i = start + 1;
    for (; q < quote.length && i < words.length; i++) {
      if (words[i].text === quote[q]) q++;
      else if (!maySkip(i) || ++skipped > maxSkipped) break;
    }
    if (q === quote.length && cleanCut(hay, words[start].start, words[i - 1].end)) return true;
  }
  return false;
}

/** Does the text mention the number, with its sign, in any common written form? */
export function textMentionsNumber(text: string, n: number): boolean {
  const t = joinDigits(normalizeForMatch(text)).replace(/(\d) (?=\d{3}\b)/g, "$1");
  const candidates = new Set<string>();
  const abs = Math.abs(n);
  candidates.add(String(abs));
  // "12.50" for 12.5, but never a rounded figure ("12.3" is not 12.34).
  if (!Number.isInteger(abs)) for (const s of [abs.toFixed(1), abs.toFixed(2)]) if (Number(s) === abs) candidates.add(s);
  const words: [number, string[]][] = [[1e9, ["billion", "bn"]], [1e6, ["million", "m"]], [1e3, ["thousand"]]];
  for (const [v, names] of words) {
    if (abs >= v) {
      const x = abs / v;
      for (const s of [String(Number(x.toFixed(1))), String(Number(x.toFixed(2))), String(Number(x.toFixed(3)))]) {
        // Sources round big numbers ("8.85 million"), but only accept a close rounding.
        if (Math.abs(Number(s) * v - abs) <= abs * 0.005) for (const w of names) candidates.add(`${s} ${w}`);
      }
    }
  }
  const small = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve"];
  if (Number.isInteger(abs) && abs <= 12) candidates.add(small[abs]);
  // A dash right before a number is a minus sign, unless it joins two things ("1990-95", "arch—630").
  const minus = "(?<![a-z0-9.])[-]";
  return [...candidates].some((c) => {
    // Whole numbers and whole words only: 124 is not in "124.5", nor "ten" in "often".
    const word = /^[a-z]/.test(c);
    const body = `${c.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}${/[a-z]$/.test(c) ? "(?![a-z0-9])" : "(?![0-9]|\\.[0-9])"}`;
    const start = word ? "(?<![a-z0-9-])" : "(?<![0-9.])";
    if (n < 0) {
      // A negative answer needs a minus sign or a word for it, right at this number.
      return new RegExp(`${minus}${body}|\\b(?:minus|negative) ${body}|${start}${body}(?: ?°)?(?: ?[a-z]+){0,3}? below\\b`).test(t);
    }
    // And a positive one can't come from "-40" or "minus 40".
    return new RegExp(`${start}(?<!${minus})(?<!\\b(?:minus|negative) )${body}`).test(t);
  });
}

export async function fetchSourceText(rawUrl: string): Promise<{ text: string; title: string; finalUrl: string }> {
  let url = await assertPublicUrl(rawUrl);
  for (let hop = 0; hop < 4; hop++) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
    try {
      const res = await fetch(url, {
        redirect: "manual",
        signal: ctrl.signal,
        headers: { "User-Agent": "ClosestWinsSourceCheck/1.0 (+fact verification)", Accept: "text/html,text/plain;q=0.9" },
      });
      if (res.status >= 300 && res.status < 400 && res.headers.get("location")) {
        url = await assertPublicUrl(new URL(res.headers.get("location")!, url).toString());
        continue;
      }
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const type = res.headers.get("content-type") ?? "";
      if (!/text\/html|text\/plain|application\/xhtml/i.test(type)) throw new Error(`unsupported content type ${type.split(";")[0]}`);
      const reader = res.body?.getReader();
      if (!reader) throw new Error("empty body");
      const chunks: Uint8Array[] = [];
      let size = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.length;
        if (size > MAX_BYTES) {
          await reader.cancel();
          break;
        }
        chunks.push(value);
      }
      const body = new TextDecoder("utf-8", { fatal: false }).decode(Buffer.concat(chunks));
      const { text, title } = /html/i.test(type) ? htmlToText(body) : { text: body, title: "" };
      return { text, title, finalUrl: url.toString() };
    } finally {
      clearTimeout(timer);
    }
  }
  throw new Error("too many redirects");
}

export async function checkSource(sourceUrl: string | null, excerpt: string | null, answer: number): Promise<SourceCheck> {
  const checkedAt = new Date().toISOString();
  if (!sourceUrl || !excerpt) return { status: "invalid_url", detail: "Source URL and excerpt are required.", checkedAt };
  try {
    new URL(sourceUrl);
  } catch {
    return { status: "invalid_url", detail: "Source URL is not a valid URL.", checkedAt };
  }
  let page: Awaited<ReturnType<typeof fetchSourceText>>;
  try {
    page = await fetchSourceText(sourceUrl);
  } catch (e) {
    return { status: "inaccessible", detail: `Could not fetch the source independently (${e instanceof Error ? e.message : "error"}). Review manually.`, checkedAt };
  }
  const base = { checkedAt, finalUrl: page.finalUrl, pageTitle: page.title.slice(0, 200) };
  if (!excerptInText(excerpt, page.text) && !passageInText(excerpt, page.text)) {
    return { ...base, status: "excerpt_not_found", detail: "The quoted excerpt was not found on the fetched page." };
  }
  if (!textMentionsNumber(excerpt, answer)) {
    return { ...base, status: "number_not_in_excerpt", detail: "The excerpt is on the page but does not contain the answer number." };
  }
  return { ...base, status: "supported", detail: "Excerpt found on the page and it contains the answer number." };
}
