-- Hands-off refills and admin emails.
--  - inventory_threshold_days is now the refill trigger (default 4 days left);
--    refill_days is how many days of questions one automatic batch adds.
--  - Paused jobs remember why, so ones waiting for AI credits or the monthly
--    limit continue by themselves.
--  - admin_notifications.emailed_at: null = not emailed yet.
alter table app_settings alter column inventory_threshold_days set default 4;
update app_settings set inventory_threshold_days = 4 where inventory_threshold_days = 14; -- only if still the old default
alter table app_settings add column if not exists refill_days int not null default 7 check (refill_days between 1 and 60);

alter table generation_jobs add column if not exists pause_reason text check (pause_reason in ('credits', 'monthly', 'job_limit'));
alter table generation_jobs add column if not exists resume_after timestamptz;

alter table admin_notifications add column if not exists emailed_at timestamptz;
update admin_notifications set emailed_at = now(); -- don't email old news

insert into app_migrations (name) values ('20261228000000_hands_off_refill') on conflict do nothing;
