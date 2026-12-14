-- Free-play run 6 fixes (2026-11-18):
--   F2: a teammate couldn't take over a sick or blocked owner's task. A teammate (or their agent) now
--       asks to take a task over and the owner (or the owner's active agent) says yes or no; an owner
--       can also offer a task to anyone in the team, and the first to accept takes it. As in 0015,
--       nobody takes a teammate's task without that person's yes.
--   F4: an instructor's correction couldn't reach a task owned by someone else. Any member (or their
--       agent) adds a short note to any task; it shows on the task and reaches its owner.
--
-- Idempotent, and backward compatible with the app deployed before it: the old functions keep their
-- signatures (offer_task with three arguments, answer_task_offer, set_own_task_state), new columns are
-- empty, and the old app simply doesn't show take-over requests, open offers or notes.

-- ---------- 1. take-over requests (F2) ----------

alter table tasks add column if not exists takeover_by   uuid;
alter table tasks add column if not exists takeover_at   timestamptz;
alter table tasks add column if not exists takeover_note text;
do $$ begin
  alter table tasks add constraint tasks_takeover_by_same_project
    foreign key (project_id, takeover_by) references project_members (project_id, id);
exception when duplicate_object then null; end $$;
do $$ begin
  alter table tasks add constraint tasks_takeover_note_length check (takeover_note is null or char_length(takeover_note) <= 500);
exception when duplicate_object then null; end $$;
do $$ begin
  alter table tasks add constraint tasks_takeover_complete check ((takeover_by is null) = (takeover_at is null));
exception when duplicate_object then null; end $$;
create index if not exists tasks_takeover_by on tasks (takeover_by) where takeover_by is not null;

-- ---------- 2. offers to anyone in the team (F2) ----------
-- An open offer has offered_by and offered_at but no offered_to. 0015's constraint required all three
-- together; this one allows the open form and still refuses half-written offers.

alter table tasks drop constraint if exists tasks_offer_complete;
do $$ begin
  alter table tasks add constraint tasks_offer_complete_v2
    check ((offered_by is null) = (offered_at is null) and (offered_to is null or offered_by is not null));
exception when duplicate_object then null; end $$;

-- A person's own writes to tasks (the page). As in 0015, plus: take-over requests go through the
-- functions below, not direct writes.
create or replace function guard_task_change() returns trigger
  language plpgsql set search_path = public as $$
declare
  v_me uuid;
begin
  if current_user <> 'authenticated' or current_via() is distinct from 'human' then
    return new;
  end if;
  v_me := my_member_id(new.project_id);
  if tg_op = 'INSERT' then
    if new.offered_to is not null or new.offered_by is not null then
      raise exception 'hand a task over after adding it' using errcode = '42501';
    end if;
    if new.takeover_by is not null then
      raise exception 'ask to take a task over after it exists' using errcode = '42501';
    end if;
    return new;
  end if;
  if old.owner_member_id is not null and old.owner_member_id <> v_me then
    raise exception 'this task is %''s; only % can change it', member_name(old.owner_member_id), member_name(old.owner_member_id)
      using errcode = '42501';
  end if;
  if new.owner_member_id is distinct from old.owner_member_id and new.owner_member_id is not null
     and new.owner_member_id <> v_me and new.state <> 'proposed'
     and exists (select 1 from project_members where id = new.owner_member_id and project_id = new.project_id) then
    raise exception '% decides whether to take this task: hand it to them, and they accept or decline', member_name(new.owner_member_id)
      using errcode = '42501';
  end if;
  if (new.offered_to, new.offered_by, new.offered_at, new.offer_note)
     is distinct from (old.offered_to, old.offered_by, old.offered_at, old.offer_note) then
    raise exception 'hand tasks over with "Hand to"; the other person accepts or declines' using errcode = '42501';
  end if;
  if (new.takeover_by, new.takeover_at, new.takeover_note) is distinct from (old.takeover_by, old.takeover_at, old.takeover_note) then
    raise exception 'answer a take-over request with its Let them take it or Keep it buttons' using errcode = '42501';
  end if;
  return new;
end $$;

-- The owner (person or active agent), or anyone for an unowned task, offers it to one member
-- (p_to), or to anyone in the team (p_anyone: the first to accept takes it). p_to null without
-- p_anyone takes the offer back.
create or replace function offer_task(p_task uuid, p_to uuid, p_note text, p_anyone boolean)
  returns void language plpgsql security definer set search_path = public as $$
declare
  v_task tasks%rowtype;
  v_member uuid;
begin
  select * into v_task from tasks where id = p_task for update;
  v_member := my_member_id(v_task.project_id);
  if v_task.id is null or v_member is null then
    raise exception 'no such task' using errcode = 'P0002';
  end if;
  perform assert_agent_active();
  if current_via() is null then
    raise exception 'only a member can hand a task over' using errcode = '42501';
  end if;
  if p_to is null and not coalesce(p_anyone, false) then
    if v_task.offered_by is null then
      raise exception 'this task isn''t being handed to anyone' using errcode = 'HU409';
    end if;
    if v_member not in (v_task.offered_by, coalesce(v_task.owner_member_id, v_task.offered_by)) then
      raise exception 'only whoever handed it over takes the offer back' using errcode = '42501';
    end if;
    update tasks set offered_to = null, offered_by = null, offered_at = null, offer_note = null, updated_at = now()
      where id = p_task;
    insert into events (project_id, actor_member_id, actor_via, type, subject_id, data)
      values (v_task.project_id, v_member, current_via(), 'task_offer_withdrawn', p_task,
              jsonb_build_object('was_offered_to', v_task.offered_to, 'title', v_task.title));
    return;
  end if;
  if p_to is not null and coalesce(p_anyone, false) then
    raise exception 'hand it to one teammate or offer it to anyone, not both' using errcode = '22023';
  end if;
  if v_task.owner_member_id is not null and v_task.owner_member_id <> v_member then
    raise exception 'this task is %''s; only % (or their agent) can hand it over. To take it over, ask them with take_over_task (on the page: Ask to take this over)',
      member_name(v_task.owner_member_id), member_name(v_task.owner_member_id) using errcode = '42501';
  end if;
  if v_task.state in ('done', 'cancelled', 'declined') then
    raise exception 'this task is finished; add a new one instead' using errcode = '23514';
  end if;
  if p_to is not null and not exists (select 1 from project_members where id = p_to and project_id = v_task.project_id) then
    raise exception 'that person isn''t in this project; use a member id from get_project' using errcode = '23503';
  end if;
  if p_to is not null and (p_to = v_task.owner_member_id or (v_task.owner_member_id is null and p_to = v_member)) then
    raise exception 'it''s already theirs to take: accept it instead of handing it over' using errcode = '23514';
  end if;
  if char_length(coalesce(p_note, '')) > 500 then
    raise exception 'keep the note short (up to 500 characters)' using errcode = '23514';
  end if;
  update tasks set offered_to = p_to, offered_by = v_member, offered_at = now(),
         offer_note = nullif(btrim(coalesce(p_note, '')), ''), updated_at = now()
    where id = p_task;
  insert into events (project_id, actor_member_id, actor_via, type, subject_id, data)
    values (v_task.project_id, v_member, current_via(), 'task_offered', p_task,
            jsonb_build_object('to_member_id', p_to, 'anyone', coalesce(p_anyone, false), 'title', v_task.title,
                               'note', nullif(btrim(coalesce(p_note, '')), '')));
end $$;

-- The deployed app's three-argument form.
create or replace function offer_task(p_task uuid, p_to uuid, p_note text)
  returns void language sql security definer set search_path = public as $$
  select offer_task(p_task, p_to, p_note, false);
$$;

-- The member a task was handed to (person or active agent) accepts or declines it; for an offer to
-- anyone in the team, any other member accepts it (declining needs no answer).
create or replace function answer_task_offer(p_task uuid, p_accept boolean)
  returns void language plpgsql security definer set search_path = public as $$
declare
  v_task tasks%rowtype;
  v_member uuid;
  v_open boolean;
begin
  select * into v_task from tasks where id = p_task for update;
  v_member := my_member_id(v_task.project_id);
  if v_task.id is null or v_member is null then
    raise exception 'no such task' using errcode = 'P0002';
  end if;
  perform assert_agent_active();
  if current_via() is null then
    raise exception 'only a member can take a task' using errcode = '42501';
  end if;
  v_open := v_task.offered_to is null and v_task.offered_by is not null;
  if v_open then
    if v_member = v_task.owner_member_id or (v_task.owner_member_id is null and v_member = v_task.offered_by) then
      raise exception 'it''s already yours; take the offer back instead' using errcode = 'HU409';
    end if;
    if not p_accept then
      raise exception 'this task is offered to anyone in the team; you don''t need to decline it' using errcode = 'HU409';
    end if;
  elsif v_task.offered_to is distinct from v_member then
    raise exception 'this task isn''t being handed to you (or the offer was taken back, or someone else took it)' using errcode = 'HU409';
  end if;
  if v_task.state in ('done', 'cancelled') then
    raise exception 'this task is already finished' using errcode = 'HU409';
  end if;
  if p_accept then
    update tasks set owner_member_id = v_member,
           state = case when state in ('proposed', 'declined') then 'accepted' else state end,
           reviewed_by = case when created_via = 'agent' and reviewed_by is null then v_member else reviewed_by end,
           offered_to = null, offered_by = null, offered_at = null, offer_note = null,
           takeover_by = null, takeover_at = null, takeover_note = null, updated_at = now()
      where id = p_task;
  else
    update tasks set offered_to = null, offered_by = null, offered_at = null, offer_note = null, updated_at = now()
      where id = p_task;
  end if;
  insert into events (project_id, actor_member_id, actor_via, type, subject_id, data)
    values (v_task.project_id, v_member, current_via(), case when p_accept then 'task_handed_over' else 'task_offer_declined' end,
            p_task, jsonb_build_object('from_member_id', v_task.owner_member_id, 'offered_by', v_task.offered_by,
                                       'anyone', v_open, 'title', v_task.title));
end $$;

-- A teammate (person or active agent) asks to take over a task someone else owns. Returns what
-- happened: 'requested' (the owner decides), or 'taken' when nobody's yes was needed: the task had
-- no owner, or its owner had already offered it to anyone or to the caller. p_cancel takes the
-- caller's own request back ('withdrawn').
create or replace function request_task_takeover(p_task uuid, p_note text, p_cancel boolean)
  returns text language plpgsql security definer set search_path = public as $$
declare
  v_task tasks%rowtype;
  v_member uuid;
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
begin
  select * into v_task from tasks where id = p_task for update;
  v_member := my_member_id(v_task.project_id);
  if v_task.id is null or v_member is null then
    raise exception 'no such task' using errcode = 'P0002';
  end if;
  perform assert_agent_active();
  if current_via() is null then
    raise exception 'only a member can take a task over' using errcode = '42501';
  end if;
  if coalesce(p_cancel, false) then
    if v_task.takeover_by is distinct from v_member then
      raise exception 'you haven''t asked to take this task over' using errcode = 'HU409';
    end if;
    update tasks set takeover_by = null, takeover_at = null, takeover_note = null, updated_at = now() where id = p_task;
    insert into events (project_id, actor_member_id, actor_via, type, subject_id, data)
      values (v_task.project_id, v_member, current_via(), 'task_takeover_withdrawn', p_task,
              jsonb_build_object('title', v_task.title, 'owner_member_id', v_task.owner_member_id));
    return 'withdrawn';
  end if;
  if v_task.state in ('done', 'cancelled', 'declined') then
    raise exception 'this task is finished; add a new one instead' using errcode = '23514';
  end if;
  if v_task.owner_member_id = v_member then
    raise exception 'this task is already yours' using errcode = 'HU409';
  end if;
  if char_length(coalesce(v_note, '')) > 500 then
    raise exception 'keep the note short (up to 500 characters)' using errcode = '23514';
  end if;
  -- Already offered to the caller or to anyone, or nobody owns it: take it now.
  if v_task.offered_to = v_member or (v_task.offered_to is null and v_task.offered_by is not null) then
    perform answer_task_offer(p_task, true);
    return 'taken';
  end if;
  if v_task.owner_member_id is null then
    update tasks set owner_member_id = v_member,
           state = case when state in ('proposed', 'declined') then 'accepted' else state end,
           reviewed_by = case when created_via = 'agent' and reviewed_by is null then v_member else reviewed_by end,
           offered_to = null, offered_by = null, offered_at = null, offer_note = null,
           takeover_by = null, takeover_at = null, takeover_note = null, updated_at = now()
      where id = p_task;
    insert into events (project_id, actor_member_id, actor_via, type, subject_id, data)
      values (v_task.project_id, v_member, current_via(), 'task_claimed', p_task, jsonb_build_object('title', v_task.title));
    return 'taken';
  end if;
  if v_task.takeover_by is not null and v_task.takeover_by <> v_member then
    raise exception '% already asked to take this task over; % (or their agent) answers that first',
      member_name(v_task.takeover_by), member_name(v_task.owner_member_id) using errcode = 'HU409';
  end if;
  update tasks set takeover_by = v_member, takeover_at = now(), takeover_note = v_note, updated_at = now() where id = p_task;
  insert into events (project_id, actor_member_id, actor_via, type, subject_id, data)
    values (v_task.project_id, v_member, current_via(), 'task_takeover_requested', p_task,
            jsonb_build_object('title', v_task.title, 'owner_member_id', v_task.owner_member_id, 'note', v_note));
  return 'requested';
end $$;

-- The owner (person or active agent) lets the teammate take the task over, or keeps it.
create or replace function answer_task_takeover(p_task uuid, p_accept boolean)
  returns void language plpgsql security definer set search_path = public as $$
declare
  v_task tasks%rowtype;
  v_member uuid;
begin
  select * into v_task from tasks where id = p_task for update;
  v_member := my_member_id(v_task.project_id);
  if v_task.id is null or v_member is null then
    raise exception 'no such task' using errcode = 'P0002';
  end if;
  perform assert_agent_active();
  if current_via() is null then
    raise exception 'only a member can answer a take-over request' using errcode = '42501';
  end if;
  if v_task.takeover_by is null then
    raise exception 'nobody is asking to take this task over (or they took the request back)' using errcode = 'HU409';
  end if;
  if v_task.owner_member_id is distinct from v_member then
    raise exception 'only %, who owns this task (or their agent), answers a request to take it over', member_name(v_task.owner_member_id)
      using errcode = '42501';
  end if;
  if p_accept then
    update tasks set owner_member_id = v_task.takeover_by,
           state = case when state in ('proposed', 'declined') then 'accepted' else state end,
           offered_to = null, offered_by = null, offered_at = null, offer_note = null,
           takeover_by = null, takeover_at = null, takeover_note = null, updated_at = now()
      where id = p_task;
  else
    update tasks set takeover_by = null, takeover_at = null, takeover_note = null, updated_at = now() where id = p_task;
  end if;
  insert into events (project_id, actor_member_id, actor_via, type, subject_id, data)
    values (v_task.project_id, v_member, current_via(), case when p_accept then 'task_taken_over' else 'task_takeover_declined' end,
            p_task, jsonb_build_object('from_member_id', v_member, 'to_member_id', v_task.takeover_by, 'title', v_task.title));
end $$;

-- As in 0015, plus: an agent accepts an offer to anyone in the team for its person.
create or replace function set_own_task_state(p_task uuid, p_state task_state)
  returns task_state language plpgsql security definer set search_path = public as $$
declare
  v_task tasks%rowtype;
  v_member uuid;
begin
  select * into v_task from tasks where id = p_task for update;
  if not found then
    raise exception 'no such task' using errcode = 'P0002';
  end if;
  v_member := my_member_id(v_task.project_id);
  if v_member is null then
    raise exception 'no such task' using errcode = 'P0002';
  end if;
  if current_via() is distinct from 'agent' then
    raise exception 'only agents use this; people change tasks on the page' using errcode = '42501';
  end if;
  perform assert_agent_active();
  if v_task.offered_to = v_member and p_state in ('accepted', 'declined') then
    perform answer_task_offer(p_task, p_state = 'accepted');
    return v_task.state;
  end if;
  if v_task.offered_to is null and v_task.offered_by is not null and p_state = 'accepted'
     and v_task.owner_member_id is distinct from v_member then
    perform answer_task_offer(p_task, true);
    return v_task.state;
  end if;
  if v_task.owner_member_id is distinct from v_member then
    raise exception 'you can only change tasks your own person owns; to take this one over, ask its owner with take_over_task' using errcode = '42501';
  end if;
  if p_state = 'proposed' then
    raise exception 'a task can''t go back to proposed' using errcode = '23514';
  end if;
  update tasks set state = p_state, updated_at = now(),
         reviewed_by = case when created_via = 'agent' and reviewed_by is null then v_member else reviewed_by end
    where id = p_task;
  insert into events (project_id, actor_member_id, actor_via, type, subject_id, data)
    values (v_task.project_id, v_member, 'agent', 'task_state', p_task, jsonb_build_object('from', v_task.state, 'to', p_state));
  return v_task.state;
end $$;

-- ---------- 3. notes on tasks (F4) ----------

create table if not exists task_notes (
  id         uuid primary key default gen_random_uuid(),
  task_id    uuid not null references tasks (id) on delete cascade,
  project_id uuid not null references projects (id) on delete cascade,
  member_id  uuid not null,
  via        text not null check (via in ('human', 'agent')),
  body       text not null check (char_length(body) between 1 and 500),
  created_at timestamptz not null default now()
);
do $$ begin
  alter table task_notes add constraint task_notes_member_same_project
    foreign key (project_id, member_id) references project_members (project_id, id);
exception when duplicate_object then null; end $$;
create index if not exists task_notes_task on task_notes (task_id, created_at);

alter table task_notes enable row level security;
revoke all on task_notes from anon, authenticated;
grant select on task_notes to authenticated;
drop policy if exists task_notes_read on task_notes;
create policy task_notes_read on task_notes for select using (is_member(project_id));

-- Any member (person or active agent) adds a short note to any task in their project, e.g. a
-- correction from the instructor. Only the owner changes the task itself (edit_task).
create or replace function add_task_note(p_task uuid, p_note text)
  returns uuid language plpgsql security definer set search_path = public as $$
declare
  v_task tasks%rowtype;
  v_member uuid;
  v_note text := btrim(coalesce(p_note, ''));
  v_id uuid;
begin
  select * into v_task from tasks where id = p_task;
  v_member := my_member_id(v_task.project_id);
  if v_task.id is null or v_member is null then
    raise exception 'no such task' using errcode = 'P0002';
  end if;
  perform assert_agent_active();
  if current_via() is null then
    raise exception 'only a member can add a note' using errcode = '42501';
  end if;
  if v_note = '' then
    raise exception 'write the note' using errcode = '23514';
  end if;
  if char_length(v_note) > 500 then
    raise exception 'keep a task note to 500 characters; put longer material in a contribution and say where it is' using errcode = '23514';
  end if;
  insert into task_notes (task_id, project_id, member_id, via, body)
    values (p_task, v_task.project_id, v_member, current_via(), v_note) returning id into v_id;
  insert into events (project_id, actor_member_id, actor_via, type, subject_id, data)
    values (v_task.project_id, v_member, current_via(), 'task_note_added', p_task,
            jsonb_build_object('title', v_task.title, 'owner_member_id', v_task.owner_member_id, 'note', v_note, 'note_id', v_id));
  return v_id;
end $$;

-- ---------- grants ----------

revoke execute on function offer_task(uuid, uuid, text, boolean), request_task_takeover(uuid, text, boolean),
  answer_task_takeover(uuid, boolean), add_task_note(uuid, text) from public, anon;
grant execute on function offer_task(uuid, uuid, text, boolean), request_task_takeover(uuid, text, boolean),
  answer_task_takeover(uuid, boolean), add_task_note(uuid, text) to authenticated;

insert into huddle_migrations (name) values ('0017_takeovers_open_offers_task_notes.sql') on conflict do nothing;
