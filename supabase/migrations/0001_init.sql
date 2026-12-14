-- Huddle: initial schema
-- Postgres 15+ on Supabase. All user-facing access goes through RLS.

create extension if not exists pgcrypto;

-- ---------- enums ----------
create type project_mode    as enum ('doc', 'code');
create type member_role     as enum ('owner', 'member');
create type actor_via       as enum ('human', 'agent', 'system');
create type plan_status     as enum ('draft', 'proposed', 'approved', 'superseded', 'rejected');
create type task_state      as enum ('proposed', 'accepted', 'declined', 'in_progress',
                                     'waiting', 'in_review', 'done', 'cancelled');
create type proposal_kind   as enum ('task', 'plan_change');
create type proposal_status as enum ('pending', 'accepted', 'declined', 'countered',
                                     'withdrawn', 'expired');
create type decided_by      as enum ('human', 'agent', 'auto_policy', 'rule_block');
create type message_status  as enum ('queued', 'delivered', 'acknowledged');
create type update_kind     as enum ('result', 'finding', 'question', 'note');
create type rule_level      as enum ('allowed', 'allowed_with_disclosure', 'student_only',
                                     'prohibited', 'unspecified');
create type decision_status as enum ('open', 'answered', 'withdrawn');

-- ---------- people and projects ----------
create table profiles (
  id           uuid primary key references auth.users (id) on delete cascade,
  display_name text not null,
  email        text not null,
  avatar_url   text,
  created_at   timestamptz not null default now()
);

create table projects (
  id         uuid primary key default gen_random_uuid(),
  title      text not null check (char_length(title) between 1 and 200),
  mode       project_mode not null default 'doc',
  created_by uuid not null references profiles (id),
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);

create table project_members (
  id                     uuid primary key default gen_random_uuid(),
  project_id             uuid not null references projects (id) on delete cascade,
  user_id                uuid not null references profiles (id),
  role                   member_role not null default 'member',
  rules_confirmed_version int,
  joined_at              timestamptz not null default now(),
  unique (project_id, user_id)
);

create table invites (
  id         uuid primary key default gen_random_uuid(),
  project_id uuid not null references projects (id) on delete cascade,
  token_hash text not null unique,
  created_by uuid not null references project_members (id),
  expires_at timestamptz not null,
  max_uses   int not null default 10 check (max_uses > 0),
  uses       int not null default 0
);

-- ---------- plan and course AI rules ----------
create table plan_versions (
  id             uuid primary key default gen_random_uuid(),
  project_id     uuid not null references projects (id) on delete cascade,
  version        int not null check (version >= 1),
  status         plan_status not null default 'draft',
  body_md        text not null check (char_length(body_md) <= 50000),
  change_summary text,
  based_on       int,
  authored_by    uuid not null references project_members (id),
  authored_via   actor_via not null,
  created_at     timestamptz not null default now(),
  approved_at    timestamptz,
  unique (project_id, version),
  check (version = 1 or (change_summary is not null and based_on is not null))
);

-- At most one approved version per project at a time.
create unique index one_approved_plan on plan_versions (project_id) where status = 'approved';

create table plan_approvals (
  plan_version_id uuid not null references plan_versions (id) on delete cascade,
  member_id       uuid not null references project_members (id),
  approve         boolean not null,
  comment         text,
  decided_at      timestamptz not null default now(),
  primary key (plan_version_id, member_id)
);

create table ai_rules (
  id              uuid primary key default gen_random_uuid(),
  project_id      uuid not null references projects (id) on delete cascade,
  plan_version_id uuid not null references plan_versions (id) on delete cascade,
  activity        text not null,
  level           rule_level not null,
  source_text     text not null,
  source_url      text,
  unique (plan_version_id, activity)
);

-- ---------- work ----------
create table tasks (
  id                   uuid primary key default gen_random_uuid(),
  project_id           uuid not null references projects (id) on delete cascade,
  title                text not null check (char_length(title) between 1 and 200),
  description_md       text not null default '' check (char_length(description_md) <= 20000),
  activity             text,
  owner_member_id      uuid references project_members (id),
  reviewer_member_id   uuid references project_members (id),
  state                task_state not null default 'proposed',
  waiting_on_member_id uuid references project_members (id),
  plan_version         int not null,
  due_at               timestamptz,
  created_by_member    uuid not null references project_members (id),
  created_via          actor_via not null,
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now(),
  check (reviewer_member_id is null or reviewer_member_id <> owner_member_id),
  check (state <> 'waiting' or waiting_on_member_id is not null)
);

