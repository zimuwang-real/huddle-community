-- Huddle E-6: record which migrations are live, so anyone can check with
--   select name, applied_at from huddle_migrations order by name;
-- or `npm run db:status`. scripts/migrate.mjs keeps the same table locally.
-- Every later migration ends by recording itself.

create table if not exists huddle_migrations (
  name       text primary key,
  applied_at timestamptz default now()
);

-- Server-side bookkeeping only. Supabase's default privileges would give
-- anon and authenticated TRUNCATE on a new table, so take everything back.
alter table huddle_migrations enable row level security;
revoke all on huddle_migrations from anon, authenticated;

-- Backfill what is already live. 0001 and 0002 were applied on October 28;
-- 0003 counts only if its function exists.
insert into huddle_migrations (name, applied_at) values
  ('0001_init.sql', '2026-10-28'),
  ('0002_m0_handoff.sql', '2026-10-28')
on conflict do nothing;
insert into huddle_migrations (name)
  select '0003_disconnect_agent.sql' where to_regprocedure('public.disconnect_agent(text)') is not null
on conflict do nothing;

insert into huddle_migrations (name) values ('0004_migration_record.sql') on conflict do nothing;
