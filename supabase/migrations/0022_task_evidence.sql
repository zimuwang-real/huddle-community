-- A source flag is a task note. Only its task's owner can request an agent
-- check or mark it reviewed. Neither action changes the task or the source.
-- Keep the existing task_notes read policy and the original plain note RPC.
alter table task_notes
  add column if not exists source_contribution_id uuid,
  add column if not exists check_id uuid,
  add column if not exists check_requested_by uuid,
  add column if not exists check_requested_at timestamptz,
  add column if not exists check_result text check (char_length(check_result) between 1 and 2000),
  add column if not exists checked_at timestamptz,
  add column if not exists reviewed_by uuid,
  add column if not exists reviewed_at timestamptz;

do $$ begin
  alter table task_notes add constraint note_source_same_project foreign key (project_id, source_contribution_id)
    references updates (project_id, id);
exception when duplicate_object then null; end $$;
do $$ begin
  alter table task_notes add constraint note_requester_same_project foreign key (project_id, check_requested_by)
    references project_members (project_id, id);
exception when duplicate_object then null; end $$;
do $$ begin
  alter table task_notes add constraint note_reviewer_same_project foreign key (project_id, reviewed_by)
    references project_members (project_id, id);
exception when duplicate_object then null; end $$;
create unique index if not exists task_notes_open_source on task_notes (task_id, source_contribution_id)
  where source_contribution_id is not null and reviewed_at is null;
create unique index if not exists task_notes_check_id on task_notes (check_id) where check_id is not null;
create index if not exists task_notes_pending_check on task_notes (check_requested_by, project_id)
  where check_id is not null and checked_at is null;

-- The RPCs record these events. Reject synthetic receipts through direct inserts.
drop policy if exists task_check_events on events;
create policy task_check_events on events as restrictive for insert with check (
  type not in ('task_check_requested', 'task_check_answered', 'task_check_cancelled',
               'task_check_reviewed', 'task_check_reopened', 'task_note_added'));

create or replace function link_task_evidence(p_task uuid, p_note text, p_source uuid)
  returns uuid language plpgsql security definer set search_path = public as $$
declare
  t tasks%rowtype;
  me uuid;
  note_id uuid;
  existing task_notes%rowtype;
  body_text text := btrim(coalesce(p_note, ''));
begin
  -- Serialize concurrent requests for the same pair against assignment changes.
  select * into t from tasks where id = p_task and is_member(project_id) for update;
  if not found then raise exception 'Task not found.' using errcode = 'P0002'; end if;
  me := my_member_id(t.project_id);
  if current_via() is distinct from 'human' and
     (current_via() is distinct from 'agent' or effective_agent_mode(t.project_id) is distinct from 'active') then
    raise exception 'Linking evidence requires editing access. Tell your person now.' using errcode = '42501';
  end if;
  if t.owner_member_id is null or t.state in ('declined', 'cancelled') then
    raise exception 'Choose an assigned task that is still part of the project.' using errcode = '23514';
  end if;
  if char_length(body_text) not between 1 and 500 then
    raise exception 'Explain what to check in 1 to 500 characters.' using errcode = '23514';
  end if;
  if not exists (select 1 from updates where id = p_source and project_id = t.project_id and kind = 'contribution') then
    raise exception 'Choose a contribution from this project.' using errcode = '23514';
  end if;
  if exists (select 1 from events where project_id = t.project_id and type = 'contribution_replaces'
             and data->>'replaces' = p_source::text) then
    raise exception 'A newer contribution replaced this source. Link the newer one.' using errcode = 'HU409';
  end if;
  select * into existing from task_notes
    where task_id = t.id and source_contribution_id = p_source and reviewed_at is null;
  if found then
    if existing.member_id = me and existing.via = current_via()::text and existing.body = body_text then
      return existing.id;
    end if;
    raise exception 'This source is already flagged for this task. Your new note was not saved. Open the task to review the existing flag.' using errcode = 'HU409';
  end if;
  insert into task_notes (task_id, project_id, member_id, via, body, source_contribution_id)
    values (t.id, t.project_id, me, current_via(), body_text, p_source) returning id into note_id;
  insert into events (project_id, actor_member_id, actor_via, type, subject_id, data)
    values (t.project_id, me, current_via(), 'task_note_added', t.id,
            jsonb_build_object('title', t.title, 'owner_member_id', t.owner_member_id, 'note', body_text,
                               'note_id', note_id, 'source_contribution_id', p_source));
  return note_id;
