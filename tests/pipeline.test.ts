import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Db } from "@/lib/db";
import { updateSettings } from "@/lib/server/admin/settings";
import { advanceJob, apiCallCapFor, createJob, decide, MAX_JOB_QUANTITY, setSourceCheckerForTests, sourceExactAnswer } from "@/lib/server/ai/pipeline";
import { setAiProviderForTests, type AiProvider, type CallUsage } from "@/lib/server/ai/provider";
import type { Proposal, Research } from "@/lib/server/ai/schemas";
import { eligiblePool } from "@/lib/server/challenges";
import type { SourceCheck } from "@/lib/server/source-check";
import { fakeClock, freshDb, resetClock } from "./support/db";

const usage = (purpose: string): CallUsage => ({ purpose, model: "fake", inputTokens: 1000, outputTokens: 500, cacheReadTokens: 0, webSearches: 1, costUsd: 0.05 });

function proposal(over: Partial<Proposal> = {}): Proposal {
  return {
    prompt: "How many strings does a standard violin have?", answer: 4, unit: "strings", category: "entertainment", difficulty: "easy",
    scoring_type: "absolute", question_type: "count", tolerance: 1.5, allow_decimal: false, allow_negative: false,
    explanation: "Four strings tuned G, D, A and E.", subject: "violin strings", reference_period: null, why_estimable: "common knowledge", suggested_source_url: null,
    ...over,
  };
}
function research(over: Partial<Research> = {}): Research {
  return {
    verdict: "supported", source_url: "https://www.example-orchestra.org/violin", source_title: "The violin", source_type: "primary",
    excerpt: "The violin has four strings tuned in perfect fifths.", value_in_source: 4, unit_in_source: "strings", reference_period: null,
    player_period: null, components: [], combine: "none",
    matches_wording: true, ambiguity_notes: "", is_ambiguous: false, family_friendly: true, suggested_difficulty: "easy",
    conflicting_sources: false, notes: "",
    ...over,
  };
}
const supported: SourceCheck = { status: "supported", detail: "ok", checkedAt: "" };

class FakeProvider implements AiProvider {
  name = "fake";
  model = "fake";
  researchCalls = 0;
  constructor(public proposals: unknown[], public researchFor: (p: Proposal) => Research) {}
  inputs: { count: number; typePlan?: string[]; crowdedTypes?: string[] }[] = [];
  async propose(input: { count: number; typePlan?: string[]; crowdedTypes?: string[] }) {
    this.inputs.push(input);
    const out = this.proposals.splice(0, input.count);
    return { proposals: out, usage: [usage("propose")] };
  }
  async finalReview(p: Proposal) {
    return { review: { ok: true, problem: "", explanation: p.explanation }, usage: [usage("final_review")] };
  }
  async research(p: Proposal) {
    this.researchCalls++;
    return { research: this.researchFor(p), usage: [usage("research")] };
  }
}

let db: Db;
beforeEach(async () => {
  fakeClock("2026-11-11T20:00:00Z");
  db = await freshDb();
  setSourceCheckerForTests(async () => supported);
});
afterEach(async () => {
  setAiProviderForTests(null);
  setSourceCheckerForTests(null);
  resetClock();
  await db.close();
});

const params = { quantity: 1, categories: [], difficulty: { easy: 40, medium: 40, hard: 20 }, instructions: "" };

