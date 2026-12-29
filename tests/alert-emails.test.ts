import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import { createPgliteDb, runMigrations, setDbForTests, type Db } from "@/lib/db";
import type { Identity } from "@/lib/server/identity";
import type { Proposal, Research } from "@/lib/server/ai/schemas";
import { fakeClock, freshDb, resetClock } from "./support/db";

/** Who is signed in, and work queued with after(). */
const web = vi.hoisted(() => ({ identity: null as Identity | null, after: [] as (() => unknown)[] }));
vi.mock("@/lib/server/identity", () => ({ LOCAL_ADMIN_USER_ID: "local-admin", getIdentity: async () => web.identity }));
vi.mock("next/server", async (original) => ({ ...(await original<typeof import("next/server")>()), after: (fn: () => unknown) => void web.after.push(fn) }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("next/navigation", () => ({ redirect: () => {} }));

import { alertRecipientAction, createJobAction, testEmailAction } from "@/app/admin/actions";
import { POST as advanceRoute } from "@/app/api/admin/jobs/[id]/advance/route";
import { getSettings } from "@/lib/server/admin/settings";
import { advanceJob, createJob, setSourceCheckerForTests } from "@/lib/server/ai/pipeline";
import { AiBillingError, AiError, setAiProviderForTests, type AiProvider } from "@/lib/server/ai/provider";
import { runDailyMaintenance, runJobWorker } from "@/lib/server/automation";
import { alertRecipient, emailStatus, EmailError, flushAdminEmails, KEEP_TRYING_MS, setEmailSenderForTests, type OutgoingEmail } from "@/lib/server/email";
import { notifyAdmin, resolveNotifications } from "@/lib/server/notify";

const ENV_ADDRESS = "fallback@example.com";
const SAVED = "owner@example.com";
const MINUTE = 60_000;
const DAY = 86_400_000;
const admin: Identity = { authUserId: "local-admin", isAnonymous: false, email: null };
const player: Identity = { authUserId: "someone-else", isAnonymous: true, email: null };

let db: Db;
let clock: ReturnType<typeof fakeClock>;
let sent: OutgoingEmail[];
let logged: string;
let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(async () => {
  clock = fakeClock("2026-12-28T06:00:00Z");
  db = await freshDb(false);
  sent = [];
  logged = "";
  web.identity = admin;
  web.after = [];
  vi.stubEnv("ADMIN_ALERT_EMAIL", ENV_ADDRESS);
  vi.stubEnv("RESEND_API_KEY", "");
  vi.stubEnv("ALERT_FROM_EMAIL", "");
  // Nothing here may reach the network.
  fetchMock = vi.fn(async () => {
    throw new Error("unexpected network call");
  });
  vi.stubGlobal("fetch", fetchMock);
  for (const level of ["error", "warn", "log"] as const) vi.spyOn(console, level).mockImplementation((...a) => void (logged += a.join(" ") + "\n"));
  setEmailSenderForTests(async (m) => void sent.push(m));
});
afterEach(async () => {
  setEmailSenderForTests(null);
  setAiProviderForTests(null);
  setSourceCheckerForTests(null);
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  resetClock();
  await db.close();
});

const form = (o: Record<string, string>) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(o)) f.set(k, v);
  return f;
};
const save = (address: string) => alertRecipientAction({}, form({ alertEmail: address }));
const fail = (code: string) => setEmailSenderForTests(async () => Promise.reject(new EmailError(code)));
const works = () => setEmailSenderForTests(async (m) => void sent.push(m));
const alert = (key = "a") => notifyAdmin("job_failed", "error", `Broken: ${key}.`, key);
const outbox = () => db.query<{ attempts: number; sent_at: Date | null; dropped_at: Date | null; lease_token: string | null; last_error: string | null }>("select * from admin_emails order by created_at");

