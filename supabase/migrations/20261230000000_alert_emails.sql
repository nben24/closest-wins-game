-- Alert emails: a recipient set in the admin, and an outbox so none get lost.
--  - app_settings.alert_email: null = use the ADMIN_ALERT_EMAIL variable.
--  - admin_emails: each email is saved before it's sent. Every retry repeats the
--    same text under the same id, so the mail service can drop a repeat. The
--    recipient is deliberately not stored here.
--  - admin_notifications.email_id: the email an alert went into. emailed_at is
--    now set only once the mail service has accepted that email.
alter table app_settings add column if not exists alert_email text;

create table admin_emails (
  id uuid primary key default gen_random_uuid(),
  subject text not null,
  body text not null,
  created_at timestamptz not null,
  attempts int not null default 0,
  next_attempt_at timestamptz not null,
  -- Whoever is sending it right now. A sender that dies loses it when this runs out.
  lease_token uuid,
  lease_until timestamptz,
  sent_at timestamptz,
  dropped_at timestamptz, -- given up on, or no longer needed
  last_error text -- a short code, never an address
);
create index admin_emails_waiting on admin_emails (next_attempt_at) where sent_at is null and dropped_at is null;

alter table admin_notifications add column if not exists email_id uuid references admin_emails (id) on delete set null;
create index admin_notifications_email on admin_notifications (email_id) where email_id is not null;

alter table admin_emails enable row level security;
revoke all on table admin_emails from public;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke all on table admin_emails from anon';
  end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    execute 'revoke all on table admin_emails from authenticated';
  end if;
end $$;

insert into app_migrations (name) values ('20261230000000_alert_emails') on conflict do nothing;