describe("generation pipeline", () => {
  it("is disabled without credentials", async () => {
    await expect(createJob(params, "admin")).rejects.toMatchObject({ code: "ai_not_configured" });
  });

  it("has no per-batch cap beyond a typo guard", async () => {
    setAiProviderForTests(new FakeProvider([proposal()], () => research()));
    await updateSettings({ monthlyQuestionLimit: 5000 }, "admin");
    const big = await createJob({ ...params, quantity: 300 }, "admin");
    const typo = await createJob({ ...params, quantity: 99999 }, "admin");
    const rows = await db.query<{ id: string; target_count: number }>("select id, target_count from generation_jobs");
    expect(rows.find((r) => r.id === big)!.target_count).toBe(300);
    expect(rows.find((r) => r.id === typo)!.target_count).toBe(MAX_JOB_QUANTITY);
  });

  it("scales the per-job API call limit with batch size", () => {
    expect(apiCallCapFor(10, 150)).toBe(150);
    expect(apiCallCapFor(50, 150)).toBe(150);
    expect(apiCallCapFor(200, 150)).toBe(600);
  });

  it("asks each batch for different, under-represented question types", async () => {
    const fake = new FakeProvider([proposal()], () => research());
    setAiProviderForTests(fake);
    const id = await createJob({ ...params, quantity: 4 }, "admin");
    await advanceJob(id, 10_000);
    const first = fake.inputs[0];
    expect(first.typePlan!.length).toBe(first.count);
    expect(new Set(first.typePlan).size).toBe(first.count);
    // The demo bank is full of "what year" and "how many" questions: they are crowded, not planned.
    expect(first.crowdedTypes).toContain("year");
    expect(first.typePlan).not.toContain("year");
  });

  it("uses the source's exact figure instead of the writer's rounded one", async () => {
    const corolla = proposal({ prompt: "How many pounds does a 2024 base-model Toyota Corolla sedan weigh?", answer: 3000, unit: "pounds", scoring_type: "ratio", tolerance: 1.5, question_type: "weight", subject: "corolla weight" });
    const checked: number[] = [];
    setSourceCheckerForTests(async (_url, _excerpt, answer) => {
      checked.push(answer);
      return supported;
    });
    setAiProviderForTests(new FakeProvider([corolla], () => research({ value_in_source: 2955, unit_in_source: "lbs", excerpt: "Curb Weight | 2,955 lbs." })));
    await advanceJob(await createJob(params, "admin"), 10_000);
    const q = await db.one<{ answer: number; verification_notes: { message: string }[] }>("select answer, verification_notes from questions where provenance = 'ai'");
    expect(q!.answer).toBe(2955);
    expect(checked).toEqual([2955]); // the page is checked for the exact figure
    expect(q!.verification_notes.map((n) => n.message).join(" ")).toContain("writer had proposed 3000");
  });

  it("only swaps in the source's number when it's close and the evidence is clean", () => {
    const base = proposal({ answer: 3000, scoring_type: "ratio" });
    expect(sourceExactAnswer(base, research({ value_in_source: 2955 }))).toBe(2955);
    expect(sourceExactAnswer(proposal({ answer: 190, scoring_type: "ratio" }), research({ value_in_source: 189.99 }))).toBe(189.99);
    expect(sourceExactAnswer(proposal({ answer: 80.7, scoring_type: "percent" }), research({ value_in_source: 80.0 }))).toBe(80);
    expect(sourceExactAnswer(base, research({ value_in_source: 2000 }))).toBeNull(); // real disagreement: hold for review
    expect(sourceExactAnswer(base, research({ value_in_source: 2955, verdict: "unclear" }))).toBeNull();
    expect(sourceExactAnswer(base, research({ value_in_source: 2955, matches_wording: false }))).toBeNull();
    expect(sourceExactAnswer(base, research({ value_in_source: 2955, conflicting_sources: true }))).toBeNull();
    expect(sourceExactAnswer(proposal({ answer: 1955, scoring_type: "year" }), research({ value_in_source: 1954 }))).toBeNull();
    expect(sourceExactAnswer(base, research({ value_in_source: 3000 }))).toBeNull(); // already matches
  });

  it("accepts well-supported candidates into the review queue (not auto-published)", async () => {
    setAiProviderForTests(new FakeProvider([proposal()], () => research()));
    const id = await createJob(params, "admin");
    const job = await advanceJob(id, 10_000);
    expect(job!.status).toBe("completed");
    expect(job!.accepted_count).toBe(1);
    const q = await db.one<{ status: string; verification_status: string; provenance: string; source_excerpt: string }>(
      "select status, verification_status, provenance, source_excerpt from questions where provenance = 'ai'",
    );
    expect(q).toMatchObject({ status: "review", verification_status: "auto_passed", provenance: "ai" });
    expect(job!.estimated_cost_usd).toBeGreaterThan(0);
    const log = await db.query("select * from ai_usage");
    expect(log.length).toBe(2);
  });

  it("auto-approves only when the admin enabled it", async () => {
    await updateSettings({ autoApprove: true }, "admin");
    setAiProviderForTests(new FakeProvider([proposal()], () => research()));
    await advanceJob(await createJob(params, "admin"), 10_000);
    const q = await db.one<{ status: string; verified_at: Date }>("select status, verified_at from questions where provenance = 'ai'");
    expect(q!.status).toBe("approved");
    expect(q!.verified_at).toBeTruthy();
  });

  it("holds candidates whose source can't be independently confirmed", async () => {
    await updateSettings({ autoApprove: true }, "admin");
    setSourceCheckerForTests(async () => ({ status: "excerpt_not_found", detail: "The quoted excerpt was not found on the fetched page.", checkedAt: "" }));
    setAiProviderForTests(new FakeProvider([proposal()], () => research()));
    const job = await advanceJob(await createJob(params, "admin"), 10_000);
    expect(job!.held_count).toBe(1);
    const q = await db.one<{ status: string; verification_status: string }>("select status, verification_status from questions where provenance = 'ai'");
    expect(q).toMatchObject({ status: "review", verification_status: "needs_review" });
    // held content is never schedulable
    expect((await eligiblePool(db, false)).length).toBe(0);
  });

  it("holds contradicted, conflicting or unsupported evidence even if a model agrees", async () => {
    setAiProviderForTests(
      new FakeProvider([proposal(), proposal({ prompt: "How many keys does a full-size accordion have on the right side?", subject: "accordion keys", answer: 41 })], (p) =>
        p.answer === 4 ? research({ verdict: "contradicted", value_in_source: 5 }) : research({ verdict: "supported", conflicting_sources: true, value_in_source: 41, excerpt: "has 41 keys on the treble side" }),
      ),
    );
    const job = await advanceJob(await createJob({ ...params, quantity: 2 }, "admin"), 10_000);
    expect(job!.held_count).toBe(2);
    expect(job!.accepted_count).toBe(0);
    const reasons = await db.query<{ reasons: string[] }>("select reasons from generation_candidates order by batch_index");
    expect(reasons[0].reasons.join(" ")).toMatch(/contradicts/);
    expect(reasons[1].reasons.join(" ")).toMatch(/conflict/);
  });

  it("rejects unsafe and duplicate ideas before paying for research", async () => {
    const fake = new FakeProvider(
      [
        proposal({ prompt: "What is the net worth of the richest pop star?", subject: "pop star net worth", category: "entertainment" }),
        proposal({ prompt: "How many keys are on a standard modern piano?", subject: "piano keys", answer: 88, scoring_type: "ratio", tolerance: 1.25 }),
        { prompt: 42, nonsense: true },
      ],
      () => research(),
    );
    setAiProviderForTests(fake);
    const job = await advanceJob(await createJob({ ...params, quantity: 3 }, "admin"), 10_000);
    expect(fake.researchCalls).toBe(0);
    const rows = await db.query<{ status: string; reasons: string[] }>("select status, reasons from generation_candidates order by batch_index");
    expect(rows.slice(0, 3).map((r) => r.status)).toEqual(["rejected", "rejected", "rejected"]);
    expect(rows[0].reasons.join(" ")).toMatch(/net-worth/i);
    expect(rows[1].reasons.join(" ")).toMatch(/Duplicate/);
    expect(rows[2].reasons.join(" ")).toMatch(/structure/);
    // proposals are capped at 2x the target, so the job ends instead of looping
    expect(job!.proposed_count).toBeLessThanOrEqual(6);
    expect(job!.status).toBe("completed");
  });

  it("pauses when the monthly cost limit is reached", async () => {
    await updateSettings({ monthlyCostLimitUsd: 0.06 }, "admin");
    setAiProviderForTests(new FakeProvider([proposal(), proposal({ prompt: "How many legs does an ant have?", subject: "ant legs", answer: 6 })], () => research()));
    const job = await advanceJob(await createJob({ ...params, quantity: 2 }, "admin"), 10_000);
    expect(job!.status).toBe("paused");
    expect(job!.progress_note).toMatch(/cost limit/);
  });

  it("decides with explicit reasons", () => {
    const d = decide(proposal(), research({ source_url: "https://www.reddit.com/r/x" }), supported, []);
    expect(d.status).toBe("held");
    expect(d.reasons.join(" ")).toMatch(/not a reliable reference/);
    expect(decide(proposal(), research({ family_friendly: false }), supported, []).status).toBe("rejected");
    expect(decide(proposal(), research(), supported, []).status).toBe("accepted");
  });
});

