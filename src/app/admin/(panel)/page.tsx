import Link from "next/link";
import { resolveNotificationAction } from "@/app/admin/actions";
import { Runway } from "@/components/admin/Runway";
import { Badge, btnSm, Folded, Meter, Notice, PageHeader, Panel, Stat } from "@/components/admin/ui";
import { QUESTIONS_PER_DAY } from "@/config/game";
import { appMode, configReport, deploymentInfo, env } from "@/lib/env";
import { categoryLabel } from "@/lib/labels";
import { formatGameDate, formatGameTime } from "@/lib/time";
import { listChallenges, openNotifications, participationStats } from "@/lib/server/admin/ops";
import { getSettings, type AppSettings } from "@/lib/server/admin/settings";
import { monthlyUsage } from "@/lib/server/ai/pipeline";
import { aiStatus } from "@/lib/server/ai/provider";
import { autopilotStatus, STALE_DAYS, type AutopilotStatus } from "@/lib/server/automation";
import { inventoryStatus, today } from "@/lib/server/challenges";
import { emailStatus } from "@/lib/server/email";

/** One plain sentence on what the generator is doing or will do next. */
function nextStep(a: AutopilotStatus, s: AppSettings, overLimit: boolean, aiReady: boolean): string {
  if (a.activeJob) {
    const j = a.activeJob;
    if (j.status === "paused") return j.note ?? "A batch is paused.";
    return `Working on a batch now: ${j.good} of ${j.target} questions ready.`;
  }
  if (!s.autoGenerate) return "Automatic generation is off, so new questions only come from batches you start.";
  if (!aiReady) return "Automatic generation is on, but there's no AI key.";
  if (overLimit) return "This month's AI limit is used up. Generation starts again next month.";
  if (a.need.quantity > 0) return `${a.need.quantity} more questions are due. They start on the next automatic run.`;
  return `Nothing needed right now. It refills below ${s.inventoryThresholdDays} days, or tops up after ${STALE_DAYS} days without new questions.`;
}

