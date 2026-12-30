import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Db } from "@/lib/db";
import { runContentChecks, wordingChecks, type QuestionDraft } from "@/lib/content-checks";
import { pickReplacement, type PoolQuestion } from "@/lib/scheduler";
import { approveQuestion, createManualQuestion, setQuestionStatus, updateQuestion, type SaveInput } from "@/lib/server/admin/questions";
import { updateSettings } from "@/lib/server/admin/settings";
import { advanceJob, createJob, decide, relaxedBlockers, reverifyCandidate, setSourceCheckerForTests } from "@/lib/server/ai/pipeline";
import { setAiProviderForTests, type AiProvider, type CallUsage } from "@/lib/server/ai/provider";
import type { Proposal, Research } from "@/lib/server/ai/schemas";
import { fillSchedule, getPlayableChallenge, today } from "@/lib/server/challenges";
import { textMentionsNumber, type SourceCheck } from "@/lib/server/source-check";
import { factIndex, sameFact } from "@/lib/similarity";
import { fakeClock, freshDb, resetClock } from "./support/db";

const usage = (purpose: string): CallUsage => ({ purpose, model: "fake", inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, webSearches: 0, costUsd: 0.01 });
const ok: SourceCheck = { status: "supported", detail: "ok", checkedAt: "" };

const proposal = (over: Partial<Proposal> = {}): Proposal => ({
  prompt: "How many times does a hummingbird's heart beat in one minute of flight?", answer: 1200, unit: "beats", category: "animals", difficulty: "hard",
  scoring_type: "ratio", question_type: "count", tolerance: 2, allow_decimal: false, allow_negative: false, explanation: "Twenty times a second.",
  subject: "hummingbird heart rate", reference_period: null, why_estimable: "", suggested_source_url: null, ...over,
});
const research = (over: Partial<Research> = {}): Research => ({
  verdict: "supported", source_url: "https://example.org/birds", source_title: "Birds", source_type: "primary",
  excerpt: "In flight a hummingbird's heart beats 1,200 times per minute.", value_in_source: 1200, unit_in_source: "beats", reference_period: null,
  player_period: null, components: [], combine: "none", matches_wording: true, ambiguity_notes: "", is_ambiguous: false, family_friendly: true,
  suggested_difficulty: "hard", conflicting_sources: false, notes: "", ...over,
});

class Fake implements AiProvider {
  name = "fake";
  model = "fake";
  avoid: string[][] = [];
  constructor(public proposals: unknown[], public onResearch: (p: Proposal) => Promise<Research> | Research = () => research()) {}
  async propose(input: { count: number; avoidSubjects: string[] }) {
    this.avoid.push(input.avoidSubjects);
    return { proposals: this.proposals.splice(0, input.count), usage: [usage("propose")] };
  }
  async finalReview(p: Proposal) {
    return { review: { ok: true, problem: "", explanation: p.explanation }, usage: [usage("final_review")] };
  }
  async research(p: Proposal) {
    return { research: await this.onResearch(p), usage: [usage("research")] };
  }
}

const manual = (over: Partial<SaveInput> = {}): SaveInput => ({
  prompt: "How many feet tall is the Gateway Arch in St. Louis?", answer: 630, unit: "feet", category: "geography", difficulty: "medium", scoringType: "ratio",
  tolerance: 1.5, allowDecimal: false, allowNegative: false, explanation: "As tall as it is wide.", sourceUrl: "https://example.org/arch", sourceTitle: "Arch",
  sourceExcerpt: "The Arch is 630 feet tall.", referencePeriod: null, subject: "gateway arch height", ...over,
});
const sure = { confirmedSource: true, acknowledgeWarnings: false };
const params = { quantity: 1, categories: [], difficulty: { easy: 40, medium: 40, hard: 20 }, instructions: "" };