describe("production approval gates", () => {
  it("excludes demo content from scheduling when demo content is not allowed", async () => {
    expect((await eligiblePool(db, true)).length).toBeGreaterThan(20);
    expect((await eligiblePool(db, false)).length).toBe(0);
  });

  describe("relaxed auto-approval", () => {
    class CrossCheckingProvider extends FakeProvider {
      crossCalls = 0;
      constructor(proposals: unknown[], researchFor: (p: Proposal) => Research, public independent: number | null) {
        super(proposals, researchFor);
      }
      async crossCheck() {
        this.crossCalls++;
        return { answer: this.independent, usage: [usage("cross_check")] };
      }
    }
    const pageBlocked = async (): Promise<SourceCheck> => ({ status: "inaccessible", detail: "The site blocked automated access.", checkedAt: "" });

    it("approves when research found a source and the independent double-check agrees", async () => {
      await updateSettings({ autoApprove: true, approvalMode: "relaxed" }, "admin");
      setSourceCheckerForTests(pageBlocked);
      const fake = new CrossCheckingProvider([proposal()], () => research(), 4);
      setAiProviderForTests(fake);
      await advanceJob(await createJob(params, "admin"), 10_000);
      expect(fake.crossCalls).toBe(1);
      const q = await db.one<{ status: string; verification_status: string; approved_by: string }>(
        "select status, verification_status, approved_by from questions where provenance = 'ai'",
      );
      expect(q).toMatchObject({ status: "approved", verification_status: "auto_passed", approved_by: "auto-approve" });
    });

    it("sets it aside when the double-check disagrees", async () => {
      await updateSettings({ autoApprove: true, approvalMode: "relaxed" }, "admin");
      setSourceCheckerForTests(pageBlocked);
      setAiProviderForTests(new CrossCheckingProvider([proposal()], () => research(), 9));
      const job = await advanceJob(await createJob(params, "admin"), 10_000);
      expect(job!.held_count).toBe(1);
      const c = await db.one<{ reasons: string[] }>("select reasons from generation_candidates");
      expect(c!.reasons.join(" ")).toMatch(/double-check disagreed/);
      expect((await eligiblePool(db, false)).length).toBe(0);
    });

    it("never runs the double-check when the research itself didn't support the answer", async () => {
      await updateSettings({ autoApprove: true, approvalMode: "relaxed" }, "admin");
      const fake = new CrossCheckingProvider([proposal()], () => research({ verdict: "contradicted", value_in_source: 5 }), 4);
      setAiProviderForTests(fake);
      await advanceJob(await createJob(params, "admin"), 10_000);
      expect(fake.crossCalls).toBe(0);
      expect((await db.one<{ status: string }>("select status from questions where provenance = 'ai'"))!.status).toBe("review");
    });

    it("strict mode ignores the double-check entirely", async () => {
      await updateSettings({ autoApprove: true, approvalMode: "strict" }, "admin");
      setSourceCheckerForTests(pageBlocked);
      const fake = new CrossCheckingProvider([proposal()], () => research(), 4);
      setAiProviderForTests(fake);
      await advanceJob(await createJob(params, "admin"), 10_000);
      expect(fake.crossCalls).toBe(0);
      expect((await db.one<{ status: string }>("select status from questions where provenance = 'ai'"))!.status).toBe("review");
    });
  });

  it("stores fairer (never tighter) tolerances on new questions", async () => {
    setAiProviderForTests(
      new FakeProvider(
        [proposal({ prompt: "How many feet long is a regulation bowling lane, foul line to headpin?", subject: "bowling lane length", answer: 60, unit: "feet", scoring_type: "ratio", tolerance: 1.15, difficulty: "medium" })],
        () => research({ value_in_source: 60, unit_in_source: "feet", excerpt: "A regulation lane is 60 feet from the foul line to the head pin." }),
      ),
    );
    await advanceJob(await createJob(params, "admin"), 10_000);
    expect((await db.one<{ tolerance: number }>("select tolerance from questions where provenance = 'ai'"))!.tolerance).toBe(1.5);
  });
});