create table proposals (
  id              uuid primary key default gen_random_uuid(),
  project_id      uuid not null references projects (id) on delete cascade,
  kind            proposal_kind not null,
  task_id         uuid references tasks (id) on delete cascade,
  plan_version_id uuid references plan_versions (id) on delete cascade,
  from_member_id  uuid not null references project_members (id),
  from_via        actor_via not null,
  to_member_id    uuid references project_members (id),
  affected_member_ids uuid[] not null default '{}',
  reason          text,
  status          proposal_status not null default 'pending',
  decided_by      decided_by,
  decision_reason text,
  counter_of      uuid references proposals (id),
  created_at      timestamptz not null default now(),
  decided_at      timestamptz,
  check ((kind = 'task' and task_id is not null and to_member_id is not null)
      or (kind = 'plan_change' and plan_version_id is not null))
);

-- One open task proposal per task at a time.
create unique index one_pending_task_proposal on proposals (task_id) where status = 'pending';

create table messages (
  id              uuid primary key default gen_random_uuid(),
  project_id      uuid not null references projects (id) on delete cascade,
  from_member_id  uuid not null references project_members (id),
  from_via        actor_via not null,
  to_member_id    uuid not null references project_members (id),
  to_agent        boolean not null,
  task_id         uuid references tasks (id) on delete set null,
  body_md         text not null check (char_length(body_md) between 1 and 8000),
  status          message_status not null default 'queued',
  delivered_at    timestamptz,
  acknowledged_at timestamptz,
  created_at      timestamptz not null default now()
);

create index messages_inbox on messages (to_member_id, to_agent, status);

create table updates (
  id               uuid primary key default gen_random_uuid(),
  project_id       uuid not null references projects (id) on delete cascade,
  task_id          uuid not null references tasks (id) on delete cascade,
  author_member_id uuid not null references project_members (id),
  author_via       actor_via not null,
  kind             update_kind not null,
  body_md          text not null check (char_length(body_md) between 1 and 20000),
  links            jsonb not null default '[]',
  plan_version     int not null,
  redacted_at      timestamptz,
  created_at       timestamptz not null default now()
);

create table links (
  id         uuid primary key default gen_random_uuid(),
  project_id uuid not null references projects (id) on delete cascade,
  url        text not null check (url ~ '^https://'),
  title      text not null,
  kind       text not null default 'other',
  added_by   uuid not null references project_members (id),
  created_at timestamptz not null default now()
);

create table decisions (
  id               uuid primary key default gen_random_uuid(),
  project_id       uuid not null references projects (id) on delete cascade,
  task_id          uuid references tasks (id) on delete set null,
  asked_by_member  uuid not null references project_members (id),
  asked_via        actor_via not null,
  ask_member_id    uuid references project_members (id),  -- null = whole team
  question         text not null check (char_length(question) between 1 and 2000),
  options          jsonb not null default '[]',
  answer           text,
  answered_by      uuid references project_members (id),
  status           decision_status not null default 'open',
  created_at       timestamptz not null default now(),
  answered_at      timestamptz
);

-- ---------- agents ----------
create table agent_settings (
  member_id                  uuid primary key references project_members (id) on delete cascade,
  policy                     jsonb not null default '{"mode": "ask"}',
  max_new_tasks_per_day      int not null default 3 check (max_new_tasks_per_day between 0 and 50),
  max_nudges_per_day         int not null default 6 check (max_nudges_per_day between 0 and 24),
  allow_requests_from_agents boolean not null default true,
  paused                     boolean not null default false,
  updated_at                 timestamptz not null default now()
);

create table agent_connections (
  id              uuid primary key default gen_random_uuid(),
  user_id         uuid not null references profiles (id) on delete cascade,
  oauth_client_id text not null,
  client_name     text,
  first_seen_at   timestamptz not null default now(),
  last_seen_at    timestamptz not null default now(),
  revoked_at      timestamptz,
  unique (user_id, oauth_client_id)
);

