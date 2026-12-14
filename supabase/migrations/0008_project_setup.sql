-- Huddle: set a project up with the team's AI agents.
--   1. People add the course requirements and project context (uploaded
--      files' text or pasted text). Members and their agents read it.
--   2. Each person says what they'd like to do more or less of in this
--      project (e.g. more writing, less coding). Teammates and agents read it.
--   3. An agent drafts the plan (a plan version with status 'draft') and
--      suggests who does what (tasks in state 'proposed', created by the agent).
--   4. A person edits the draft and confirms it, which makes it the current
--      plan and starts the project; each suggested task is accepted (as
--      edited) or declined by a person.
-- Agents never confirm anything. Safe to paste more than once.

-- ---------- projects: setting up until a plan is confirmed ----------
alter table projects add column if not exists started_at timestamptz;
-- Projects that existed before this change are already under way.
update projects set started_at = created_at where started_at is null
  and not exists (select 1 from huddle_migrations where name = '0008_project_setup.sql');

-- ---------- 1. course requirements and project context ----------
create table if not exists project_context (
  id         uuid primary key default gen_random_uuid(),
  project_id uuid not null references projects (id) on delete cascade,
  title      text not null check (char_length(btrim(title)) between 1 and 200),
  source     text not null check (source in ('file', 'text')),
  file_name  text check (file_name is null or char_length(file_name) <= 255),
  content    text not null check (char_length(content) between 1 and 100000),
  added_by   uuid not null,
  added_via  actor_via not null,
  created_at timestamptz not null default now(),
  removed_at timestamptz,
  removed_by uuid,
  foreign key (project_id, added_by) references project_members (project_id, id),
  foreign key (project_id, removed_by) references project_members (project_id, id)
);
create index if not exists project_context_project on project_context (project_id, created_at);

alter table project_context enable row level security;
revoke all on project_context from anon, authenticated;
grant select, insert on project_context to authenticated;
grant update (removed_at, removed_by) on project_context to authenticated;

drop policy if exists project_context_read on project_context;
drop policy if exists project_context_insert on project_context;
drop policy if exists project_context_remove on project_context;
create policy project_context_read on project_context for select using (is_member(project_id));
create policy project_context_insert on project_context for insert with check (
  current_via() = 'human' and added_via = 'human' and added_by = my_member_id(project_id));
-- Any member, as a person, can take an item out of the context (it's kept, hidden).
create policy project_context_remove on project_context for update using (
  current_via() = 'human' and is_member(project_id))
  with check (removed_by = my_member_id(project_id));

-- ---------- 2. each person's preferences in a project ----------
create table if not exists member_preferences (
  member_id  uuid primary key,
  project_id uuid not null,
  more_of    text not null default '' check (char_length(more_of) <= 500),
  less_of    text not null default '' check (char_length(less_of) <= 500),
  notes      text not null default '' check (char_length(notes) <= 1000),
  updated_at timestamptz not null default now(),
  foreign key (project_id, member_id) references project_members (project_id, id) on delete cascade
);

alter table member_preferences enable row level security;
revoke all on member_preferences from anon, authenticated;
grant select, insert, update (more_of, less_of, notes, updated_at) on member_preferences to authenticated;

drop policy if exists member_preferences_read on member_preferences;
drop policy if exists member_preferences_insert on member_preferences;
drop policy if exists member_preferences_update on member_preferences;
create policy member_preferences_read on member_preferences for select using (is_member(project_id));
create policy member_preferences_insert on member_preferences for insert with check (
  current_via() = 'human' and member_id = my_member_id(project_id));
create policy member_preferences_update on member_preferences for update using (
  current_via() = 'human' and member_id = my_member_id(project_id))
  with check (member_id = my_member_id(project_id));

-- ---------- 3. agents suggest tasks ----------
-- A suggestion is waiting for people while it was created by an agent and
-- nobody has reviewed it yet.
alter table tasks add column if not exists reviewed_by uuid;
do $$ begin
  alter table tasks add constraint tasks_reviewer_by_same_project
    foreign key (project_id, reviewed_by) references project_members (project_id, id);
exception when duplicate_object then null; end $$;

-- An active agent may add a task only as a suggestion: state 'proposed',
-- labelled as created by its own member through an agent. People decide.
drop policy if exists tasks_insert_agent_suggestion on tasks;
create policy tasks_insert_agent_suggestion on tasks for insert with check (
  current_via() = 'agent'
  and agent_mode() = 'active'
  and created_via = 'agent'
  and state = 'proposed'
  and reviewed_by is null
  and created_by_member = my_member_id(project_id));

-- An agent drafts a plan. It never becomes current without a person.
create or replace function draft_plan(p_project uuid, p_body_md text, p_summary text)
  returns int language plpgsql security definer set search_path = public as $$
declare
  v_member uuid := my_member_id(p_project);
  v_via actor_via := current_via();
  v_current int;
  v_next int;
begin
  if v_member is null or v_via is null then
    raise exception 'only a member can draft the plan' using errcode = '42501';
  end if;
  if v_via = 'agent' and agent_mode() <> 'active' then
    raise exception 'your person set you to read-only or paused' using errcode = '42501';
  end if;
  select version into v_current from plan_versions
    where project_id = p_project and status = 'approved' for update;
  select coalesce(max(version), 0) + 1 into v_next from plan_versions where project_id = p_project;
  insert into plan_versions (project_id, version, status, body_md, change_summary, based_on,
                             authored_by, authored_via)
    values (p_project, v_next, 'draft', p_body_md,
            coalesce(nullif(btrim(p_summary), ''), 'Drafted plan'), v_current, v_member, v_via);
  insert into events (project_id, actor_member_id, actor_via, type, data)
    values (p_project, v_member, v_via, 'plan_drafted',
            jsonb_build_object('version', v_next, 'summary', p_summary));
  return v_next;
end $$;

-- A person confirms a draft, usually after editing it: the edited text
-- becomes the current plan, the draft is kept as superseded, and the project
-- starts if it hadn't.
create or replace function confirm_plan(p_project uuid, p_draft int, p_body_md text, p_summary text)
  returns int language plpgsql security definer set search_path = public as $$
declare
  v_member uuid := my_member_id(p_project);
  v_draft plan_versions%rowtype;
  v_current int;
  v_next int;
begin
  if v_member is null or current_via() is distinct from 'human' then
    raise exception 'only a member, as a person, can confirm the plan' using errcode = '42501';
  end if;
  select * into v_draft from plan_versions
    where project_id = p_project and version = p_draft for update;
  if not found or v_draft.status <> 'draft' then
    raise exception 'that draft was already confirmed or discarded; reload the page' using errcode = 'P0002';
  end if;
  select version into v_current from plan_versions
    where project_id = p_project and status = 'approved' for update;
  update plan_versions set status = 'superseded' where id = v_draft.id;
  update plan_versions set status = 'superseded' where project_id = p_project and status = 'approved';
  select coalesce(max(version), 0) + 1 into v_next from plan_versions where project_id = p_project;
  insert into plan_versions (project_id, version, status, body_md, change_summary, based_on,
                             authored_by, authored_via, approved_at)
    values (p_project, v_next, 'approved', p_body_md,
            coalesce(nullif(btrim(p_summary), ''), format('Confirmed draft v%s', p_draft)), v_current,
            v_member, 'human', now());
  update projects set started_at = coalesce(started_at, now()) where id = p_project;
  insert into events (project_id, actor_member_id, actor_via, type, data)
    values (p_project, v_member, 'human', 'plan_confirmed',
            jsonb_build_object('version', v_next, 'draft', p_draft, 'summary', p_summary));
  return v_next;
end $$;

create or replace function discard_plan_draft(p_project uuid, p_draft int)
  returns void language plpgsql security definer set search_path = public as $$
declare
  v_member uuid := my_member_id(p_project);
begin
  if v_member is null or current_via() is distinct from 'human' then
    raise exception 'only a member, as a person, can discard a draft' using errcode = '42501';
  end if;
  update plan_versions set status = 'rejected'
    where project_id = p_project and version = p_draft and status = 'draft';
  if not found then
    raise exception 'that draft was already confirmed or discarded; reload the page' using errcode = 'P0002';
  end if;
  insert into events (project_id, actor_member_id, actor_via, type, data)
    values (p_project, v_member, 'human', 'plan_draft_discarded', jsonb_build_object('draft', p_draft));
end $$;

-- Saving the plan by hand also starts the project. Otherwise as in 0002.
create or replace function save_plan(p_project uuid, p_body_md text, p_change_summary text)
  returns int language plpgsql security definer set search_path = public as $$
declare
  v_member uuid := my_member_id(p_project);
  v_current int;
  v_next int;
begin
  if v_member is null or current_via() is distinct from 'human' then
    raise exception 'only a member, as a person, can change the plan' using errcode = '42501';
  end if;
  select version into v_current from plan_versions
    where project_id = p_project and status = 'approved' for update;
  select coalesce(max(version), 0) + 1 into v_next from plan_versions where project_id = p_project;
  update plan_versions set status = 'superseded'
    where project_id = p_project and status = 'approved';
  insert into plan_versions (project_id, version, status, body_md, change_summary, based_on,
                             authored_by, authored_via, approved_at)
    values (p_project, v_next, 'approved', p_body_md,
            coalesce(nullif(p_change_summary, ''), 'Updated plan'), v_current,
            v_member, 'human', now());
  update projects set started_at = coalesce(started_at, now()) where id = p_project;
  insert into events (project_id, actor_member_id, actor_via, type, data)
    values (p_project, v_member, 'human', 'plan_changed',
            jsonb_build_object('version', v_next, 'summary', p_change_summary));
  return v_next;
end $$;

revoke execute on function draft_plan(uuid, text, text) from public, anon;
revoke execute on function confirm_plan(uuid, int, text, text) from public, anon;
revoke execute on function discard_plan_draft(uuid, int) from public, anon;
grant execute on function draft_plan(uuid, text, text) to authenticated;
grant execute on function confirm_plan(uuid, int, text, text) to authenticated;
grant execute on function discard_plan_draft(uuid, int) to authenticated;

insert into huddle_migrations (name) values ('0008_project_setup.sql') on conflict do nothing;