describe("recipient", () => {
  it("uses the saved address first, and the environment one when it's cleared", async () => {
    expect(await alertRecipient()).toEqual({ address: ENV_ADDRESS, source: "env" });
    expect(await save(`  ${SAVED} `)).toEqual({ message: "Saved." });
    expect(await alertRecipient()).toEqual({ address: SAVED, source: "dashboard" });
    await alert();
    await flushAdminEmails();
    expect(sent.map((m) => m.to)).toEqual([SAVED]);

    expect((await save("")).message).toMatch(/ADMIN_ALERT_EMAIL/);
    await alert("b");
    await flushAdminEmails();
    expect(sent[1].to).toBe(ENV_ADDRESS);

    vi.stubEnv("ADMIN_ALERT_EMAIL", "");
    expect((await save("")).message).toMatch(/only show on the dashboard/);
    expect(await alertRecipient()).toEqual({ address: null, source: null });
  });

  it.each(["nope", "a@b", "a@example.com, b@example.com", "a@example.com\nBcc: b@example.com", "Me <a@example.com>", `${"x".repeat(250)}@example.com`])("rejects %j and keeps the old one", async (bad) => {
    await save(SAVED);
    expect((await save(bad)).error).toMatch(/one valid email address/);
    expect((await alertRecipient()).address).toBe(SAVED);
  });

  it("only lets admins save it or send a test", async () => {
    for (const who of [null, player]) {
      web.identity = who;
      await expect(save("evil@example.com")).rejects.toMatchObject({ status: 403 });
      await expect(testEmailAction()).rejects.toMatchObject({ status: 403 });
    }
    expect((await alertRecipient()).address).toBe(ENV_ADDRESS);
    expect(sent).toEqual([]);
  });

  it("keeps addresses out of the history, the outbox, the logs and the general settings", async () => {
    await save(SAVED);
    await alert();
    fail("403 validation_error");
    await flushAdminEmails();
    await save("");
    const audit = await db.query<{ action: string; details: unknown }>("select action, details from audit_log order by id");
    expect(audit).toEqual([
      { action: "update_alert_recipient", details: { recipient: "set" } },
      { action: "update_alert_recipient", details: { recipient: "cleared" } },
    ]);
    const stored = JSON.stringify([await db.query("select * from audit_log"), await outbox(), await getSettings()]);
    for (const a of [SAVED, ENV_ADDRESS]) {
      expect(stored).not.toContain(a);
      expect(logged).not.toContain(a);
    }
    expect(logged).toContain("403 validation_error");
  });

  it("doesn't show or log a database error that quotes the address", async () => {
    setDbForTests({ ...db, tx: async () => Promise.reject(new Error(`bad row (${SAVED})`)) });
    expect((await save(SAVED)).error).toBe("Couldn't save the address. Try again.");
    expect(logged).not.toContain(SAVED);
  });
});

