import "server-only";
import crypto from "node:crypto";
import { z } from "zod";
import { GAME_TITLE } from "@/config/game";
import { getDb, type Db } from "@/lib/db";
import { env } from "@/lib/env";
import { now } from "@/lib/server/clock";
import { ApiError } from "@/lib/server/errors";
import { audit } from "@/lib/server/notify";

/**
 * Alert emails to the admin, through Resend.
 *
 * Alerts are often written inside transactions, so sending is a separate step
 * (flushAdminEmails). Each email is saved in admin_emails first and only marked
 * sent once Resend accepts it, so a crash or outage at any point means a retry,
 * not a lost alert. Retries repeat the exact same request under the same
 * idempotency key: Resend remembers keys for 24 hours and won't send it twice.
 * After that, a repeat of an email whose first answer got lost could arrive
 * twice; that is preferred over losing it.
 *
 * Addresses are never logged, audited or put in error messages.
 */

/** Notifications worth an email: ones that need the admin, or the game may run out. */
export const EMAILED_KINDS = [
  "ai_credits", "budget", "ai_missing", "job_failed", "inventory_low", "schedule_gap", "replace_stuck", "no_challenge", "publish_failed", "review_ready",
];

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const SEND_TIMEOUT_MS = 10_000;
/** Longer than a send can take, so nobody else picks up an email that's still being sent. */
const LEASE_MS = 5 * MINUTE;
/** Unsent alerts are worth emailing for this long, whether they were never tried or kept failing. */
export const KEEP_TRYING_MS = 7 * DAY;
const MAX_PER_RUN = 3;

/** Wait after the nth failure. The first is shorter than the worker's 10-minute rhythm, so its next run retries. */
function retryDelay(attempts: number): number {
  return Math.min(5 * MINUTE * 2 ** Math.max(0, attempts - 1), 6 * 60 * MINUTE);
}

// --- recipient ----------------------------------------------------------------

const RecipientSchema = z.email().max(254);

export interface AlertRecipient {
  address: string | null;
  /** dashboard: saved in Settings. env: ADMIN_ALERT_EMAIL. */
  source: "dashboard" | "env" | null;
}

export async function alertRecipient(): Promise<AlertRecipient> {
  const saved = (await (await getDb()).one<{ alert_email: string | null }>("select alert_email from app_settings where id"))?.alert_email;
  if (saved) return { address: saved, source: "dashboard" };
  return env.adminAlertEmail ? { address: env.adminAlertEmail, source: "env" } : { address: null, source: null };
}

/** Save who gets alert emails; blank goes back to ADMIN_ALERT_EMAIL. The audit log notes that it changed, not the address. */
export async function saveAlertRecipient(raw: string, actor: string): Promise<AlertRecipient> {
  const address = raw.trim();
  if (address && !RecipientSchema.safeParse(address).success) throw new ApiError(400, "invalid_email", "Enter one valid email address, like name@example.com.");
  const db = await getDb();
  await db.tx(async (sql) => {
    await sql.query("update app_settings set alert_email = $1 where id", [address || null]);
    // Emails stuck on a bad address shouldn't wait out their delay.
    await sql.query("update admin_emails set next_attempt_at = $1 where sent_at is null and dropped_at is null", [now()]);
    await audit(actor, "update_alert_recipient", "app_settings", null, { recipient: address ? "set" : "cleared" }, sql);
  });
  return alertRecipient();
}

export interface EmailStatus extends AlertRecipient {
  /** RESEND_API_KEY is set. */
  hasKey: boolean;
  /** Sending from Resend's shared address, which only reaches the Resend account's own address. */
  sharedSender: boolean;
  ready: boolean;
  lastSentAt: Date | null;
  /** Why the newest email hasn't gone out, if anything failed since the last one that did. */
  problem: string | null;
}

export async function emailStatus(): Promise<EmailStatus> {
  const db = await getDb();
  const to = await alertRecipient();
  const sent = await db.one<{ at: Date | null }>("select max(sent_at) as at from admin_emails");
  const failed = await db.one<{ last_error: string; gave_up: boolean }>(
    `select last_error, dropped_at is not null as gave_up from admin_emails where sent_at is null and last_error is not null
        and created_at > coalesce((select max(created_at) from admin_emails where sent_at is not null), '-infinity')
      order by created_at desc limit 1`,
  );
  return {
    ...to,
    hasKey: Boolean(env.resendApiKey),
    sharedSender: env.alertFromEmail.endsWith("@resend.dev"),
    ready: Boolean(env.resendApiKey && to.address),
    lastSentAt: sent?.at ?? null,
    problem: failed ? `${explain(failed.last_error)} ${failed.gave_up ? "It gave up after a week." : "It keeps trying for a week."}` : null,
  };
}

