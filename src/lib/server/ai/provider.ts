import "server-only";
import Anthropic from "@anthropic-ai/sdk";
import type { z } from "zod";
import { env } from "@/lib/env";
import { CROSS_CHECK_MAX_TOKENS, estimateCostUsd, FINAL_REVIEW_MAX_TOKENS, MAX_FETCH_TOKENS, MAX_FETCHES, MAX_SEARCHES, maxRequestUsd, REFORMAT_MAX_TOKENS } from "@/lib/server/ai/pricing";
import { CROSS_CHECK_SYSTEM, crossCheckUserPrompt, FINAL_REVIEW_SYSTEM, finalReviewUserPrompt, proposalSystemPrompt, proposalUserPrompt, RESEARCH_SYSTEM, researchUserPrompt } from "@/lib/server/ai/prompts";
import { CrossCheckSchema, FinalReviewSchema, ProposalBatchSchema, ResearchSchema, toStrictJsonSchema, type FinalReview, type Proposal, type Research } from "@/lib/server/ai/schemas";

export interface CallUsage {
  purpose: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  webSearches: number;
  costUsd: number;
  /** No answer arrived, so it may or may not have been billed: costUsd is the most it could be. */
  unconfirmed?: boolean;
}

/**
 * Called before every request with what this step has used so far plus the most
 * the next request may cost, and how many requests it has made. Throws
 * AiBudgetStop when that request must not be sent.
 */
export type RequestGate = (totalUsd: number, sent: number) => Promise<void>;

export interface ProposeInput {
  count: number;
  categories: string[];
  difficulty: { easy: number; medium: number; hard: number };
  instructions: string;
  avoidSubjects: string[];
  /** One question type per question, chosen for variety (see planTypes). */
  typePlan?: string[];
  /** Types the bank already has plenty of. */
  crowdedTypes?: string[];
  /** How real players scored recently and what was played (see generation-feedback). */
  feedback?: string;
  maxTokens: number;
}

export interface AiProvider {
  name: string;
  model: string;
  propose(input: ProposeInput, gate?: RequestGate): Promise<{ proposals: unknown[]; usage: CallUsage[] }>;
  research(p: Proposal, maxTokens: number, gate?: RequestGate): Promise<{ research: Research; usage: CallUsage[] }>;
  /** Optional cheap second opinion used by relaxed auto-approval. */
  crossCheck?(p: Proposal, gate?: RequestGate): Promise<{ answer: number | null; usage: CallUsage[] }>;
  /** Cheap last look at the finished question and its reveal text; required for auto-approval. */
  finalReview(p: Proposal, r: Research, gate?: RequestGate): Promise<{ review: FinalReview; usage: CallUsage[] }>;
}

export class AiError extends Error {
  constructor(
    message: string,
    public usage: CallUsage[] = [],
    public retryable = true,
  ) {
    super(message);
  }
}

/** The account can't pay for calls (no credits, or a spend limit was reached). Nothing is wrong with the question or the job. */
export class AiBillingError extends AiError {
  constructor(usage: CallUsage[] = []) {
    super("The AI account is out of credits or reached its spend limit.", usage, false);
  }
}

/** Too many requests at once. Nothing is wrong with the question: slow down and try it again later. */
export class AiRateLimitError extends AiError {
  constructor(usage: CallUsage[] = []) {
    super("AI rate limit reached; will retry later.", usage, true);
  }
}

/** A request that wasn't sent because a limit was reached or the batch was stopped. `usage` is what the step used before that. */
export class AiBudgetStop extends AiError {
  constructor(
    public reason: "monthly" | "job_limit" | "stopped",
    message: string,
  ) {
    super(message, [], true);
  }
}

/**
 * Is this API error about money? The typed signals are a 402 billing_error and
 * the spend-cap code on a 429. A spend limit set in the Console (and an empty
 * prepaid balance on some accounts) is only a generic 400, so for those the
 * wording is the one thing that tells it apart from a malformed request.
 */