describe("delivery", () => {
  it("does nothing without a recipient or a key, and catches up once they exist", async () => {
    vi.stubEnv("ADMIN_ALERT_EMAIL", "");
    await alert();
    expect(await flushAdminEmails()).toBe(0);
    vi.stubEnv("ADMIN_ALERT_EMAIL", ENV_ADDRESS);
    setEmailSenderForTests(null); // the real sender, without a key
    expect(await flushAdminEmails()).toBe(0);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(await outbox()).toEqual([]);
    works();
    expect(await flushAdminEmails()).toBe(1);
  });

  it("repeats exactly the same email under the same key after an unclear answer", async () => {
    const tried: OutgoingEmail[] = [];
    setEmailSenderForTests(async (m) => {
      tried.push(m);
      if (tried.length === 1) throw new EmailError("timeout");
    });
    await alert();
    expect(await flushAdminEmails()).toBe(0);
    await alert("later"); // must not change the email being retried
    clock.advance(6 * MINUTE);
    expect(await flushAdminEmails()).toBe(2);
    expect(tried.length).toBe(3);
    expect(tried[1]).toEqual(tried[0]);
    expect(tried[2].key).not.toBe(tried[0].key);
    expect(tried[2].text).toMatch(/later/);
  });

  it("uses a new key when the address changes, and retries right away", async () => {
    const tried: OutgoingEmail[] = [];
    setEmailSenderForTests(async (m) => {
      tried.push(m);
      if (m.to === ENV_ADDRESS) throw new EmailError("403 validation_error");
    });
    await alert();
    await flushAdminEmails();
    await save(SAVED);
    expect(await flushAdminEmails()).toBe(1);
    expect(tried[1]).toMatchObject({ to: SAVED, text: tried[0].text });
    expect(tried[1].key).not.toBe(tried[0].key);
  });

  it("waits longer after each failure", async () => {
    fail("500 application_error");
    await alert();
    const attempts = async () => (await outbox())[0].attempts;
    await flushAdminEmails();
    await flushAdminEmails();
    expect(await attempts()).toBe(1);
    clock.advance(5 * MINUTE);
    await flushAdminEmails();
    clock.advance(5 * MINUTE);
    await flushAdminEmails();
    expect(await attempts()).toBe(2);
    clock.advance(5 * MINUTE);
    await flushAdminEmails();
    expect(await attempts()).toBe(3);
  });

  it("survives an outage longer than a day when only the nightly run sends", async () => {
    fail("503 service_unavailable");
    await alert();
    for (let i = 0; i < 3; i++) {
      await flushAdminEmails();
      clock.advance(DAY);
    }
    expect((await emailStatus()).problem).toMatch(/503.*keeps trying/);
    works();
    expect(await flushAdminEmails()).toBe(1);
    expect(await emailStatus()).toMatchObject({ problem: null, lastSentAt: clock.now });
  });

  it("gives up after a week and says so", async () => {
    fail("503");
    await alert();
    await flushAdminEmails();
    clock.advance(KEEP_TRYING_MS);
    works();
    expect(await flushAdminEmails()).toBe(0);
    expect(sent).toEqual([]);
    expect((await outbox())[0].dropped_at).not.toBeNull();
    expect((await emailStatus()).problem).toMatch(/gave up/);
  });

  it("doesn't email a problem that's over", async () => {
    fail("503");
    await alert();
    await flushAdminEmails();
    await resolveNotifications("job_failed");
    clock.advance(DAY);
    works();
    expect(await flushAdminEmails()).toBe(0);
    expect(sent).toEqual([]);
    expect((await emailStatus()).problem).toBeNull();
  });

  it("recovers when the server dies while sending", async () => {
    let started!: () => void;
    const sending = new Promise<void>((r) => (started = r));
    let first: OutgoingEmail | undefined;
    setEmailSenderForTests((m) => {
      first = m;
      started();
      return new Promise(() => {}); // never comes back
    });
    await alert();
    void flushAdminEmails();
    await sending;
    expect(await db.query("select 1 from admin_notifications where emailed_at is not null")).toEqual([]);
    works();
    clock.advance(MINUTE);
    expect(await flushAdminEmails()).toBe(0); // could still be in progress
    clock.advance(5 * MINUTE);
    expect(await flushAdminEmails()).toBe(1);
    expect(sent).toEqual([first]);
  });

  it("retries under the same key when it was sent but couldn't be marked as sent", async () => {
    let broken = false;
    setDbForTests({ ...db, tx: (fn) => (broken ? Promise.reject(new Error(`lost connection ${ENV_ADDRESS}`)) : db.tx(fn)) });
    setEmailSenderForTests(async (m) => {
      sent.push(m);
      broken = sent.length === 1;
    });
    await alert();
    expect(await flushAdminEmails()).toBe(0);
    expect(logged).not.toContain(ENV_ADDRESS);
    broken = false;
    clock.advance(6 * MINUTE);
    expect(await flushAdminEmails()).toBe(1);
    expect(sent[1]).toEqual(sent[0]); // Resend drops the repeat
  });

  it("sends once when several runs overlap", async () => {
    setEmailSenderForTests(async (m) => {
      sent.push(m);
      await new Promise((r) => setTimeout(r, 20));
    });
    await alert("a");
    await alert("b");
    const counts = await Promise.all(Array.from({ length: 6 }, () => flushAdminEmails()));
    expect(sent.length).toBe(1);
    expect(counts.reduce((x, y) => x + y)).toBe(2);
    expect((await outbox()).length).toBe(1);
  });

  it("a sender that was given up on can't undo the retry's success", async () => {
    let failLate!: () => void;
    let started!: () => void;
    const sending = new Promise<void>((r) => (started = r));
    setEmailSenderForTests(() => new Promise((_, reject) => {
      failLate = () => reject(new EmailError("network"));
      started();
    }));
    await alert();
    const slow = flushAdminEmails();
    await sending;
    clock.advance(6 * MINUTE);
    works();
    expect(await flushAdminEmails()).toBe(1);
    failLate();
    await slow;
    expect((await outbox())[0]).toMatchObject({ last_error: null, sent_at: expect.any(Date) });
    expect(await flushAdminEmails()).toBe(0);
  });
});

