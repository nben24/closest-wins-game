-- Autopilot bookkeeping (no change to any limit or switch):
--  - auto_generate_claimed_at: the nightly run and the 10-minute worker both
--    check supply; claiming this first keeps them from starting two batches.
--  - worker_seen_at: when the background worker last ran, for the admin status.
--  - reserved_usd: money set aside for AI calls in progress, so checks running
--    side by side (or in another batch) can't spend the same remaining budget.
alter table app_settings add column if not exists auto_generate_claimed_at timestamptz;
alter table app_settings add column if not exists worker_seen_at timestamptz;
alter table generation_jobs add column if not exists reserved_usd numeric(12, 4) not null default 0;

insert into app_migrations (name) values ('20261229000000_autopilot') on conflict do nothing;
