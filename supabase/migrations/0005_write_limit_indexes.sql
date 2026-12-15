-- Huddle E-8: indexes for the write-limit check (src/services/limits.ts),
-- which runs before every change. It finds the person's memberships, then
-- counts their events from the last day. Without these, both are full scans.
-- Safe to paste more than once.

create index if not exists project_members_user on project_members (user_id);
create index if not exists events_actor_at on events (actor_member_id, at);

insert into huddle_migrations (name) values ('0005_write_limit_indexes.sql') on conflict do nothing;
