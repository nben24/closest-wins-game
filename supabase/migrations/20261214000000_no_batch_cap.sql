-- No per-batch cap on question generation. A batch can ask for up to 1000
-- questions (a typo guard only); the monthly proposal and cost limits are
-- what really bound generation. The old "max questions per job" setting is
-- no longer used.
alter table generation_jobs drop constraint if exists generation_jobs_target_count_check;
alter table generation_jobs add constraint generation_jobs_target_count_check check (target_count between 1 and 1000);

insert into app_migrations (name) values ('20261214000000_no_batch_cap') on conflict do nothing;