describe("recipient changes while a worker waits for its claim", () => {
  /** Runs `change` right after the worker's claim comes back, before it sends. */
  const onClaim = (change: () => Promise<unknown>) => {
    let done = false;
    setDbForTests({
      ...db,
      one: async (t: string, p?: unknown[]) => {
        const r = await db.one(t, p);
        if (!done && t.includes("set lease_token = $1")) {
          done = true;
          await change();
        }
        return r;
      },
    } as Db);
  };

  it("changed: only the new address gets it", async () => {
    await save("old@example.com");
    await alert();
    onClaim(() => save(SAVED));
    expect(await flushAdminEmails()).toBe(1);
    expect(sent.map((m) => m.to)).toEqual([SAVED]);
  });

  it("cleared, with an environment address: that one gets it", async () => {
    await save("old@example.com");
    await alert();
    onClaim(() => save(""));
    expect(await flushAdminEmails()).toBe(1);
    expect(sent.map((m) => m.to)).toEqual([ENV_ADDRESS]);
  });

  it("cleared, with no other address: nobody does, and it's still waiting for the next one", async () => {
    vi.stubEnv("ADMIN_ALERT_EMAIL", "");
    await save("old@example.com");
    await alert();
    onClaim(() => save(""));
    expect(await flushAdminEmails()).toBe(0);
    expect(sent).toEqual([]);
    expect((await outbox())[0]).toMatchObject({ attempts: 0, lease_token: null, sent_at: null, last_error: null });
    await save(SAVED);
    expect(await flushAdminEmails()).toBe(1); // no lease or delay left over
    expect(sent.map((m) => m.to)).toEqual([SAVED]);
  });
});

describe("a success that arrives after the lease ran out", () => {
  /** Starts a send that hangs until it's finished by hand. */
  const hanging = async () => {
    let finish!: (e?: Error) => void;
    let started!: () => void;
    const sending = new Promise<void>((r) => (started = r));
    setEmailSenderForTests((m) => new Promise((resolve, reject) => {
      sent.push(m);
      finish = (e) => (e ? reject(e) : resolve());
      started();
    }));
    const result = flushAdminEmails();
    await sending;
    return { finish, result };
  };

  it("leaves a newer worker's claim alone, so that worker's failure is still retried", async () => {
    await save("old@example.com");
    await alert();
    const a = await hanging();
    clock.advance(6 * MINUTE);
    await save(SAVED); // the newer worker sends to someone else: the old success says nothing about this one
    const b = await hanging();
    const claimed = (await outbox())[0];
    a.finish();
    expect(await a.result).toBe(0);
    expect((await outbox())[0]).toEqual(claimed);
    expect(await db.query("select 1 from admin_notifications where emailed_at is not null")).toEqual([]);
    b.finish(new EmailError("503"));
    expect(await b.result).toBe(0);
    works();
    clock.advance(DAY);
    expect(await flushAdminEmails()).toBe(1);
    expect(sent.map((m) => m.to)).toEqual(["old@example.com", SAVED, SAVED]);
  });

  it("counts if nobody else took over", async () => {
    await alert();
    const a = await hanging();
    clock.advance(6 * MINUTE);
    a.finish();
    expect(await a.result).toBe(1);
    clock.advance(DAY);
    expect(await flushAdminEmails()).toBe(0);
    expect(sent.length).toBe(1);
  });
});

