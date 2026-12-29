-- Money is now set aside per AI request, in ai_usage itself: a row with
-- held = true is counted at the most the request may cost, and replaced by the
-- real usage when the answer arrives. If the server dies in between, the row
-- stays and keeps counting, because the request may have been billed.
-- This replaces the per-batch amount, which was too small and tied to a lease.
alter table ai_usage add column if not exists held boolean not null default false;
alter table generation_jobs drop column if exists reserved_usd;

insert into app_migrations (name) values ('20261231100000_ai_spending_holds') on conflict do nothing;
