import { alertRecipientAction, autopilotAction, settingsAction, testEmailAction } from "@/app/admin/actions";
import { ActionForm } from "@/components/admin/ActionForm";
import { Badge, inputCls, PageHeader, Panel } from "@/components/admin/ui";
import { formatGameTime } from "@/lib/time";
import { getSettings } from "@/lib/server/admin/settings";
import { STALE_DAYS } from "@/lib/server/automation";
import { emailStatus } from "@/lib/server/email";

export default async function SettingsPage() {
  const [s, mail] = await Promise.all([getSettings(), emailStatus()]);
  const autopilot = s.autoGenerate && s.autoApprove && s.autoSchedule;
  const num = (name: string, label: string, value: number, hint: string, step = "1") => (
    <label className="block text-sm font-semibold">
      {label}
      <input name={name} type="number" step={step} defaultValue={value} className={inputCls} />
      <span className="mt-1 block text-xs font-normal text-ink-soft">{hint}</span>
    </label>
  );
  const toggle = (name: string, label: string, value: boolean, hint: string) => (
    <label className="flex items-start gap-3">
      <input type="checkbox" name={name} defaultChecked={value} className="mt-1" />
      <span className="text-sm"><span className="font-semibold">{label}</span><span className="block text-ink-soft">{hint}</span></span>
    </label>
  );
  return (
    <div className="max-w-3xl space-y-5">
      <PageHeader title="Settings">Last changed {formatGameTime(s.updatedAt)} ET{s.updatedBy ? ` by ${s.updatedBy}` : ""}.</PageHeader>

      <Panel title={<>Autopilot <Badge tone={autopilot ? "good" : "neutral"}>{autopilot ? "On" : "Off"}</Badge></>}>
        <ActionForm key={String(autopilot)} action={autopilotAction} submitLabel={autopilot ? "Turn autopilot off" : "Turn autopilot on"} submitClass={autopilot ? "btn-soft" : "btn-primary"}>
          <input type="hidden" name="on" value={String(!autopilot)} />
          {autopilot ? (
            <p className="text-sm text-ink-soft">Questions are written, checked, approved and scheduled without you. Your limits below still apply.</p>
          ) : (
            <>
              <p className="text-sm text-ink-soft">
                Turns on automatic generation, approval (relaxed) and scheduling together. Every question is looked up online, compared with a source, and read once more before it goes live. Your limits below don&apos;t change.
              </p>
              <label className="mt-3 flex items-start gap-2 text-sm"><input type="checkbox" name="ack" className="mt-0.5" /> I understand some mistakes will get through, because no person reads the questions first.</label>
            </>
          )}
        </ActionForm>
      </Panel>

      <ActionForm key={s.updatedAt.toISOString()} action={settingsAction} submitLabel="Save settings" submitClass="btn-primary">
        <div className="space-y-5">
          <Panel title="Automation, step by step">
            <div className="space-y-4">
              {toggle("autoGenerate", "Generate automatically", s.autoGenerate, `Starts a batch when fewer than ${s.inventoryThresholdDays} days of questions are left, or when nothing new has been generated for ${STALE_DAYS} days and the bank has room. If AI credits run out it waits, tells you, and continues once they're back.`)}
              {toggle("autoApprove", "Approve automatically", s.autoApprove, "Questions that pass every check are approved. The rest are set aside in the review queue, which you can ignore.")}
              <div className="ml-7 space-y-3 border-l-2 border-line pl-4">
                <label className="flex items-start gap-2 text-sm"><input type="checkbox" name="autoApproveAck" defaultChecked={s.autoApprove} className="mt-0.5" /> I understand automated checks don&apos;t guarantee correctness.</label>
                <fieldset className="space-y-2">
                  <legend className="text-sm font-semibold">How strict?</legend>
                  <label className="flex items-start gap-2 text-sm">
                    <input type="radio" name="approvalMode" value="relaxed" defaultChecked={s.approvalMode === "relaxed"} className="mt-0.5" />
                    <span><strong>Relaxed, best for hands-off.</strong> <span className="text-ink-soft">If the app can&apos;t open the source page itself, a second AI answer that never saw the first one has to agree. A page that lacks the quote never passes.</span></span>
                  </label>
                  <label className="flex items-start gap-2 text-sm">
                    <input type="radio" name="approvalMode" value="strict" defaultChecked={s.approvalMode === "strict"} className="mt-0.5" />
                    <span><strong>Strict.</strong> <span className="text-ink-soft">The app must open the source page and find the exact number there. Safer, but more good questions are set aside.</span></span>
                  </label>
                </fieldset>
              </div>
              {toggle("autoSchedule", "Schedule automatically", s.autoSchedule, "Fills empty days from approved questions. Today is always filled, even with this off.")}
            </div>
          </Panel>
          <Panel title="How much to keep ready">
            <div className="grid gap-4 sm:grid-cols-3">
              {num("inventoryThresholdDays", "Refill below (days)", s.inventoryThresholdDays, "Counts scheduled days plus approved questions.")}
              {num("refillDays", "Days per refill", s.refillDays, "5 questions make one day.")}
              {num("scheduleAheadDays", "Schedule ahead (days)", s.scheduleAheadDays, "How far to fill the calendar.")}
            </div>
          </Panel>
          <Panel title="Spending limits" description="Generation pauses when it reaches either monthly limit.">
            <div className="grid gap-4 sm:grid-cols-2">
              {num("monthlyCostLimitUsd", "Cost per month (USD)", s.monthlyCostLimitUsd, "Estimated from list prices.", "0.01")}
              {num("monthlyQuestionLimit", "Question ideas per month", s.monthlyQuestionLimit, "Includes ideas that get rejected.")}
            </div>
            <details className="mt-4 rounded-lg border border-line">
              <summary className="cursor-pointer px-3 py-2 text-sm font-semibold">Technical limits</summary>
              <div className="grid gap-4 border-t border-line p-3 sm:grid-cols-3">
                {num("maxApiCallsPerJob", "AI calls per batch", s.maxApiCallsPerJob, "For up to 50 questions; bigger batches get proportionally more.")}
                {num("maxRetriesPerCandidate", "Retries per question", s.maxRetriesPerCandidate, "After a temporary failure.")}
                {num("maxOutputTokensPerCall", "Output tokens per call", s.maxOutputTokensPerCall, "Upper bound for one AI reply.")}
              </div>
            </details>
          </Panel>
        </div>
      </ActionForm>

      <div id="alert-emails" className="scroll-mt-20">
        <Panel title={<>Alert emails <Badge tone={mail.problem ? "error" : mail.ready ? "good" : "neutral"}>{mail.problem ? "Problem" : mail.ready ? "On" : "Off"}</Badge></>}
          description="You get an email when questions run low, credits or a monthly limit run out, a batch is ready to review, or a day can't be filled.">
          <ActionForm action={alertRecipientAction} submitLabel="Save address" submitClass="btn-primary">
            <label className="block text-sm font-semibold">
              Send alerts to
              <input name="alertEmail" type="email" maxLength={254} autoComplete="email" placeholder="name@example.com" defaultValue={mail.source === "dashboard" ? mail.address! : ""} className={inputCls} />
            </label>
            <p className="mt-1 text-xs text-ink-soft">
              {mail.source === "env" ? "No address saved, so alerts go to the one in ADMIN_ALERT_EMAIL." : "One address. Leave it blank to use ADMIN_ALERT_EMAIL, if that's set."}
              {mail.sharedSender && " Until you verify a domain with Resend, this must be your own Resend account's address."}
            </p>
          </ActionForm>
          <div className="mt-4 border-t border-line pt-4 text-sm">
            {mail.problem && <p className="mb-2 font-semibold text-coral">Last alert not sent: {mail.problem}</p>}
            {!mail.hasKey && <p className="text-ink-soft">Emails are off until <code>RESEND_API_KEY</code> is added in Vercel and the site is redeployed (docs/SETUP.md, Step 8). Until then alerts only show on the dashboard.</p>}
            {mail.hasKey && !mail.address && <p className="text-ink-soft">Emails are off until you save an address.</p>}
            {mail.ready && (
              <>
                <p className="text-ink-soft">{mail.lastSentAt ? `Last alert sent ${formatGameTime(mail.lastSentAt)} ET.` : "No alerts sent yet."}</p>
                <ActionForm action={testEmailAction} submitLabel="Send a test email" submitClass="btn-soft">{null}</ActionForm>
              </>
            )}
          </div>
        </Panel>
      </div>
    </div>
  );
}
