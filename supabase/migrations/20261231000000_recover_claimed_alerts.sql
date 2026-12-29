-- Alerts an earlier version may have lost: it set emailed_at before sending, so
-- a crash in between left an alert that looks emailed but never was. Nothing
-- recorded which ones arrived, so open ones from the last week are emailed
-- again: a possible repeat is better than a lost alert. Left alone:
--  - alerts marked by 20261228000000 (they predate emails; that migration stamped
--    them and its own applied_at with the same time);
--  - alerts in an admin_emails email, which tracks delivery properly;
--  - resolved or older ones.
update admin_notifications n
   set emailed_at = null
  from app_migrations m
 where m.name = '20261228000000_hands_off_refill'
   and n.emailed_at > m.applied_at
   and n.email_id is null
   and n.resolved_at is null
   and n.created_at > now() - interval '7 days';

insert into app_migrations (name) values ('20261231000000_recover_claimed_alerts') on conflict do nothing;