describe("upgrading a database that has older alerts", () => {
  /** Apply only the migrations before `stop`, as an earlier version of the app would have. */
  const migrateBefore = async <T,>(stop: string, run: () => Promise<T>) => {
    const all = fs.readdirSync("supabase/migrations") as string[];
    const spy = vi.spyOn(fs, "readdirSync").mockReturnValue(all.filter((f) => f < stop) as never);
    try {
      return await run();
    } finally {
      spy.mockRestore();
    }
  };
  let old: Db;
  beforeEach(async () => {
    old = await migrateBefore("20261228", () => createPgliteDb("memory://"));
    await old.query("insert into admin_notifications (kind, severity, message) values ('job_failed', 'error', 'From before emails existed.')");
    setDbForTests(old);
  });
  afterEach(() => old.close());

  it("doesn't email alerts from before emails existed", async () => {
    await runMigrations(old);
    expect(await flushAdminEmails()).toBe(0);
    expect(sent).toEqual([]);
  });

  it.each(["20261230", "20261231"])("emails open alerts an older version claimed but may not have sent, once (from %s)", async (from) => {
    await migrateBefore(from, () => runMigrations(old));
    // The old code set emailed_at before sending, so these look the same whether or not they arrived.
    await old.query(`insert into admin_notifications (kind, severity, message, emailed_at, created_at, resolved_at) values
      ('job_failed', 'error', 'Claimed and open.', now(), now(), null),
      ('job_failed', 'error', 'Claimed and resolved.', now(), now(), now()),
      ('job_failed', 'error', 'Claimed long ago.', now(), now() - interval '8 days', null)`);
    if (from === "20261231") {
      const e = await old.one<{ id: string }>("insert into admin_emails (subject, body, created_at, next_attempt_at, sent_at) values ('s', 'b', now(), now(), now()) returning id");
      await old.query("insert into admin_notifications (kind, severity, message, emailed_at, email_id) values ('job_failed', 'error', 'Sent by the new code.', now(), $1)", [e!.id]);
    }
    await runMigrations(old);
    expect(await flushAdminEmails()).toBe(1);
    expect(sent[0].text).toMatch(/^- Claimed and open\.\n\n/);
    await runMigrations(old);
    clock.advance(DAY);
    expect(await flushAdminEmails()).toBe(0);
  });
});

