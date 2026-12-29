-- A spending hold can cover several requests. Persist each gate before the
-- request leaves, so a concurrent step or a restarted worker counts them all.
-- A gate committed just before a crash may count a request never sent; that is
-- deliberately conservative. No usage costs or automation switches change.
alter table ai_usage add column if not exists issued_requests int not null default 0 check (issued_requests >= 0);

-- Existing held rows have no recoverable request count. Reserve the job's
-- remaining call allowance rather than assume just one request was sent.
-- Completed usage is already included in generation_jobs.api_calls.
update ai_usage u set issued_requests = greatest(1, (
  select greatest(s.max_api_calls_per_job, ceil(s.max_api_calls_per_job * j.target_count / 50.0))::int - j.api_calls
    from generation_jobs j cross join app_settings s where j.id = u.job_id and s.id
)) where u.held;

insert into app_migrations (name) values ('20261231110000_ai_issued_requests') on conflict do nothing;
