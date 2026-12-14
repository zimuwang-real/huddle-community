-- Project-wide ceiling for connected agents. Existing and new teams start
-- active. Reapplying this migration keeps any limits the team has chosen.
alter table projects add column if not exists agent_limit text not null default 'active'
  check (agent_limit in ('active', 'read_only', 'paused'));
alter table wake_requests add column if not exists cancelled_at timestamptz;

-- Read the underlying membership directly to avoid recursion through RLS.
-- Returns null outside the project. A human can check their own agent's
-- access without giving up any of their own permissions.
create or replace function public.effective_agent_mode(p_project uuid) returns text
  language sql stable security definer set search_path = public as $$
  select case
    when 'paused' in (p.agent_limit, a.mode) then 'paused'
    when 'read_only' in (p.agent_limit, a.mode) then 'read_only'
    else 'active'
  end
  from project_members m join projects p on p.id = m.project_id
  left join agent_profiles a on a.user_id = m.user_id
  where m.user_id = auth.uid() and m.project_id = p_project;
$$;

-- Project rows use is_member. Private messages and many functions accepting
-- just a file, task or decision ID use my_member_id instead.
create or replace function my_member_id(p uuid) returns uuid
  language sql stable security definer set search_path = public as $$
  select m.id from project_members m
    where m.project_id = p and m.user_id = auth.uid()
      and (current_via() = 'human' or effective_agent_mode(p) <> 'paused');
$$;

create or replace function is_member(p uuid) returns boolean
  language sql stable security definer set search_path = public as $$
  select my_member_id(p) is not null;
$$;

create or replace function shares_project(p_user uuid) returns boolean
  language sql stable security definer set search_path = public as $$
  select exists (select 1 from project_members m where m.user_id = p_user and is_member(m.project_id));
$$;

-- A personally paused hook keeps its place with an empty body. Return only
-- the marker, respecting event audiences and excluding project-level pauses.
create or replace function public.agent_briefing_marker() returns bigint
  language sql stable security definer set search_path = public as $$
  select coalesce(max(e.id), 0)
  from project_members m join projects p on p.id = m.project_id
  join events e on e.project_id = p.id
  where current_via() = 'agent' and m.user_id = auth.uid() and p.agent_limit <> 'paused'
    and (cardinality(e.audience) = 0 or m.id = any(e.audience));
$$;

create or replace function public.set_project_agent_limit(p_project uuid, p_limit text) returns void
  language plpgsql security definer set search_path = public as $$
declare
  v_member uuid;
  v_role member_role;
  v_old text;
begin
  if current_via() is distinct from 'human' then
    raise exception 'Only people can change agent access.' using errcode = '42501';
  end if;
  if p_limit is null or p_limit not in ('active', 'read_only', 'paused') then
    raise exception 'Unknown project agent limit.' using errcode = '23514';
  end if;
  -- A teammate acting on a stale page cannot loosen a newer restriction.
  select m.id, m.role, p.agent_limit into v_member, v_role, v_old
    from projects p join project_members m on m.project_id = p.id
    where p.id = p_project and m.user_id = auth.uid() for update of p;
  if not found then
    raise exception 'You are not a member of this project.' using errcode = '42501';
  end if;
  if v_old = p_limit then return; end if;
  if v_role <> 'owner' and (v_old = 'paused' or p_limit = 'active') then
    raise exception 'Only the project owner can increase agent access.' using errcode = '42501';
  end if;
  update projects set agent_limit = p_limit where id = p_project;
  if p_limit <> 'active' then
    update wake_requests set cancelled_at = now()
      where project_id = p_project and done_at is null and cancelled_at is null;
  end if;
  insert into events (project_id, actor_member_id, actor_via, type, data)
    values (p_project, v_member, 'human', 'project_agent_limit_changed', jsonb_build_object('mode', p_limit));
end $$;

-- Leave the existing author checks in place. Only the setter above records
-- changes of access. Message receipts, read cursors and decision receipts
-- remain available in Read-only under their existing recipient checks.
drop policy if exists project_updates_limit on updates;
create policy project_updates_limit on updates as restrictive for insert with check (
  current_via() = 'human' or effective_agent_mode(project_id) = 'active');
drop policy if exists project_messages_limit on messages;
create policy project_messages_limit on messages as restrictive for insert with check (
  current_via() = 'human' or effective_agent_mode(project_id) = 'active');
drop policy if exists project_access_event on events;
create policy project_access_event on events as restrictive for insert with check (
  type <> 'project_agent_limit_changed');

-- The plan, task, decision and file RPCs run as their owner and bypass
-- policies. Guard the actual rows, including pending files with no event.
-- A shared lock orders writes against any concurrent change of the ceiling.
create or replace function guard_project_agent_write() returns trigger
  language plpgsql security definer set search_path = public as $$
declare
  v_project uuid;
