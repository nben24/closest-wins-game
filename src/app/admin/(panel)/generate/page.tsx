import Link from "next/link";
import { batchId, formatGameTime } from "@/lib/time";
import { createJobAction } from "@/app/admin/actions";
import { ActionForm } from "@/components/admin/ActionForm";
import { Badge, inputCls, Meter, PageHeader, Panel } from "@/components/admin/ui";
import { categoryLabel } from "@/lib/labels";
import { CATEGORIES } from "@/lib/content-checks";
import { getSettings } from "@/lib/server/admin/settings";
import { goodCount, listJobs, MAX_JOB_QUANTITY, monthlyUsage } from "@/lib/server/ai/pipeline";
import { aiStatus } from "@/lib/server/ai/provider";

export default async function GeneratePage() {
  const [settings, jobs, usage] = await Promise.all([getSettings(), listJobs(), monthlyUsage()]);
  const ai = aiStatus();
  return (
    <div className="space-y-5">
      <PageHeader title="Generate questions">
        The AI writes ideas, looks each one up online, and drops the ones it can&apos;t back up.{" "}
        {settings.autoApprove ? "Questions that pass every check are approved automatically." : "What's left goes to your review queue."}
      </PageHeader>
      <div className="grid items-start gap-5 lg:grid-cols-[1fr_20rem]">
        {!ai.configured ? (
          <Panel>
            <p className="font-semibold text-coral">AI generation is unavailable.</p>
            <p className="mt-1 text-sm">
              Set <code>ANTHROPIC_API_KEY</code> (and optionally <code>ANTHROPIC_MODEL</code>) in the server environment and redeploy. Until then you can{" "}
              <Link className="underline" href="/admin/questions/new">add questions manually</Link>.
            </p>
          </Panel>
        ) : (
          <Panel title="New batch">
            <ActionForm action={createJobAction} submitLabel="Generate" submitClass="btn-primary">
              <label className="block max-w-xs text-sm font-semibold">
                How many questions
                <input name="quantity" type="number" min={1} max={MAX_JOB_QUANTITY} defaultValue={25} className={inputCls} />
                <span className="mt-1 block text-xs font-normal text-ink-soft">5 make one day. Topics and question types are varied for you.</span>
              </label>
              <details className="mt-4 rounded-lg border border-line">
                <summary className="cursor-pointer px-3 py-2 text-sm font-semibold">More options</summary>
                <div className="space-y-4 border-t border-line p-3">
                  <fieldset>
                    <legend className="text-sm font-semibold">Categories (none = all)</legend>
                    <div className="mt-1.5 flex flex-wrap gap-x-4 gap-y-2 text-sm">
                      {CATEGORIES.map((c) => (
                        <label key={c} className="flex items-center gap-1.5"><input type="checkbox" name="categories" value={c} /> {categoryLabel(c)}</label>
                      ))}
                    </div>
                  </fieldset>
                  <fieldset>
                    <legend className="text-sm font-semibold">Difficulty mix (%)</legend>
                    <div className="mt-1 grid max-w-md grid-cols-3 gap-2">
                      {([["easy", 40, "Might know"], ["medium", 40, "Reason it out"], ["hard", 20, "Stretch"]] as const).map(([k, d, label]) => (
                        <label key={k} className="text-xs font-medium text-ink-soft">{label}<input name={k} type="number" min={0} max={100} defaultValue={d} className={inputCls} /></label>
                      ))}
                    </div>
                    <span className="mt-1 block text-xs text-ink-soft">40/40/20 matches each day&apos;s 2 + 2 + 1 mix.</span>
                  </fieldset>
                  <label className="block text-sm font-semibold">
                    Instructions
                    <textarea name="instructions" rows={2} maxLength={1000} className={inputCls} placeholder='Only for extras, e.g. "Make these sports team questions."' />
                  </label>
                </div>
              </details>
            </ActionForm>
          </Panel>
        )}
        <Panel title="This month" description="Estimated from list prices, not your invoice">
          <div className="space-y-3">
            <Meter label="Cost" value={usage.costUsd} max={settings.monthlyCostLimitUsd} text={`$${usage.costUsd.toFixed(2)} of $${settings.monthlyCostLimitUsd.toFixed(2)}`} />
            <Meter label="Question ideas" value={usage.proposals} max={settings.monthlyQuestionLimit} text={`${usage.proposals} of ${settings.monthlyQuestionLimit}`} />
          </div>
          <p className="mt-3 text-xs text-ink-soft">
            {usage.calls} AI call{usage.calls === 1 ? "" : "s"} with {ai.model}. A batch tries at most 2 ideas per question and pauses at either limit.
          </p>
        </Panel>
      </div>

      <Panel title="Recent batches">
        {jobs.length === 0 ? (
          <p className="text-sm text-ink-soft">No batches yet.</p>
        ) : (
          <ul className="divide-y divide-line">
            {jobs.map((j) => {
              const good = goodCount(j, settings);
              return (
                <li key={j.id}>
                  <Link href={`/admin/jobs/${j.id}`} className="-mx-2 flex flex-wrap items-center gap-x-4 gap-y-1 rounded-lg px-2 py-2.5 text-sm hover:bg-paper">
                    <span className="w-40 flex-none font-semibold">{formatGameTime(j.created_at)}<span className="block text-xs font-normal text-ink-soft"><span className="font-mono">{batchId(j.id)}</span> · {j.trigger === "auto" ? "automatic" : "started by you"}</span></span>
                    <span className="w-24 flex-none"><Badge>{j.status}</Badge></span>
                    <span className="min-w-40 flex-1">
                      <span className="tabular-nums">{good} of {j.target_count} ready</span>
                      <span className="text-ink-soft"> · {j.held_count} set aside · {j.rejected_count} rejected</span>
                      <span className="mt-1 block h-1.5 max-w-xs overflow-hidden rounded-full bg-plum-soft"><span className="block h-full rounded-full bg-mint" style={{ width: `${Math.min(100, (good / j.target_count) * 100)}%` }} /></span>
                    </span>
                    <span className="text-right tabular-nums">${Number(j.estimated_cost_usd).toFixed(2)}</span>
                  </Link>
                </li>
              );
            })}
          </ul>
        )}
      </Panel>
    </div>
  );
}