describe("factual checks", () => {
  it("requires calendar years to match exactly", () => {
    const p = proposal({ prompt: "In what year did the first crewed Moon landing happen?", answer: 1969, scoring_type: "year", question_type: "year", unit: "" });
    const r = research({ value_in_source: 1975, excerpt: "It happened in 1975 according to this page." });
    expect(decide(p, r, ok, []).status).toBe("held");
    expect(relaxedBlockers(p, r).join(" ")).toMatch(/doesn't match the answer/);
    expect(wordingChecks({ prompt: p.prompt, answer: 1969, scoringType: "year", unit: "", category: "science", sourceExcerpt: r.excerpt, referencePeriod: null }).map((c) => c.code)).toContain("excerpt_number");
  });

  it("relaxed mode forgives an unreadable page, not contrary evidence", () => {
    const src = (status: SourceCheck["status"]): SourceCheck => ({ status, detail: "", checkedAt: "" });
    expect(relaxedBlockers(proposal(), research(), src("inaccessible"))).toEqual([]);
    expect(relaxedBlockers(proposal(), research({ matches_wording: false }), src("inaccessible"))).not.toEqual([]);
    expect(relaxedBlockers(proposal(), research(), src("excerpt_not_found"))).not.toEqual([]);
    expect(relaxedBlockers(proposal(), research(), src("number_not_in_excerpt"))).not.toEqual([]);
  });

  it("flags relative time even with a reference period", () => {
    const d: QuestionDraft = { ...manual(), prompt: "How many teams are currently in the NFL?", referencePeriod: "2026" };
    expect(runContentChecks(d).map((c) => c.code)).toContain("relative_time");
    expect(relaxedBlockers(proposal({ prompt: "How many times does it currently beat?" }), research()).join(" ")).toMatch(/relative time/);
  });

  it("only finds whole numbers and words, with the right sign and rounding", () => {
    expect(textMentionsNumber("it runs 124.5 minutes", 124)).toBe(false);
    expect(textMentionsNumber("it runs 124.", 124)).toBe(true);
    expect(textMentionsNumber("it often rains", 10)).toBe(false);
    expect(textMentionsNumber("twenty-one players", 1)).toBe(false);
    expect(textMentionsNumber("it is 12.3 miles", 12.34)).toBe(false);
    expect(textMentionsNumber("it costs $12.50", 12.5)).toBe(true);
    expect(textMentionsNumber("5 more visitors", 5_000_000)).toBe(false);
    expect(textMentionsNumber("8.85 million visitors", 8_848_392)).toBe(true);
    expect(textMentionsNumber("a record of 40 degrees", -40)).toBe(false);
    expect(textMentionsNumber("a record of −40 degrees", -40)).toBe(true);
    expect(textMentionsNumber("40 degrees below zero", -40)).toBe(true);
  });
});

describe("same fact, different words", () => {
  it("recognizes a measurement across units without banning the animal or the metric", () => {
    const old = { prompt: "What is the top sprint speed of a cheetah, in miles per hour?", subject: "cheetah speed top", answer: 70 };
    const seen = factIndex([old]);
    expect(seen.match({ prompt: "How fast can cheetahs run in km/h?", subject: "big cat sprint", answer: 110 })).toBe(old);
    expect(seen.match({ prompt: "What does a cheetah weigh?", subject: "cheetah weight", answer: 70 })).toBeUndefined();
    expect(seen.match({ prompt: "How fast can a lion run?", subject: "lion speed", answer: 50 })).toBeUndefined();
    expect(factIndex([{ prompt: "How tall is Mount Everest in feet?", subject: "everest height", answer: 29032 }])
      .match({ prompt: "What is the elevation of Mount Everest in meters?", subject: "himalayan summit", answer: 8849 })).toBeDefined();
  });

  it("needs the answers to agree", () => {
    const a = { prompt: "How many steps lead to the top of the Eiffel Tower?", subject: "eiffel tower steps", answer: 1665 };
    expect(sameFact(a, { prompt: "Climbing the Eiffel Tower, how many stairs is it to the top?", subject: "paris stairs", answer: 1665 })).toBe(true);
    expect(sameFact(a, { prompt: "How many feet tall is the Eiffel Tower to its tip?", subject: "eiffel tower height", answer: 1083 })).toBe(false);
    expect(sameFact({ prompt: "How many strings does a violin have?", subject: "violin strings", answer: 4 }, { prompt: "How many strings does a ukulele have?", subject: "ukulele strings", answer: 4 })).toBe(false);
  });

  it("never picks a replacement that repeats the day", () => {
    const q = (id: string, prompt: string, subjectKey: string): PoolQuestion => ({ id, prompt, subjectKey, category: "animals", difficulty: "easy", type: "count" });
    const day = [q("a", "How many teeth does an adult dog have?", "dog teeth")];
    expect(pickReplacement([q("b", "How many teeth does a dog have as an adult?", "adult dog teeth")], { difficulty: "easy", day, seed: "s" })).toBeNull();
  });
});

describe("with a database", () => {
  let db: Db;
  beforeEach(async () => {
    fakeClock("2026-11-11T20:00:00Z");
    db = await freshDb();
    setSourceCheckerForTests(async () => ok);
  });
  afterEach(async () => {
    setAiProviderForTests(null);
    setSourceCheckerForTests(null);
    resetClock();
    await db.close();
  });
  const aiQuestions = () => db.query<{ id: string; status: string; candidate_id: string }>("select id, status, candidate_id from questions where provenance = 'ai'");

  it("rejects a reworded speed question before paying for research", async () => {
    await createManualQuestion(manual({ prompt: "What is the top sprint speed of a cheetah, in miles per hour?", subject: "cheetah top speed", answer: 70, unit: "mph" }), "admin");
    let researched = false;
    setAiProviderForTests(new Fake([proposal({ prompt: "How fast can cheetahs run in km/h?", subject: "land animal sprint", answer: 110, unit: "km/h" })], () => {
      researched = true;
      return research();
    }));
    const job = await advanceJob(await createJob(params, "admin"), 10_000);
    expect(job!.rejected_count).toBe(1);
    expect(researched).toBe(false);
  });

  it("rechecks duplicates when saving, in case another job saved the fact during research", async () => {
    await updateSettings({ autoApprove: true }, "admin");
    setAiProviderForTests(new Fake([proposal()], async () => {
      await createManualQuestion(manual({ prompt: "A flying hummingbird's heart beats how many times in one minute?", answer: 1200, unit: "beats", subject: "hummingbird pulse" }), "admin");
      return research();
    }));
    const job = await advanceJob(await createJob(params, "admin"), 10_000);
    expect(job!.rejected_count).toBe(1);
    expect(await aiQuestions()).toEqual([]);
  });

  it("doesn't bring back a rejected idea, but can re-verify it on request", async () => {
    setAiProviderForTests(new Fake([proposal()]));
    await advanceJob(await createJob(params, "admin"), 10_000);
    const [q] = await aiQuestions();
    await setQuestionStatus(q.id, "rejected", "admin");

    const again = new Fake([proposal()]);
    setAiProviderForTests(again);
    const job = await advanceJob(await createJob(params, "admin"), 10_000);
    expect(job!.rejected_count).toBe(1);
    expect(again.avoid[0].join("\n")).toContain("hummingbird");
    expect((await aiQuestions()).length).toBe(1);

    await advanceJob(await reverifyCandidate(q.candidate_id, "admin"), 10_000);
    expect((await aiQuestions()).map((r) => r.status).sort()).toEqual(["rejected", "review"]);
  });

  it("won't approve a copy of an archived question, and asks about similar ones", async () => {
    const first = await createManualQuestion(manual(), "admin");
    await approveQuestion(first, "admin", sure);
    await setQuestionStatus(first, "archived", "admin");
    const copy = await createManualQuestion(manual(), "admin");
    await expect(approveQuestion(copy, "admin", { ...sure, acknowledgeWarnings: true })).rejects.toMatchObject({ code: "duplicate" });

    const near = await createManualQuestion(manual({ prompt: "How many feet wide is the Gateway Arch in St. Louis?", subject: "gateway arch width at base" }), "admin");
    await expect(approveQuestion(near, "admin", sure)).rejects.toMatchObject({ code: "warnings" });
    await approveQuestion(near, "admin", { ...sure, acknowledgeWarnings: true });
  });

  it("lets an updated fact replace an archived one on the same subject, once acknowledged", async () => {
    const population = (year: string, answer: number) =>
      manual({ prompt: `How many people lived in Springfield, Illinois in ${year}?`, answer, unit: "people", subject: "springfield population", sourceExcerpt: `The ${year} population was ${answer}.`, referencePeriod: year });
    const old = await createManualQuestion(population("2025", 112000), "admin");
    await approveQuestion(old, "admin", sure);
    await setQuestionStatus(old, "archived", "admin");

    const updated = await createManualQuestion(population("2026", 111000), "admin");
    await expect(approveQuestion(updated, "admin", sure)).rejects.toMatchObject({ code: "warnings" });
    await approveQuestion(updated, "admin", { ...sure, acknowledgeWarnings: true });
    expect((await db.one<{ status: string }>("select status from questions where id = $1", [updated]))!.status).toBe("approved");

    // The old fact itself, reworded, is still a copy.
    const copy = await createManualQuestion({ ...population("2025", 112000), prompt: "What was the 2025 population of Springfield, Illinois?" }, "admin");
    await expect(approveQuestion(copy, "admin", { ...sure, acknowledgeWarnings: true })).rejects.toMatchObject({ code: "duplicate" });
  });

  it("sends an approved question back to review when its period changes", async () => {
    const id = await createManualQuestion(manual({ referencePeriod: "2025" }), "admin");
    await approveQuestion(id, "admin", sure);
    await updateQuestion(id, manual({ referencePeriod: "2025", explanation: "New words." }), "admin");
    const status = async () => (await db.one<{ status: string; verified_at: Date | null }>("select status, verified_at from questions where id = $1", [id]))!;
    expect((await status()).status).toBe("approved");
    await updateQuestion(id, manual({ referencePeriod: "2026" }), "admin");
    expect(await status()).toEqual({ status: "review", verified_at: null });
  });

  it("keeps the slot and alerts the admin when the only spare repeats a fact", async () => {
    const day = today();
    await fillSchedule(day, 1, "admin");
    const slots = await db.query<{ challenge_id: string; question_id: string }>("select challenge_id, question_id from challenge_questions order by position");
    await db.query("update questions set status = 'archived' where id <> all($1::uuid[])", [slots.map((s) => s.question_id)]);
    // The only spare is a rewording of Q1; Q5 drops out.
    await db.query(
      `insert into questions (prompt, answer, unit, category, difficulty, scoring_type, tolerance, subject_key, normalized_prompt, status, provenance, is_demo)
       select prompt || ' (again)', answer, unit, category, difficulty, scoring_type, tolerance, subject_key, normalized_prompt || ' again', 'approved', 'demo', true from questions where id = $1`,
      [slots[0].question_id],
    );
    await db.query("update questions set status = 'review' where id = $1", [slots[4].question_id]);
    expect(await getPlayableChallenge(day)).toBeNull();
    expect(await db.one("select 1 from admin_notifications where kind = 'publish_failed'")).toBeTruthy();
    expect(await db.one("select question_id from challenge_questions where position = 5")).toMatchObject({ question_id: slots[4].question_id });
  });
});