begin
  if current_via() = 'agent' then
    if tg_table_name = 'decisions' and tg_op = 'UPDATE'
       and (to_jsonb(new) - 'asker_seen_at') = (to_jsonb(old) - 'asker_seen_at') then
      return new;
    end if;
    v_project := case when tg_op = 'DELETE' then old.project_id else new.project_id end;
    perform assert_agent_active();
    perform 1 from projects p join project_members m on m.project_id = p.id
      where p.id = v_project and m.user_id = auth.uid() and p.agent_limit = 'active' for share of p;
    if not found then
      raise exception 'This project limits agents to Read-only or Paused. Tell your person now. Only the project owner can allow editing.' using errcode = '42501';
    end if;
  end if;
  if tg_op = 'DELETE' then return old; end if;
  return new;
end $$;

create or replace trigger project_agent_write before insert or update on plan_versions
  for each row execute function guard_project_agent_write();
create or replace trigger project_agent_write before insert or update on tasks
  for each row execute function guard_project_agent_write();
create or replace trigger project_agent_write before insert on task_notes
  for each row execute function guard_project_agent_write();
create or replace trigger project_agent_write before insert or update on decisions
  for each row execute function guard_project_agent_write();
create or replace trigger project_agent_write before insert or update or delete on attachments
  for each row execute function guard_project_agent_write();
create or replace trigger project_agent_write before insert on events
  for each row execute function guard_project_agent_write();

-- A cancelled request stays in the hourly count but never reappears, blocks
-- a fresh ask or gets attributed to a later agent as completed work.
drop policy if exists wake_requests_read on wake_requests;
create policy wake_requests_read on wake_requests for select using (
  is_member(project_id) and cancelled_at is null);

create or replace function request_agent_wake(p_project uuid, p_reason text)
  returns uuid language plpgsql security definer set search_path = public as $$
declare
  v_me uuid;
  v_id uuid;
begin
  if current_via() is distinct from 'human' then
    raise exception 'only people ask agents to plan, on the project page' using errcode = '42501';
  end if;
  select m.id into v_me from project_members m join projects p on p.id = m.project_id
    where m.project_id = p_project and m.user_id = auth.uid() for update of p;
  if v_me is null then
    raise exception 'you are not a member of this project' using errcode = '42501';
  end if;
  if effective_agent_mode(p_project) is distinct from 'active' then
    raise exception 'Planning requires Active access for the project and your agent.' using errcode = '42501';
  end if;
  if exists (select 1 from wake_requests where project_id = p_project and done_at is null
               and cancelled_at is null and created_at > now() - interval '2 minutes') then
    return null;
  end if;
  if (select count(*) from wake_requests where requested_by = v_me and created_at > now() - interval '1 hour') >= 20 then
    raise exception 'you asked agents 20 times this hour; wait a little before asking again' using errcode = '42501';
  end if;
  insert into wake_requests (project_id, requested_by, reason) values (p_project, v_me, p_reason) returning id into v_id;
  insert into events (project_id, actor_member_id, actor_via, type, subject_id, data)
    values (p_project, v_me, 'human', 'agent_wake_requested', v_id, jsonb_build_object('reason', p_reason));
  return v_id;
end $$;

-- One planning request can cover several uploads. A new brief, a removal or
-- a fresh request changes the reference even inside the two-minute window.
create or replace function planning_reference(p_project uuid) returns text
  language sql stable security invoker set search_path = public as $$
    select max(id)::text from events where project_id = p_project
      and type in ('agent_wake_requested', 'context_added', 'context_removed');
$$;
revoke execute on function planning_reference(uuid) from public, anon;
grant execute on function planning_reference(uuid) to authenticated;

-- Unrelated edits must never answer a planning request. Only a reply to the
-- current reference counts. A stale or duplicate reply rolls back its changes.
create or replace function finish_wake_requests() returns trigger
  language plpgsql security definer set search_path = public as $$
declare
  v_ref text := nullif(current_setting('huddle.planning_ref', true), '');
begin
  if v_ref is not null and new.actor_via = 'agent' and new.type in ('plan_drafted', 'plan_changed', 'tasks_suggested') then
    if v_ref is distinct from planning_reference(new.project_id) then
      raise exception 'The brief or planning request changed. Read whats_new and get_project_context again before replying.' using errcode = 'HU409';
    end if;
    update wake_requests set done_at = new.at, done_by = new.actor_member_id
      where project_id = new.project_id and done_at is null and cancelled_at is null
        and created_at > now() - interval '7 days';
    if not found then
      raise exception 'That planning request has already been answered or closed. Check whats_new before doing more.' using errcode = 'HU409';
    end if;
  end if;
  return new;
end $$;

revoke execute on function effective_agent_mode(uuid), agent_briefing_marker(), set_project_agent_limit(uuid, text),
  request_agent_wake(uuid, text) from public, anon;
grant execute on function effective_agent_mode(uuid), agent_briefing_marker(), set_project_agent_limit(uuid, text),
  request_agent_wake(uuid, text) to authenticated;
revoke execute on function guard_project_agent_write(), finish_wake_requests() from public, anon, authenticated;

insert into huddle_migrations (name) values ('0021_project_agent_access.sql') on conflict do nothing;