-- M2: optional wake-up trigger for a member's Claude scheduled task.
create table run_triggers (
  user_id         uuid primary key references profiles (id) on delete cascade,
  fire_url        text not null check (fire_url ~ '^https://api\.anthropic\.com/'),
  token_secret_id uuid not null,          -- Supabase Vault secret id; token never stored in clear
  enabled         boolean not null default true,
  last_fired_at   timestamptz,
  last_status     int
);

-- ---------- activity feed ----------
create table events (
  id              bigint generated always as identity primary key,
  project_id      uuid not null references projects (id) on delete cascade,
  at              timestamptz not null default now(),
  actor_member_id uuid references project_members (id),
  actor_via       actor_via not null,
  type            text not null,
  subject_id      uuid,
  audience        uuid[] not null default '{}',   -- empty = whole project
  data            jsonb not null default '{}'
);

create index events_feed on events (project_id, id);

create table read_cursors (
  member_id     uuid not null references project_members (id) on delete cascade,
  consumer      text not null check (consumer in ('agent', 'web')),
  last_event_id bigint not null default 0,
  primary key (member_id, consumer)
);

-- ---------- row level security ----------
create function is_member(p uuid) returns boolean
  language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from project_members m where m.project_id = p and m.user_id = auth.uid()
  );
$$;

create function my_member_id(p uuid) returns uuid
  language sql stable security definer set search_path = public as $$
  select m.id from project_members m where m.project_id = p and m.user_id = auth.uid();
$$;

alter table profiles          enable row level security;
alter table projects          enable row level security;
alter table project_members   enable row level security;
alter table invites           enable row level security;
alter table plan_versions     enable row level security;
alter table plan_approvals    enable row level security;
alter table ai_rules          enable row level security;
alter table tasks             enable row level security;
alter table proposals         enable row level security;
alter table messages          enable row level security;
alter table updates           enable row level security;
alter table links             enable row level security;
alter table decisions         enable row level security;
alter table agent_settings    enable row level security;
alter table agent_connections enable row level security;
alter table run_triggers      enable row level security;
alter table events            enable row level security;
alter table read_cursors      enable row level security;

-- Reads: members see their project's records. Writes go through server-side
-- services that run as the signed-in user, so each write table also gets an
-- insert/update policy scoped to membership; no table gets a delete policy
-- for members (retention rule D10). Expired projects are deleted by a
-- service-role job.
create policy read_projects on projects for select using (is_member(id));
create policy read_members  on project_members for select using (is_member(project_id));
create policy read_profiles on profiles for select using (
  id = auth.uid() or exists (
    select 1 from project_members a join project_members b on a.project_id = b.project_id
    where a.user_id = auth.uid() and b.user_id = profiles.id));

create policy read_plans     on plan_versions  for select using (is_member(project_id));
create policy read_rules     on ai_rules       for select using (is_member(project_id));
create policy read_tasks     on tasks          for select using (is_member(project_id));
create policy read_proposals on proposals      for select using (is_member(project_id));
create policy read_updates   on updates        for select using (is_member(project_id));
create policy read_links     on links          for select using (is_member(project_id));
create policy read_decisions on decisions      for select using (is_member(project_id));
create policy read_events    on events         for select using (
  is_member(project_id) and (cardinality(audience) = 0 or my_member_id(project_id) = any (audience)));
create policy read_approvals on plan_approvals for select using (
  exists (select 1 from plan_versions v where v.id = plan_version_id and is_member(v.project_id)));

-- Messages are visible only to sender and recipient.
create policy read_messages on messages for select using (
  my_member_id(project_id) in (from_member_id, to_member_id));

-- Settings, connections, triggers and cursors are private to their owner.
create policy own_settings on agent_settings for all using (
  exists (select 1 from project_members m where m.id = member_id and m.user_id = auth.uid()));
create policy own_connections on agent_connections for select using (user_id = auth.uid());
create policy own_triggers on run_triggers for all using (user_id = auth.uid());
create policy own_cursors on read_cursors for all using (
  exists (select 1 from project_members m where m.id = member_id and m.user_id = auth.uid()));

-- Write policies (insert/update) are added per table in 0002 alongside the
-- service functions; see LLD section 7.