export default async function Dashboard() {
  const t = today();
  const [inv, settings, stats, notes, days, usage, auto, mail] = await Promise.all([
    inventoryStatus(),
    getSettings(),
    participationStats(14),
    openNotifications(),
    listChallenges(t, 14),
    monthlyUsage(),
    autopilotStatus(),
    emailStatus(),
  ]);
  const ai = aiStatus();
  const low = inv.inventoryDays < settings.inventoryThresholdDays;
  const overLimit = usage.costUsd >= settings.monthlyCostLimitUsd || usage.proposals >= settings.monthlyQuestionLimit;
  const switches: [string, boolean, string][] = [
    ["Generate", settings.autoGenerate, "Writes new questions when they're needed"],
    ["Check and approve", settings.autoApprove, settings.autoApprove ? "Questions that pass every check go live" : "You approve each question"],
    ["Schedule", settings.autoSchedule, "Fills empty days from the bank"],
  ];
  const allOn = switches.every(([, on]) => on);
  const config = configReport();
  return (
    <div className="space-y-5">
      <PageHeader title="Dashboard" actions={<Link href="/admin/generate" className="btn-primary">Generate questions</Link>} />
      {!ai.configured && (
        <Notice tone="warning">
          <strong>AI generation unavailable:</strong> ANTHROPIC_API_KEY is not configured. You can still add, review and schedule questions yourself.
        </Notice>
      )}
      {appMode() === "local" && (
        <Notice>
          Local mode: a database on this computer with <strong>demo questions (unverified)</strong>. Demo content is {env.allowDemoContent ? "allowed" : "not allowed"} in schedules.
        </Notice>
      )}

      {notes.length > 0 && (
        <Panel title="Needs your attention">
          <ul className="divide-y divide-line">
            {notes.map((n) => (
              <li key={n.id} className="flex items-start justify-between gap-3 py-2.5 first:pt-0 last:pb-0">
                <div className="min-w-0 text-sm">
                  <Badge tone={n.severity}>{n.severity === "error" ? "Problem" : n.severity === "warning" ? "Heads-up" : "Info"}</Badge> <span className="ml-1">{n.message}</span>{" "}
                  <span className="text-xs whitespace-nowrap text-ink-soft">{formatGameTime(n.created_at)}</span>
                </div>
                <form action={resolveNotificationAction}><input type="hidden" name="id" value={n.id} /><button className="text-sm font-semibold text-ink-soft hover:text-ink">Dismiss</button></form>
              </li>
            ))}
          </ul>
        </Panel>
      )}

      <div className="grid items-start gap-5 lg:grid-cols-[1fr_20rem]">
        <Panel
          title={inv.inventoryDays === 0 ? "No questions are ready" : low ? `Questions run out in about ${inv.inventoryDays} day${inv.inventoryDays === 1 ? "" : "s"}` : `Questions cover about ${inv.inventoryDays} days`}
          description={nextStep(auto, settings, overLimit, ai.configured)}
          actions={auto.activeJob ? <Link href={`/admin/jobs/${auto.activeJob.id}`} className={btnSm}>Open batch</Link> : undefined}
        >
          <Runway start={t} scheduled={days.map((d) => d.date)} reserveDays={Math.floor(inv.unscheduledApproved / QUESTIONS_PER_DAY)} refillAt={settings.inventoryThresholdDays} />
        </Panel>
        <Panel title="Autopilot" actions={<Link href="/admin/settings" className="text-sm font-semibold text-sky hover:underline">{allOn ? "Change" : "Set up"}</Link>}>
          <ul className="space-y-2.5">
            {switches.map(([label, on, hint]) => (
              <li key={label} className="flex items-start gap-3 text-sm">
                <span className="min-w-0 flex-1"><span className="block font-semibold">{label}</span><span className="text-ink-soft">{hint}</span></span>
                <Badge tone={on ? "good" : "neutral"}>{on ? "On" : "Off"}</Badge>
              </li>
            ))}
          </ul>
          <dl className="mt-3 space-y-1 border-t border-line pt-3 text-sm">
            <div className="flex justify-between gap-3"><dt className="text-ink-soft">Last new question</dt><dd className="font-semibold">{auto.lastGeneratedAt ? formatGameTime(auto.lastGeneratedAt) : "None yet"}</dd></div>
            <div className="flex justify-between gap-3"><dt className="text-ink-soft">10-minute worker</dt><dd className={`font-semibold ${auto.workerOk ? "text-mint" : ""}`}>{auto.workerOk ? "Running" : auto.workerSeenAt ? `Last seen ${formatGameTime(auto.workerSeenAt)}` : "Not connected"}</dd></div>
            <div className="flex justify-between gap-3"><dt className="text-ink-soft">Alert emails</dt><dd><Link href="/admin/settings#alert-emails" className={`font-semibold hover:underline ${mail.problem ? "text-coral" : mail.ready ? "text-mint" : "text-sky"}`}>{mail.problem ? "Not sending" : mail.ready ? "On" : "Set up"}</Link></dd></div>
          </dl>
          {settings.autoGenerate && !auto.workerOk && <p className="mt-2 text-xs text-ink-soft">Without the worker, batches only move forward once a night. docs/SETUP.md, Step 8 connects it for free.</p>}
        </Panel>
      </div>

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Waiting for review" value={inv.reviewQueue} hint={settings.autoApprove ? "Optional: set aside by the checks" : "Approve these to use them"} href="/admin/questions?status=review" />
        <Stat label="Ready in the bank" value={inv.unscheduledApproved} hint="Approved, not used yet" href="/admin/questions?status=approved" />
        <Stat label="Scheduled in a row" value={`${inv.scheduledAheadDays} days`} hint={inv.firstUnscheduledDate ? `First gap ${formatGameDate(inv.firstUnscheduledDate)}` : undefined} href="/admin/schedule" />
        <Stat label="Players this week" value={stats.activePlayers7d} hint={`${stats.players} in total, ${stats.groups} groups`} href="/admin/leaderboard" />
      </div>

      <div className="grid items-start gap-5 lg:grid-cols-[1fr_20rem]">
        <Panel title="Coming up" actions={<Link href="/admin/schedule" className="text-sm font-semibold text-sky hover:underline">Full schedule</Link>}>
          {days.length === 0 && <p className="text-sm text-ink-soft">Nothing scheduled. Today&apos;s set is put together from the bank when the first player arrives.</p>}
          <ul className="divide-y divide-line">
            {days.slice(0, 4).map((c) => (
              <li key={c.id} className="py-3 first:pt-0 last:pb-0">
                <p className="text-sm font-semibold">{formatGameDate(c.date, { weekday: "long", month: "short", day: "numeric" })} <span className="font-normal text-ink-soft">#{c.number}</span> <Badge>{c.status}</Badge> {c.isDemo && <Badge>demo</Badge>}</p>
                <ol className="mt-1 space-y-0.5 text-sm text-ink-soft">
                  {c.questions.map((q) => <li key={q.position} className="flex gap-2"><span className="tabular-nums">{q.position}.</span><span>{q.prompt}</span></li>)}
                </ol>
              </li>
            ))}
          </ul>
        </Panel>
        <div className="space-y-5">
          <Panel title="AI spending this month" description="Estimated from list prices">
            <div className="space-y-3">
              <Meter label="Cost" value={usage.costUsd} max={settings.monthlyCostLimitUsd} text={`$${usage.costUsd.toFixed(2)} of $${settings.monthlyCostLimitUsd.toFixed(2)}`} />
              <Meter label="Question ideas" value={usage.proposals} max={settings.monthlyQuestionLimit} text={`${usage.proposals} of ${settings.monthlyQuestionLimit}`} />
            </div>
            <p className="mt-3 text-xs text-ink-soft">Generation stops at either limit. {ai.configured ? `Model: ${ai.model}.` : ""}</p>
          </Panel>
          <Panel title="Last 14 days">
            <table className="w-full text-sm">
              <thead><tr className="text-left text-xs text-ink-soft"><th className="pb-1 font-medium">Day</th><th className="pb-1 text-right font-medium">Finished</th><th className="pb-1 text-right font-medium">Avg score</th></tr></thead>
              <tbody>
                {stats.days.map((d) => (
                  <tr key={d.date} className="border-t border-line"><td className="py-1">{formatGameDate(d.date)}</td><td className="text-right tabular-nums" title={`${d.started} started`}>{d.completed} of {d.started}</td><td className="text-right tabular-nums">{d.avgScore ?? "–"}</td></tr>
                ))}
                {stats.days.length === 0 && <tr><td colSpan={3} className="py-2 text-ink-soft">No games yet.</td></tr>}
              </tbody>
            </table>
          </Panel>
        </div>
      </div>

      <Folded title="What's in the bank">
        <div className="grid gap-x-8 gap-y-1 text-sm sm:grid-cols-2">
          {Object.entries(inv.byCategory).map(([k, n]) => <p key={k} className="flex justify-between border-b border-line py-1"><span>{categoryLabel(k)}</span><span className="font-semibold tabular-nums">{n}</span></p>)}
          {Object.entries(inv.byDifficulty).map(([k, n]) => <p key={k} className="flex justify-between border-b border-line py-1 capitalize"><span>{k}</span><span className="font-semibold tabular-nums">{n}</span></p>)}
        </div>
        {inv.unscheduledApproved === 0 && <p className="text-sm text-ink-soft">No unused approved questions.</p>}
      </Folded>
      <Folded title={<span>Server setup <span className="font-normal text-ink-soft">({config.filter((c) => c.present).length} of {config.length} variables set)</span></span>}>
        <ul className="grid gap-1.5 text-sm sm:grid-cols-2">
          {config.map((c) => (
            <li key={c.name}>
              <span className={c.present ? "font-semibold text-mint" : "font-semibold text-coral"}>{c.present ? "✓ set" : "✗ missing"}</span> <code>{c.name}</code>
              {c.note && <span className="text-ink-soft"> ({c.note})</span>}
            </li>
          ))}
        </ul>
        <p className="mt-3 text-xs text-ink-soft">Running: {deploymentInfo()}. Variables added after this deployment was built need a redeploy.</p>
      </Folded>
    </div>
  );
}