end $$;

-- Take the same locks for requests and answers, before locking the note.
-- profiles exists even before the first personal agent setting is saved.
create or replace function lock_task_check_access(p_project uuid) returns void
  language plpgsql security definer set search_path = public as $$
begin
  perform 1 from projects where id = p_project for share;
  perform 1 from profiles where id = auth.uid() for share;
  if effective_agent_mode(p_project) is distinct from 'active' then
    raise exception 'Checking evidence requires Active access for the project and your agent.' using errcode = '42501';
  end if;
end $$;

create or replace function manage_task_check(p_note uuid, p_action text) returns void
  language plpgsql security definer set search_path = public as $$
declare
  t tasks%rowtype;
  n task_notes%rowtype;
  event_type text;
  token uuid;
begin
  if current_via() is distinct from 'human' then
    raise exception 'Only people can manage task checks.' using errcode = '42501';
  end if;
  select task.* into t from tasks task join task_notes note on note.task_id = task.id
    where note.id = p_note and note.source_contribution_id is not null and is_member(task.project_id)
    for share of task;
  if not found then raise exception 'Evidence link not found.' using errcode = 'P0002'; end if;
  if t.owner_member_id is null or t.owner_member_id is distinct from my_member_id(t.project_id) then
    raise exception 'Only the current task owner can manage this check.' using errcode = '42501';
  end if;
  if p_action = 'ask' then perform lock_task_check_access(t.project_id); end if;
  select * into n from task_notes where id = p_note for update;
  token := n.check_id;
  case p_action
    when 'ask' then
      if t.state in ('cancelled', 'declined') or n.reviewed_at is not null or n.checked_at is not null then
        raise exception 'This check is closed or already answered.' using errcode = 'HU409';
      end if;
      if token is not null then return; end if;
      event_type := 'task_check_requested';
      token := gen_random_uuid();
      update task_notes set check_id = token, check_requested_by = t.owner_member_id, check_requested_at = now()
        where id = p_note;
    when 'cancel' then
      if token is null or n.checked_at is not null then return; end if;
      event_type := 'task_check_cancelled';
      update task_notes set check_id = null, check_requested_by = null, check_requested_at = null where id = p_note;
    when 'review' then
      if n.reviewed_at is not null then return; end if;
      event_type := 'task_check_reviewed';
      update task_notes set reviewed_at = now(), reviewed_by = t.owner_member_id,
        check_id = case when checked_at is not null then check_id end,
        check_requested_by = case when checked_at is not null then check_requested_by end,
        check_requested_at = case when checked_at is not null then check_requested_at end
        where id = p_note;
    when 'reopen' then
      if n.reviewed_at is null then return; end if;
      if exists (select 1 from task_notes where task_id = t.id and source_contribution_id = n.source_contribution_id
                 and reviewed_at is null) then
        raise exception 'This source already has an open flag on the task. Review that flag first.' using errcode = 'HU409';
      end if;
      event_type := 'task_check_reopened';
      update task_notes set reviewed_at = null, reviewed_by = null where id = p_note;
    else
      raise exception 'Unknown task check action.' using errcode = '23514';
  end case;
  insert into events (project_id, actor_member_id, actor_via, type, subject_id, data)
    values (t.project_id, t.owner_member_id, 'human', event_type, p_note,
            jsonb_build_object('task_id', t.id, 'owner_member_id', t.owner_member_id, 'check_id', token));
end $$;