describe("Resend requests", () => {
  const KEY = "re_fake_key";
  const answer = (status: number, body: unknown = {}) => fetchMock.mockImplementation(async () => new Response(JSON.stringify(body), { status }));
  beforeEach(() => {
    vi.stubEnv("RESEND_API_KEY", KEY);
    setEmailSenderForTests(null);
  });

  it("sends the key, recipient and idempotency key", async () => {
    answer(200, { id: "x" });
    await alert();
    expect(await flushAdminEmails()).toBe(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://api.resend.com/emails");
    expect(init.headers.Authorization).toBe(`Bearer ${KEY}`);
    expect(init.headers["Idempotency-Key"]).toMatch(/^[0-9a-f-]{36}\/[0-9a-f]{32}$/);
    expect(JSON.parse(init.body)).toMatchObject({ to: [ENV_ADDRESS], text: expect.stringContaining("Broken: a.") });
  });

  it.each([
    [401, "missing_api_key", /RESEND_API_KEY/],
    [403, "validation_error", /shared sender/],
    [429, "daily_quota_exceeded", /quota/],
    [409, "concurrent_idempotent_requests", /409 concurrent/],
    [500, "application_error", /500/],
  ])("keeps the alert after HTTP %i %s, without repeating Resend's text", async (status, name, hint) => {
    answer(status, { name, message: `Not allowed: ${ENV_ADDRESS}` });
    await alert();
    expect(await flushAdminEmails()).toBe(0);
    expect((await outbox())[0]).toMatchObject({ last_error: `${status} ${name}`, sent_at: null });
    expect((await emailStatus()).problem).toMatch(hint);
    const shown = (await testEmailAction()).error!;
    expect(shown).toMatch(hint);
    for (const secret of [ENV_ADDRESS, KEY]) expect(logged + shown).not.toContain(secret);
    answer(200);
    clock.advance(6 * MINUTE);
    expect(await flushAdminEmails()).toBe(1);
  });

  it("treats timeouts and dropped connections as unclear, and ignores odd error bodies", async () => {
    fetchMock.mockRejectedValueOnce(new DOMException("t", "TimeoutError"));
    expect((await testEmailAction()).error).toMatch(/may or may not/);
    fetchMock.mockRejectedValueOnce(new TypeError(`fetch failed for ${ENV_ADDRESS}`));
    expect((await testEmailAction()).error).toMatch(/may or may not/);
    fetchMock.mockResolvedValueOnce(new Response("<html>", { status: 502 }));
    expect((await testEmailAction()).error).toMatch(/\(502\)/);
    answer(400, { name: ENV_ADDRESS });
    expect((await testEmailAction()).error).toMatch(/\(400\)/);
  });

  it("test email: goes to the saved address, and explains what's missing", async () => {
    answer(200);
    await save(SAVED);
    expect((await testEmailAction()).message).toMatch(/accepted/);
    expect(JSON.parse(fetchMock.mock.calls[0][1].body).to).toEqual([SAVED]);
    vi.stubEnv("RESEND_API_KEY", "");
    expect((await testEmailAction()).error).toMatch(/RESEND_API_KEY/);
    vi.stubEnv("RESEND_API_KEY", KEY);
    vi.stubEnv("ADMIN_ALERT_EMAIL", "");
    await save("");
    expect((await testEmailAction()).error).toMatch(/Save an email address/);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe("with autopilot off", () => {
  let n = 0;
  let broke = false; // no credits
  let dry = false; // has one idea, then none
  let broken = false; // rejects every request
  const usage = [{ purpose: "x", model: "fake", inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, webSearches: 0, costUsd: 0.001 }];
  const SUBJECTS = ["walrus tusks", "piano keys", "comet orbit", "lighthouse steps", "saffron threads", "glacier depth"];
  const ai: AiProvider = {
    name: "fake",
    model: "fake",
    async propose({ count }) {
      if (broken) throw new AiError("The AI request was rejected.", [], false);
      const proposals = Array.from({ length: dry ? (n ? 0 : 1) : count }, (): Proposal => {
        const subject = SUBJECTS[n++ % SUBJECTS.length];
        return {
          prompt: `How many ${subject} are there?`, answer: 50 + n * 13, unit: "things", category: "everyday", difficulty: "medium", scoring_type: "ratio", question_type: "count", tolerance: 1.6,
          allow_decimal: false, allow_negative: false, explanation: "Wow.", subject, reference_period: null, why_estimable: "", suggested_source_url: null,
        };
      });
      return { proposals, usage };
    },
    async finalReview(p) {
      return { review: { ok: true, problem: "", explanation: p.explanation }, usage };
    },
    async research(p) {
      if (broke) throw new AiBillingError();
      const research: Research = {
        verdict: "supported", source_url: "https://example.org/x", source_title: "X", source_type: "primary", excerpt: `The total is ${p.answer} things.`, value_in_source: p.answer,
        unit_in_source: "things", reference_period: null, player_period: null, components: [], combine: "none", matches_wording: true, ambiguity_notes: "", is_ambiguous: false,
        family_friendly: true, suggested_difficulty: "medium", conflicting_sources: false, notes: "",
      };
      return { research, usage };
    },
  };
  beforeEach(async () => {
    broke = dry = broken = false;
    n = 0;
    setAiProviderForTests(ai);
    setSourceCheckerForTests(async () => ({ status: "supported", detail: "ok", checkedAt: "" }));
    expect(await getSettings()).toMatchObject({ autoGenerate: false, autoApprove: false, autoSchedule: false });
  });
  const runAfter = async () => {
    for (const fn of web.after.splice(0)) await fn();
  };
  const params = { quantity: 2, categories: [], difficulty: { easy: 40, medium: 40, hard: 20 }, instructions: "" };

  it("emails as soon as a batch started in the admin is ready to review", async () => {
    await createJobAction({}, form({ quantity: "2", easy: "40", medium: "40", hard: "20", instructions: "" }));
    expect(sent).toEqual([]);
    await runAfter();
    expect(sent.length).toBe(1);
    expect(sent[0].text).toMatch(/new AI question\(s\) are ready for you to review/);
    expect(await db.query("select 1 from questions where status = 'approved'")).toEqual([]);
    await runJobWorker();
    expect(sent.length).toBe(1);
  });

  it("emails from the batch page when credits run out, and a mail failure doesn't break the batch", async () => {
    broke = true;
    const id = await createJob(params, "admin");
    fail("503");
    const call = () => advanceRoute(new Request("http://localhost", { method: "POST" }), { params: Promise.resolve({ id }) });
    const res = await call();
    expect(await res.json()).toEqual({ status: "paused" });
    await runAfter();
    expect(sent).toEqual([]);
    works();
    clock.advance(10 * MINUTE);
    await runJobWorker();
    expect(sent[0].subject).toMatch(/AI credits ran out/);

    web.identity = player;
    expect((await call()).status).toBe(403);
    expect(web.after).toEqual([]);
  });

  /** A database whose server dies the moment an alert is about to be saved. */
  const dieOnAlert = () => {
    let dead = false;
    const guard = <T extends { query: Db["query"]; one: Db["one"] }>(x: T): T => {
      const wrap = (fn: Db["query"]) => ((t: string, p?: unknown[]) => {
        if (t.includes("insert into admin_notifications")) dead = true;
        return dead ? Promise.reject(new Error("server died")) : fn(t, p);
      }) as Db["query"];
      return { ...x, query: wrap(x.query), one: wrap(x.one as never) as never };
    };
    setDbForTests({ ...guard(db), tx: (fn) => (dead ? Promise.reject(new Error("server died")) : db.tx((sql) => fn(guard(sql)))) });
  };

  it.each([
    ["finishes", /ready for you to review/, async () => {}],
    ["runs out of credits", /credits ran out/, async () => void (broke = true)],
    ["finds no new ideas", /ready for you to review/, async () => void (dry = true)],
    ["fails", /Generation job failed/, async () => void (broken = true)],
  ])("a crash as a batch %s can't lose its alert", async (_what, expected, setup) => {
    await setup();
    const id = await createJob(params, "admin");
    dieOnAlert();
    await advanceJob(id, 10_000).catch(() => {});
    setDbForTests(db);
    // Never "stopped" without its alert: it's still open, so the next run stops it properly.
    expect(await db.one("select status from generation_jobs where id = $1", [id])).toEqual({ status: "running" });
    expect(await db.query("select 1 from admin_notifications")).toEqual([]);
    await db.query("update generation_jobs set lease_until = '2020-01-01' where id = $1", [id]); // the dead server's lease runs out
    await runJobWorker();
    expect(sent.length).toBe(1);
    expect(sent[0].text).toMatch(expected);
    await runJobWorker();
    expect(sent.length).toBe(1);
  });

  it("the nightly run emails low stock and a missing game, and generates nothing", async () => {
    await runDailyMaintenance();
    expect(sent.length).toBe(1);
    expect(sent[0].text).toMatch(/No challenge could be assembled/);
    expect(sent[0].text).toMatch(/Approved inventory covers about 0 day/);
    expect(await db.query("select 1 from generation_jobs")).toEqual([]);
    clock.advance(10 * MINUTE);
    await runJobWorker();
    expect(sent.length).toBe(1);
  });

  it("still emails when a nightly step breaks", async () => {
    await alert();
    const query = db.query;
    setDbForTests({ ...db, query: (t, p) => (t.includes("rate_limits") ? Promise.reject(new Error("boom")) : query(t, p)) } as Db);
    await expect(runDailyMaintenance()).rejects.toThrow("boom");
    expect(sent.length).toBe(1);
  });

  it("doesn't email player reports", async () => {
    await notifyAdmin("player_report", "warning", "A player reported something.", "r");
    expect(await flushAdminEmails()).toBe(0);
  });
});