export function isBillingProblem(e: { status?: number; type?: string | null; errorCode?: string | null; message: string }): boolean {
  if (e.status === 402 || e.type === "billing_error" || e.errorCode === "enforced_spend_limit_reached") return true;
  return e.status === 400 && /credit balance|usage limits?\b|spend(ing)? limit/i.test(e.message);
}

// ---------------------------------------------------------------------------
// Claude (Anthropic API) implementation

/** Models that take the newer web tools with dynamic filtering. Others (e.g. Haiku) use the basic variants. */
const DYNAMIC_WEB_TOOLS = /^claude-(opus-(5-5|5|4-8|4-7|4-6)|sonnet-(5-5|5|4-6)|fable-|mythos-)/;
/** Models that accept the server-side refusal fallback ("default" routing). Haiku has none. */
const SERVER_FALLBACKS = /^claude-(opus-(5-5|5)|sonnet-5-5|fable-5-(1|2)|mythos-5-(1|2))$/;

export function webTools(model: string) {
  return DYNAMIC_WEB_TOOLS.test(model)
    ? ([
        { type: "web_search_20260209", name: "web_search", max_uses: MAX_SEARCHES },
        { type: "web_fetch_20260209", name: "web_fetch", max_uses: MAX_FETCHES, max_content_tokens: MAX_FETCH_TOKENS },
      ] as const)
    : ([
        { type: "web_search_20250305", name: "web_search", max_uses: MAX_SEARCHES },
        { type: "web_fetch_20250910", name: "web_fetch", max_uses: MAX_FETCHES, max_content_tokens: MAX_FETCH_TOKENS },
      ] as const);
}

type BetaMessage = Anthropic.Beta.Messages.BetaMessage;
type BetaParams = Anthropic.Beta.Messages.MessageCreateParamsNonStreaming;

/** What one step (e.g. researching a question) has used so far, across all its requests. */
interface StepRun {
  usage: CallUsage[];
  gate?: RequestGate;
}

/** Extra tries when the service answers "not now". Each one passes the gate again. */
const TRANSIENT_RETRIES = 2;
let retryWaitMs = 1000;
export function setRetryWaitForTests(ms: number): void {
  retryWaitMs = ms;
}

/** An error answer: the request was refused or failed on their side, which isn't billed. */
function worthRetrying(e: InstanceType<typeof Anthropic.APIError>): boolean {
  return e.status === 408 || e.status === 409 || e.status === 429 || (e.status ?? 0) >= 500;
}