// --- sending --------------------------------------------------------------------

export interface OutgoingEmail {
  to: string;
  subject: string;
  text: string;
  /** Same key + same content = the same email, however often it's requested. */
  key: string;
}
type Sender = (m: OutgoingEmail) => Promise<void>;

/** `code` is safe to store and show: an HTTP status plus Resend's error name, or "timeout" / "network". */
export class EmailError extends Error {
  constructor(public code: string) {
    super(explain(code));
  }
}

function explain(code: string): string {
  if (code === "timeout") return "Resend didn't answer in time, so it may or may not have been sent.";
  if (code === "network") return "The connection to Resend failed, so it may or may not have been sent.";
  if (code.startsWith("401") || code.includes("api_key")) return `Resend refused the API key (${code}). Check RESEND_API_KEY.`;
  if (code.startsWith("403")) return `Resend refused to send (${code}). Its shared sender only delivers to your own Resend account's address; others need a verified domain and ALERT_FROM_EMAIL.`;
  if (code.includes("quota")) return `Resend's sending quota is used up (${code}).`;
  if (/^\d/.test(code)) return `Resend answered with an error (${code}).`;
  return "Sending failed.";
}

const sendWithResend: Sender = async (m) => {
  const body = JSON.stringify({ from: `${GAME_TITLE} <${env.alertFromEmail}>`, to: [m.to], subject: m.subject, text: m.text });
  let res: Response;
  try {
    res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${env.resendApiKey}`, "Content-Type": "application/json", "Idempotency-Key": m.key },
      body,
      signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
    });
  } catch (e) {
    throw new EmailError(e instanceof Error && e.name === "TimeoutError" ? "timeout" : "network");
  }
  if (res.ok) return;
  // Resend's message can quote addresses; its error name can't.
  const name = await res.json().then((j: { name?: unknown }) => j?.name).catch(() => null);
  throw new EmailError(typeof name === "string" && /^[a-z_]{1,60}$/.test(name) ? `${res.status} ${name}` : String(res.status));
};

let override: Sender | null = null;
export function setEmailSenderForTests(fn: Sender | null): void {
  override = fn;
}

async function send(id: string, to: string, subject: string, text: string): Promise<void> {
  // The key covers everything that's sent: Resend rejects a known key with new content (say, a corrected address).
  const digest = crypto.createHash("sha256").update(JSON.stringify([env.alertFromEmail, to, subject, text])).digest("hex").slice(0, 32);
  await (override ?? sendWithResend)({ to, subject, text, key: `${id}/${digest}` });
}

function adminUrl(): string {
  const explicit = process.env.NEXT_PUBLIC_APP_URL?.trim().replace(/\/$/, "");
  const vercel = process.env.VERCEL_PROJECT_PRODUCTION_URL?.trim();
  const site = explicit || (vercel ? `https://${vercel}` : "");
  return site ? `${site}/admin` : "Open the admin dashboard for details.";
}

/** Where to send, or null when emails aren't set up. */
async function destination(): Promise<string | null> {
  if (!override && !env.resendApiKey) return null;
  return (await alertRecipient()).address;
}

export async function sendTestEmail(): Promise<void> {
  if (!override && !env.resendApiKey) throw new ApiError(400, "email_not_configured", "RESEND_API_KEY isn't set on the server.");
  const { address } = await alertRecipient();
  if (!address) throw new ApiError(400, "no_recipient", "Save an email address first.");
  await send(crypto.randomUUID(), address, `${GAME_TITLE}: test email`, `Alert emails are working. You'll hear from us when questions run low, AI credits run out, or a day can't be filled.\n\n${adminUrl()}`);
}

/** Put open alerts that aren't in an email yet into one new email. */
async function queueEmail(db: Db): Promise<void> {
  await db.tx(async (sql) => {
    // skip locked: an overlapping run leaves these to us.
    const rows = await sql.query<{ id: string; severity: string; message: string }>(
      `select id, severity, message from admin_notifications
        where emailed_at is null and email_id is null and resolved_at is null and kind = any($1::text[]) and created_at > $2
        order by case severity when 'error' then 0 when 'warning' then 1 else 2 end, created_at
        for update skip locked`,
      [EMAILED_KINDS, new Date(now().getTime() - KEEP_TRYING_MS)],
    );
    if (!rows.length) return;
    const subject = rows.length === 1 ? `${GAME_TITLE}: ${rows[0].message.split(/(?<=[.!?]) /)[0].slice(0, 110)}` : `${GAME_TITLE}: ${rows.length} things need a look`;
    const email = await sql.one<{ id: string }>("insert into admin_emails (subject, body, created_at, next_attempt_at) values ($1, $2, $3, $3) returning id", [
      subject,
      `${rows.map((r) => `- ${r.message}`).join("\n")}\n\n${adminUrl()}`,
      now(),
    ]);
    await sql.query("update admin_notifications set email_id = $1 where id = any($2::uuid[])", [email!.id, rows.map((r) => r.id)]);
  });
}

/** Take the next email that's due, for this sender only. */
async function claimEmail(db: Db, token: string): Promise<{ id: string; subject: string; body: string; attempts: number } | null> {
  return db.one(
    `update admin_emails set lease_token = $1, lease_until = $2, attempts = attempts + 1
      where id = (select id from admin_emails
                   where sent_at is null and dropped_at is null and next_attempt_at <= $3 and (lease_until is null or lease_until <= $3)
                   order by created_at limit 1 for update skip locked)
      returning id, subject, body, attempts`,
    [token, new Date(now().getTime() + LEASE_MS), now()],
  );
}

/**
 * Email open alerts that haven't been emailed yet, as one message, and retry
 * earlier ones that are due. Safe to call from several places at once. Never
 * throws: a mail problem mustn't break the work that raised the alert.
 * Returns how many alerts were emailed.
 */
export async function flushAdminEmails(): Promise<number> {
  let count = 0;
  try {
    if (!(await destination())) return 0;
    const db = await getDb();
    // Not needed any more (every alert in it was dealt with), or too old.
    await db.query(
      `update admin_emails e set dropped_at = $1, last_error = case when e.created_at <= $2 then e.last_error end
        where sent_at is null and dropped_at is null and (lease_until is null or lease_until <= $1)
          and (created_at <= $2 or not exists (select 1 from admin_notifications n where n.email_id = e.id and n.resolved_at is null))`,
      [now(), new Date(now().getTime() - KEEP_TRYING_MS)],
    );
    await queueEmail(db);
    for (let i = 0; i < MAX_PER_RUN; i++) {
      const token = crypto.randomUUID();
      const email = await claimEmail(db, token);
      if (!email) break;
      // Looked up last: the address may have been changed or cleared while waiting for the claim.
      const to = await destination();
      if (!to) {
        await db.query("update admin_emails set lease_token = null, lease_until = null, attempts = attempts - 1 where id = $1 and lease_token = $2", [email.id, token]);
        break;
      }
      try {
        await send(email.id, to, email.subject, email.body);
      } catch (e) {
        const code = e instanceof EmailError ? e.code : "failed";
        console.error(`[email] alert not sent (${code}); will retry`);
        await db.query(
          "update admin_emails set lease_token = null, lease_until = null, next_attempt_at = $3, last_error = $4 where id = $1 and lease_token = $2 and sent_at is null",
          [email.id, token, new Date(now().getTime() + retryDelay(email.attempts)), code],
        );
        break; // whatever is wrong most likely affects the next one too
      }
      // If this fails, the lease runs out and the retry repeats the same key.
      const done = await db.tx(async (sql) => {
        // Only the latest claim decides. A newer one may be sending to a changed address, which this success says nothing about.
        const mine = await sql.one(
          "update admin_emails set sent_at = $3, dropped_at = null, lease_token = null, lease_until = null, last_error = null where id = $1 and lease_token = $2 and sent_at is null returning id",
          [email.id, token, now()],
        );
        if (!mine) return [];
        return sql.query("update admin_notifications set emailed_at = $2 where email_id = $1 and emailed_at is null returning id", [email.id, now()]);
      });
      count += done.length;
    }
  } catch (e) {
    // The type only: a database message could quote a value.
    console.error("[email] alerts not processed:", e instanceof Error ? e.name : "unknown error");
  }
  return count;
}
