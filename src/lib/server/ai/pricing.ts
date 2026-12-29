/**
 * ESTIMATED costs, for the admin usage log and budget limits only. Prices are
 * per million tokens (USD), from Anthropic's published list prices at the
 * time of writing; check https://www.anthropic.com/pricing for current rates.
 * Web search is billed per search.
 */
interface Price {
  input: number;
  output: number;
  /** Some models charge more once a prompt is longer than this many tokens. */
  long?: { over: number; input: number; output: number };
}
export const MODEL_PRICES: Record<string, Price> = {
  "claude-opus-5-5": { input: 4, output: 20 },
  "claude-sonnet-5-5": { input: 2, output: 10 },
  "claude-haiku-5-5": { input: 0.1, output: 0.5, long: { over: 100_000, input: 0.5, output: 2.5 } },
  "claude-fable-5-2": { input: 8, output: 40 },
};
export const WEB_SEARCH_USD_PER_SEARCH = 0.01;
/** Used for models not in the table, so budgets stay conservative. */
const FALLBACK_PRICE: Price = { input: 8, output: 40 };

/** Cost of one prompt and its answer. `inputTokens` decides whether the long-prompt rate applies. */
export function estimateCostUsd(model: string, inputTokens: number, outputTokens: number, webSearches: number): number {
  const p = MODEL_PRICES[model] ?? FALLBACK_PRICE;
  const rate = p.long && inputTokens > p.long.over ? p.long : p;
  return (inputTokens / 1e6) * rate.input + (outputTokens / 1e6) * rate.output + webSearches * WEB_SEARCH_USD_PER_SEARCH;
}

// --- the most a request may cost ---------------------------------------------------

/** Web tool allowance of one research request. The API enforces the use counts and roughly enforces the page size. */
export const MAX_SEARCHES = 2;
export const MAX_FETCHES = 2;
export const MAX_FETCH_TOKENS = 12_000;
/** Assumed size of one tool result. Search results have no enforced size, so this is a generous estimate. */
const TOOL_RESULT_TOKENS = 15_000;
/** Tool definitions, schema and formatting around the prompt. */
const OVERHEAD_TOKENS = 4_000;
/** English is about 4 characters a token; 3 leaves room for numbers and names. */
const CHARS_PER_TOKEN = 3;

/**
 * The most one request should cost: its full output allowance, every search it
 * may make, and its prompt. With web tools the prompt is billed again after
 * each tool use, with everything gathered so far.
 */
export function maxRequestUsd(model: string, o: { promptChars: number; maxTokens: number; webTools?: boolean }): number {
  const prompt = Math.ceil(o.promptChars / CHARS_PER_TOKEN) + OVERHEAD_TOKENS;
  if (!o.webTools) return estimateCostUsd(model, prompt, o.maxTokens, 0);
  const rounds = MAX_SEARCHES + MAX_FETCHES;
  let usd = estimateCostUsd(model, prompt, 0, MAX_SEARCHES);
  for (let k = 1; k <= rounds; k++) usd += estimateCostUsd(model, prompt + k * TOOL_RESULT_TOKENS + o.maxTokens, k === rounds ? o.maxTokens : 0, 0);
  return usd;
}

/** Follow-up calls have small fixed output allowances. */
export const REFORMAT_MAX_TOKENS = 4000;
export const CROSS_CHECK_MAX_TOKENS = 2000;
export const FINAL_REVIEW_MAX_TOKENS = 4000;

export type PaidStep = "propose" | "research" | "cross_check" | "final_review";
/** Set aside before a step starts, from typical prompt sizes. The provider raises it if the real request is bigger. */
export function maxStepUsd(model: string, step: PaidStep, maxTokens: number): number {
  switch (step) {
    case "propose":
      return maxRequestUsd(model, { promptChars: 45_000, maxTokens });
    case "research":
      return maxRequestUsd(model, { promptChars: 12_000, maxTokens, webTools: true });
    case "cross_check":
      return maxRequestUsd(model, { promptChars: 3_000, maxTokens: CROSS_CHECK_MAX_TOKENS });
    case "final_review":
      return maxRequestUsd(model, { promptChars: 9_000, maxTokens: FINAL_REVIEW_MAX_TOKENS });
  }
}

/** Room needed to start checking one question: its research and every follow-up. Continued research is checked when it happens. */
export function maxCheckUsd(model: string, maxTokens: number): number {
  return (
    maxStepUsd(model, "research", maxTokens) +
    maxRequestUsd(model, { promptChars: 24_000, maxTokens: REFORMAT_MAX_TOKENS }) +
    maxStepUsd(model, "cross_check", maxTokens) +
    maxStepUsd(model, "final_review", maxTokens)
  );
}