-- A token identifies this particular request. A cancelled request must never
-- accept a late answer, even when the owner has already requested another check.
create or replace function answer_task_check(p_check uuid, p_result text) returns void
  language plpgsql security definer set search_path = public as $$
declare
  t tasks%rowtype;
  note_id uuid;
  result_text text := btrim(coalesce(p_result, ''));
begin
  if current_via() is distinct from 'agent' then
    raise exception 'Only the requesting person’s agent can answer this check.' using errcode = '42501';
  end if;
  if char_length(result_text) not between 1 and 2000 then
    raise exception 'Write a check result in 1 to 2,000 characters.' using errcode = '23514';
  end if;
  select task.* into t from tasks task join task_notes note on note.task_id = task.id
    where note.check_id = p_check and is_member(task.project_id) for share of task;
  if not found then raise exception 'This check is no longer available.' using errcode = 'HU409'; end if;
  if t.owner_member_id is null or t.owner_member_id is distinct from my_member_id(t.project_id) then
    raise exception 'Only the task owner’s agent can answer.' using errcode = '42501';
  end if;
  perform lock_task_check_access(t.project_id);
  update task_notes set check_result = result_text, checked_at = now()
    where check_id = p_check and check_requested_by = t.owner_member_id and source_contribution_id is not null
      and checked_at is null and reviewed_at is null and t.state not in ('declined', 'cancelled')
    returning id into note_id;
  if not found then raise exception 'This check is closed or already answered.' using errcode = 'HU409'; end if;
  insert into events (project_id, actor_member_id, actor_via, type, subject_id, data)
    values (t.project_id, t.owner_member_id, 'agent', 'task_check_answered', note_id,
            jsonb_build_object('task_id', t.id, 'owner_member_id', t.owner_member_id, 'check_id', p_check));
end $$;

-- Dropping access or changing who is responsible retires pending tokens.
-- Completed reports remain attributed to the member who requested them.
create or replace function cancel_pending_task_checks() returns trigger
  language plpgsql security definer set search_path = public as $$
declare
  task uuid;
  project uuid;
  person uuid;
  n record;
begin
  case tg_table_name
    when 'tasks' then task := new.id;
    when 'projects' then project := new.id;
    when 'agent_profiles' then
      person := new.user_id;
      perform 1 from profiles where id = person for no key update;
  end case;
  for n in
    select id, task_id, project_id, check_id, check_requested_by from task_notes
      where check_id is not null and checked_at is null and
        (task_id = task or project_id = project or
         check_requested_by in (select id from project_members where user_id = person))
      order by id for update
  loop
    update task_notes set check_id = null, check_requested_by = null, check_requested_at = null where id = n.id;
    insert into events (project_id, actor_via, type, subject_id, data)
      values (n.project_id, 'system', 'task_check_cancelled', n.id,
              jsonb_build_object('task_id', n.task_id, 'owner_member_id', n.check_requested_by, 'check_id', n.check_id));
  end loop;
  return new;
end $$;

create or replace trigger task_check_owner after update of owner_member_id, state on tasks
  for each row when (old.owner_member_id is distinct from new.owner_member_id or new.state in ('declined', 'cancelled'))
  execute function cancel_pending_task_checks();
create or replace trigger task_check_project after update of agent_limit on projects
  for each row when (new.agent_limit <> 'active') execute function cancel_pending_task_checks();
create or replace trigger task_check_person after insert or update of mode on agent_profiles
  for each row when (new.mode <> 'active') execute function cancel_pending_task_checks();

revoke execute on function lock_task_check_access(uuid), cancel_pending_task_checks() from public, anon, authenticated;
revoke execute on function link_task_evidence(uuid, text, uuid), manage_task_check(uuid, text),
  answer_task_check(uuid, text) from public, anon;
grant execute on function link_task_evidence(uuid, text, uuid), manage_task_check(uuid, text),
  answer_task_check(uuid, text) to authenticated;

insert into huddle_migrations (name) values ('0022_task_evidence.sql') on conflict do nothing;