/** The connection was never made, so nothing can have been billed. Other connection errors and timeouts are unclear. */
function neverSent(e: unknown): boolean {
  for (let x: unknown = e, i = 0; x && i < 5; x = (x as { cause?: unknown }).cause, i++) {
    if (["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "UND_ERR_CONNECT_TIMEOUT"].includes((x as { code?: string }).code ?? "")) return true;
  }
  return false;
}

function usageOf(purpose: string, msg: BetaMessage): CallUsage {
  const u = msg.usage;
  const webSearches = u.server_tool_use?.web_search_requests ?? 0;
  const input = (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0);
  const cacheRead = u.cache_read_input_tokens ?? 0;
  const output = u.output_tokens ?? 0;
  // A web research request is several prompts, and a long prompt can cost more per token: price each by its own length.
  // Without a breakdown that adds up, the whole request is priced as one long prompt, which can only be too high.
  const rounds = (u.iterations ?? []).map((x) => ({ in: (x.input_tokens ?? 0) + (x.cache_creation_input_tokens ?? 0) + (x.cache_read_input_tokens ?? 0), out: x.output_tokens ?? 0 }));
  const adds = rounds.reduce((a, r) => a + r.in, 0) === input + cacheRead && rounds.reduce((a, r) => a + r.out, 0) === output;
  const costUsd = (adds ? rounds : [{ in: input + cacheRead, out: output }]).reduce((a, r) => a + estimateCostUsd(msg.model, r.in, r.out, 0), estimateCostUsd(msg.model, 0, 0, webSearches));
  return {
    purpose,
    model: msg.model,
    inputTokens: input + cacheRead,
    outputTokens: output,
    cacheReadTokens: cacheRead,
    webSearches,
    // cache reads are billed at a fraction of input; treat them as full input to stay conservative
    costUsd,
  };
}

function textOf(msg: BetaMessage): string {
  return msg.content
    .filter((b): b is Anthropic.Beta.Messages.BetaTextBlock => b.type === "text")
    .map((b) => b.text)
    .join("\n");
}

/** Pull the last JSON object out of model text (```json fenced or bare). */
export function extractJson(text: string): unknown {
  const fenced = [...text.matchAll(/```(?:json)?\s*([\s\S]*?)```/g)].map((m) => m[1]);
  const candidates = fenced.length ? fenced.reverse() : [];
  const lastBrace = text.lastIndexOf("}");
  const firstBrace = text.indexOf("{");
  if (firstBrace >= 0 && lastBrace > firstBrace) candidates.push(text.slice(firstBrace, lastBrace + 1));
  for (const c of candidates) {
    try {
      return JSON.parse(c.trim());
    } catch {
      /* try next */
    }
  }
  return null;
}

export class ClaudeProvider implements AiProvider {
  name = "anthropic";
  private client: Anthropic;

  constructor(
    apiKey: string,
    public model: string,
  ) {
    // No automatic retries: they'd be sent (and maybe billed) without passing the gate. call() does its own.
    this.client = new Anthropic({ apiKey, timeout: 180_000, maxRetries: 0 });
  }

  /**
   * One request. Opts into server-side refusal fallbacks ("default" routing);
   * resumes `pause_turn` (long server-tool turns) a bounded number of times.
   * Every request passes the step's gate first, and everything used is added
   * to `run.usage`, which errors carry too, so nothing paid for goes unrecorded.
   */
  private async call(purpose: string, params: Omit<BetaParams, "model">, run: StepRun): Promise<BetaMessage> {
    const { usage } = run;
    let messages = params.messages;
    let retries = 0;
    for (let i = 0; i < 4; ) {
      const maxUsd = maxRequestUsd(this.model, {
        promptChars: JSON.stringify([params.system, messages, params.output_config]).length,
        maxTokens: params.max_tokens,
        webTools: Boolean(params.tools?.length),
      });
      try {
        await run.gate?.(usage.reduce((a, u) => a + u.costUsd, 0) + maxUsd, usage.length);
      } catch (e) {
        if (e instanceof AiError) e.usage = usage;
        throw e;
      }
      let msg: BetaMessage;
      try {
        msg = await this.client.beta.messages.create({
          ...params,
          model: this.model,
          messages,
          ...(SERVER_FALLBACKS.test(this.model) ? { betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" } : {}),
        } as BetaParams);
      } catch (e) {
        if (e instanceof Anthropic.APIError && isBillingProblem(e)) throw new AiBillingError(usage);
        if (e instanceof Anthropic.AuthenticationError) throw new AiError("The Anthropic API key was rejected.", usage, false);
        if (e instanceof Anthropic.PermissionDeniedError) throw new AiError("The Anthropic API key lacks permission for this model or feature.", usage, false);
        if (e instanceof Anthropic.BadRequestError) throw new AiError(`The AI request was rejected: ${e.message.slice(0, 300)}`, usage, false);
        const answered = e instanceof Anthropic.APIError && e.status !== undefined;
        if (!answered && !neverSent(e)) {
          usage.push({ purpose, model: this.model, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, webSearches: 0, costUsd: maxUsd, unconfirmed: true });
          throw new AiError("The AI service didn't answer.", usage, true);
        }
        if ((!answered || worthRetrying(e)) && retries < TRANSIENT_RETRIES) {
          const asked = answered ? Number(e.headers?.get("retry-after")) * 1000 : 0;
          await new Promise((r) => setTimeout(r, Math.min(Math.max(asked || 0, retryWaitMs * 2 ** retries), 15_000)));
          retries++;
          continue;
        }
        if (e instanceof Anthropic.RateLimitError) throw new AiRateLimitError(usage);
        throw new AiError(answered ? `AI service error (${e.status}).` : "Could not reach the AI service.", usage, true);
      }
      i++;
      usage.push(usageOf(purpose, msg));
      if (msg.stop_reason === "refusal") throw new AiError("The model declined this request.", usage, false);
      if (msg.stop_reason === "pause_turn") {
        messages = [...params.messages, { role: "assistant", content: msg.content }];
        continue;
      }
      if (msg.stop_reason === "max_tokens") throw new AiError("The model ran out of output tokens.", usage, true);
      return msg;
    }
    throw new AiError("The model paused too many times.", usage, true);
  }

  private async structured<T>(purpose: string, schema: z.ZodType<T>, system: string, user: string, maxTokens: number, run: StepRun): Promise<T> {
    const msg = await this.call(purpose, {
      max_tokens: maxTokens,
      system,
      messages: [{ role: "user", content: user }],
      output_config: { effort: "medium", format: { type: "json_schema", schema: toStrictJsonSchema(schema) } },
    } as Omit<BetaParams, "model">, run);
    let parsed: unknown;
    try {
      parsed = JSON.parse(textOf(msg));
    } catch {
      throw new AiError("The model returned invalid JSON.", run.usage, true);
    }
    const r = schema.safeParse(parsed);
    if (!r.success) throw new AiError("The model's output did not match the expected schema.", run.usage, true);
    return r.data;
  }

  async propose(input: ProposeInput, gate?: RequestGate) {
    const run: StepRun = { usage: [], gate };
    // Validate the batch envelope only; each proposal is validated individually by the pipeline.
    const data = await this.structured(
      "propose",
      ProposalBatchSchema,
      proposalSystemPrompt(),
      proposalUserPrompt(input),
      input.maxTokens,
      run,
    );
    return { proposals: data.questions as unknown[], usage: run.usage };
  }

  async crossCheck(p: Proposal, gate?: RequestGate) {
    const run: StepRun = { usage: [], gate };
    const data = await this.structured("cross_check", CrossCheckSchema, CROSS_CHECK_SYSTEM, crossCheckUserPrompt(p), CROSS_CHECK_MAX_TOKENS, run);
    return { answer: data.answer, usage: run.usage };
  }

  async finalReview(p: Proposal, r: Research, gate?: RequestGate) {
    const run: StepRun = { usage: [], gate };
    const review = await this.structured("final_review", FinalReviewSchema, FINAL_REVIEW_SYSTEM, finalReviewUserPrompt(p, r), FINAL_REVIEW_MAX_TOKENS, run);
    return { review, usage: run.usage };
  }

  async research(p: Proposal, maxTokens: number, gate?: RequestGate) {
    const run: StepRun = { usage: [], gate };
    const msg = await this.call("research", {
      max_tokens: maxTokens,
      system: RESEARCH_SYSTEM,
      messages: [{ role: "user", content: researchUserPrompt(p) }],
      output_config: { effort: "medium" },
      tools: [...webTools(this.model)],
    } as Omit<BetaParams, "model">, run);
    const first = ResearchSchema.safeParse(extractJson(textOf(msg)));
    if (first.success) return { research: first.data, usage: run.usage };
    // Reformat the model's own report into the schema (no tools, structured output).
    const research = await this.structured(
      "research_reformat",
      ResearchSchema,
      "Convert the fact-check report into the JSON schema. Copy values exactly; use null when a value is missing. Do not add facts.",
      `<report>\n${textOf(msg).slice(0, 20_000)}\n</report>`,
      REFORMAT_MAX_TOKENS,
      run,
    );
    return { research, usage: run.usage };
  }
}

// ---------------------------------------------------------------------------

let override: AiProvider | null = null;

export function setAiProviderForTests(p: AiProvider | null): void {
  override = p;
}

/** null when no API key is configured — generation is then disabled. */
export function getAiProvider(): AiProvider | null {
  if (override) return override;
  const key = env.anthropicApiKey;
  if (!key) return null;
  return new ClaudeProvider(key, env.anthropicModel);
}

export function aiStatus(): { configured: boolean; provider: string; model: string; testOverride: boolean } {
  return { configured: Boolean(override || env.anthropicApiKey), provider: "anthropic", model: override?.model ?? env.anthropicModel, testOverride: Boolean(override) };
}
