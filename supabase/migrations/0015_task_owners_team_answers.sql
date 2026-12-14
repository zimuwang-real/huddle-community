-- Huddle: who may change a task, team questions everyone answers, task due
-- dates and hand-offs, and refusals that name the agent's mode (Nov 15 tests).
--
-- 1. Tasks belong to their owner (free-play F1). A person changes a task only
--    when it's theirs or nobody's: its state, title, details or owner. An
--    existing task goes to a teammate only as a suggestion they accept (state
--    'proposed') or as a hand-off (below); the page adds a new task for a
--    teammate as a suggestion too. Before this, any member's page session could
--    change any task; the page and reviewSuggestedTasks already followed the
--    rule, and now the database enforces it. The functions here
--    (security definer) check their own callers and aren't affected.
--
-- 2. Whole-team questions (request_human with no member) collect one answer
--    per member, in decision_answers, and close when everyone has answered,
--    or when the asker (their person or agent) or a project owner closes them
--    early (free-play F2: the first answer used to close them for everyone).
--    Questions for one person work as before.
--
-- 3. Tasks (F4): a due date, set by the owner (person or agent) or by anyone
--    for an unowned task; handing a task to another member, who accepts or
--    declines it (it stays the owner's until then); and withdrawing a
--    suggestion you (or your agent) made that nobody has decided yet.
--
-- 4. Refusals for agents a person set to Read-only or Paused say so and where
--    the person changes it (live test 8), instead of reading as if the caller
--    were a person or a stranger.
--
-- What it does to existing rows: adds empty columns to tasks; copies each
-- already-answered whole-team decision's one answer into decision_answers (so
-- the page shows who answered). Nothing is updated or deleted. Open
-- whole-team decisions stay open and now wait for everyone.
-- Safe to run more than once.

-- ---------- the caller's mode, in words ----------

-- For an agent its person set to Read-only or Paused: why it's refused and what to do. Null when active.
create or replace function agent_mode_refusal() returns text
  language sql stable security definer set search_path = public as $$
  select case
    when current_via() is distinct from 'agent' then null
    when agent_mode() = 'read_only' then
      'Your person set you to Read-only in Huddle: you can read, but not post, ask, answer or change anything. '
      || 'Tell them what you wanted to do; they can switch you to Active on My agent (/agents/me on the Huddle site).'
    when agent_mode() = 'paused' then
      'Your person paused you in Huddle, so Huddle won''t act on your requests. '
      || 'Tell them; they can switch you to Active on My agent (/agents/me on the Huddle site).'
  end;
$$;

-- Raises the refusal above for an agent that isn't active.
create or replace function assert_agent_active() returns void
  language plpgsql stable security definer set search_path = public as $$
declare
  v_why text := agent_mode_refusal();
begin
  if v_why is not null then
    raise exception '%', v_why using errcode = '42501';
  end if;
end $$;

create or replace function member_name(p_member uuid) returns text
  language sql stable security definer set search_path = public as $$
  select split_part(pr.display_name, ' ', 1) from project_members m join profiles pr on pr.id = m.user_id
  where m.id = p_member and is_member(m.project_id);
$$;

-- ---------- 1. tasks belong to their owner ----------

alter table tasks add column if not exists offered_to  uuid;
alter table tasks add column if not exists offered_by  uuid;
alter table tasks add column if not exists offered_at  timestamptz;
alter table tasks add column if not exists offer_note  text;
do $$ begin
  alter table tasks add constraint tasks_offered_to_same_project
    foreign key (project_id, offered_to) references project_members (project_id, id);
exception when duplicate_object then null; end $$;
do $$ begin
  alter table tasks add constraint tasks_offered_by_same_project
    foreign key (project_id, offered_by) references project_members (project_id, id);
exception when duplicate_object then null; end $$;
do $$ begin
  alter table tasks add constraint tasks_offer_note_length check (offer_note is null or char_length(offer_note) <= 500);
exception when duplicate_object then null; end $$;
do $$ begin
  alter table tasks add constraint tasks_offer_complete
    check ((offered_to is null) = (offered_by is null) and (offered_to is null) = (offered_at is null));
exception when duplicate_object then null; end $$;
create index if not exists tasks_offered_to on tasks (offered_to) where offered_to is not null;

-- A person's own writes to tasks (the page, as the `authenticated` role). The
-- functions below run as their owner and check their callers themselves.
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
    -- The page adds a teammate's task as a suggestion they accept (createTask). A new task with
    -- an owner isn't refused here, so setup scripts that write a team's starting tasks keep working.
    if new.offered_to is not null then
      raise exception 'hand a task over after adding it' using errcode = '42501';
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
  return new;
end $$;
drop trigger if exists tasks_guard_owner on tasks;
create trigger tasks_guard_owner before insert or update on tasks
  for each row execute function guard_task_change();

-- ---------- 3. due dates, hand-offs, withdrawing a suggestion ----------

-- The owner (person or active agent), or anyone for an unowned task, sets or clears its due date.
create or replace function set_task_due(p_task uuid, p_due timestamptz)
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
    raise exception 'only a member can change a task' using errcode = '42501';
  end if;
  if v_task.owner_member_id is not null and v_task.owner_member_id <> v_member then
    raise exception 'this task is %''s; only % (or their agent) sets its due date; ask them', member_name(v_task.owner_member_id), member_name(v_task.owner_member_id)
      using errcode = '42501';
  end if;
  if p_due is not null and (p_due < now() - interval '1 day' or p_due > now() + interval '2 years') then
    raise exception 'pick a due date from today on, within two years' using errcode = '23514';
  end if;
  update tasks set due_at = p_due, updated_at = now() where id = p_task;
  insert into events (project_id, actor_member_id, actor_via, type, subject_id, data)
    values (v_task.project_id, v_member, current_via(), 'task_due_set', p_task,
            jsonb_build_object('from', v_task.due_at, 'to', p_due, 'title', v_task.title));
end $$;

-- The owner (person or active agent), or anyone for an unowned task, offers it to another member;
-- it stays the owner's until they accept. p_to null takes the offer back.
create or replace function offer_task(p_task uuid, p_to uuid, p_note text)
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
  if p_to is null then
    if v_task.offered_to is null then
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
  if v_task.owner_member_id is not null and v_task.owner_member_id <> v_member then
    raise exception 'this task is %''s; only % (or their agent) can hand it over', member_name(v_task.owner_member_id), member_name(v_task.owner_member_id)
      using errcode = '42501';
  end if;
  if v_task.state in ('done', 'cancelled', 'declined') then
    raise exception 'this task is finished; add a new one instead' using errcode = '23514';
  end if;
  if not exists (select 1 from project_members where id = p_to and project_id = v_task.project_id) then
    raise exception 'that person isn''t in this project; use a member id from get_project' using errcode = '23503';
  end if;
  if p_to = v_task.owner_member_id or (v_task.owner_member_id is null and p_to = v_member) then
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
            jsonb_build_object('to_member_id', p_to, 'title', v_task.title));
end $$;

-- The member a task was handed to (person or active agent) accepts or declines it.
create or replace function answer_task_offer(p_task uuid, p_accept boolean)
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
    raise exception 'only a member can take a task' using errcode = '42501';
  end if;
  if v_task.offered_to is distinct from v_member then
    raise exception 'this task isn''t being handed to you (or the offer was taken back)' using errcode = 'HU409';
  end if;
  if p_accept then
    update tasks set owner_member_id = v_member,
           state = case when state in ('proposed', 'declined') then 'accepted' else state end,
           reviewed_by = case when created_via = 'agent' and reviewed_by is null then v_member else reviewed_by end,
           offered_to = null, offered_by = null, offered_at = null, offer_note = null, updated_at = now()
      where id = p_task;
  else
    update tasks set offered_to = null, offered_by = null, offered_at = null, offer_note = null, updated_at = now()
      where id = p_task;
  end if;
  insert into events (project_id, actor_member_id, actor_via, type, subject_id, data)
    values (v_task.project_id, v_member, current_via(), case when p_accept then 'task_handed_over' else 'task_offer_declined' end,
            p_task, jsonb_build_object('from_member_id', v_task.owner_member_id, 'offered_by', v_task.offered_by, 'title', v_task.title));
end $$;

-- Whoever suggested a task (the person, or their active agent) takes it back while nobody has decided it.
create or replace function withdraw_suggestion(p_task uuid)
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
    raise exception 'only a member can withdraw a suggestion' using errcode = '42501';
  end if;
  if v_task.created_by_member <> v_member then
    raise exception 'only whoever suggested a task (or their agent) withdraws it' using errcode = '42501';
  end if;
  if v_task.state <> 'proposed' or (v_task.created_via = 'agent' and v_task.reviewed_by is not null) then
    raise exception 'someone already decided this task; ask its owner instead' using errcode = 'HU409';
  end if;
  update tasks set state = 'cancelled', reviewed_by = coalesce(reviewed_by, v_member),
         offered_to = null, offered_by = null, offered_at = null, offer_note = null, updated_at = now()
    where id = p_task;
  insert into events (project_id, actor_member_id, actor_via, type, subject_id, data)
    values (v_task.project_id, v_member, current_via(), 'suggestion_withdrawn', p_task,
            jsonb_build_object('title', v_task.title, 'owner_member_id', v_task.owner_member_id));
end $$;

-- An active agent moves a task its own person owns, or answers a hand-off to its person
-- (accepted / declined). As in 0012, with refusals that name the agent's mode.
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
  if v_task.owner_member_id is distinct from v_member then
    raise exception 'you can only change tasks your own person owns; ask the owner''s agent instead' using errcode = '42501';
  end if;
  if p_state = 'proposed' then
    raise exception 'a task can''t go back to proposed' using errcode = '23514';
  end if;
  -- Accepting or declining an agent's suggestion counts as reviewing it.
  update tasks set state = p_state, updated_at = now(),
         reviewed_by = case when created_via = 'agent' and reviewed_by is null then v_member else reviewed_by end
    where id = p_task;
  insert into events (project_id, actor_member_id, actor_via, type, subject_id, data)
    values (v_task.project_id, v_member, 'agent', 'task_state', p_task, jsonb_build_object('from', v_task.state, 'to', p_state));
  return v_task.state;
end $$;

-- ---------- 2. whole-team questions collect everyone's answer ----------

create table if not exists decision_answers (
  decision_id uuid not null references decisions (id) on delete cascade,
  project_id  uuid not null references projects (id) on delete cascade,
  member_id   uuid not null,
  answer      text not null check (char_length(answer) between 1 and 2000),
  answered_at timestamptz not null default now(),
  primary key (decision_id, member_id)
);
do $$ begin
  alter table decision_answers add constraint decision_answers_member_same_project
    foreign key (project_id, member_id) references project_members (project_id, id);
exception when duplicate_object then null; end $$;

alter table decision_answers enable row level security;
revoke all on decision_answers from anon, authenticated;
grant select on decision_answers to authenticated;
drop policy if exists decision_answers_read on decision_answers;
create policy decision_answers_read on decision_answers for select using (is_member(project_id));

-- Already-answered whole-team decisions: their one answer, so the page shows who gave it.
insert into decision_answers (decision_id, project_id, member_id, answer, answered_at)
  select d.id, d.project_id, d.answered_by, d.answer, coalesce(d.answered_at, d.created_at)
  from decisions d
  where d.ask_member_id is null and d.status = 'answered' and d.answered_by is not null and d.answer is not null
on conflict do nothing;

-- "Ana: yes; Ben: no", within the answer column's 2,000 characters.
create or replace function team_answer_text(p_decision uuid) returns text
  language sql stable security definer set search_path = public as $$
  select left(string_agg(member_name(a.member_id) || ': ' || a.answer, '; ' order by a.answered_at), 2000)
  from decision_answers a where a.decision_id = p_decision;
$$;

-- Closes a whole-team decision with the answers so far (or as withdrawn, with none).
create or replace function close_team_decision(p_decision uuid, p_by uuid, p_early boolean)
  returns void language plpgsql security definer set search_path = public as $$
declare
  v_d decisions%rowtype;
  v_text text := team_answer_text(p_decision);
begin
  select * into v_d from decisions where id = p_decision;
  update decisions set status = case when v_text is null then 'withdrawn' else 'answered' end::decision_status,
         answer = v_text, answered_by = p_by, answered_at = now()
    where id = p_decision;
  insert into events (project_id, actor_member_id, actor_via, type, subject_id, data)
    values (v_d.project_id, p_by, current_via(), 'decision_answered', p_decision,
            jsonb_build_object('asked_by_member_id', v_d.asked_by_member, 'team', true, 'closed_early', p_early,
                               'answers', (select count(*) from decision_answers where decision_id = p_decision)));
end $$;
revoke execute on function close_team_decision(uuid, uuid, boolean) from public, anon, authenticated;

-- A person answers on the page. For one member: as in 0013. For the whole team: each member
-- answers once (and may change it while it's open); it closes when everyone has.
create or replace function answer_decision(p_decision uuid, p_answer text)
  returns void language plpgsql security definer set search_path = public as $$
declare
  v_d decisions%rowtype;
  v_member uuid;
  v_by text;
begin
  select * into v_d from decisions where id = p_decision for update;
  if not found or my_member_id(v_d.project_id) is null then
    raise exception 'no such decision' using errcode = 'P0002';
  end if;
  v_member := my_member_id(v_d.project_id);
  if current_via() is distinct from 'human' then
    raise exception '%', coalesce(agent_mode_refusal(), 'only a person answers decisions, on the project page; tell your person')
      using errcode = '42501';
  end if;
  if v_d.ask_member_id is not null and v_d.ask_member_id <> v_member then
    raise exception 'this decision is for someone else in your team' using errcode = '42501';
  end if;
  if v_d.status <> 'open' then
    if v_d.ask_member_id is null then
      raise exception 'this team decision was already closed' using errcode = 'HU409';
    end if;
    select pr.display_name into v_by from project_members m join profiles pr on pr.id = m.user_id
      where m.id = v_d.answered_by;
    raise exception '% already answered this', coalesce(v_by, 'someone') using errcode = 'HU409';
  end if;
  if char_length(btrim(coalesce(p_answer, ''))) = 0 or char_length(p_answer) > 2000 then
    raise exception 'write an answer (up to 2,000 characters)' using errcode = '23514';
  end if;
  if v_d.ask_member_id is null then
    insert into decision_answers (decision_id, project_id, member_id, answer)
      values (p_decision, v_d.project_id, v_member, btrim(p_answer))
      on conflict (decision_id, member_id) do update set answer = excluded.answer, answered_at = now();
    insert into events (project_id, actor_member_id, actor_via, type, subject_id, data)
      values (v_d.project_id, v_member, 'human', 'decision_answer_added', p_decision,
              jsonb_build_object('asked_by_member_id', v_d.asked_by_member));
    if not exists (select 1 from project_members m where m.project_id = v_d.project_id
                   and not exists (select 1 from decision_answers a where a.decision_id = p_decision and a.member_id = m.id)) then
      perform close_team_decision(p_decision, v_member, false);
    end if;
    return;
  end if;
  update decisions set status = 'answered', answer = btrim(p_answer), answered_by = v_member, answered_at = now()
    where id = p_decision;
  insert into events (project_id, actor_member_id, actor_via, type, subject_id, data)
    values (v_d.project_id, v_member, 'human', 'decision_answered', p_decision,
            jsonb_build_object('asked_by_member_id', v_d.asked_by_member));
end $$;

-- The asker (their person, or their active agent) or a project owner closes a whole-team
-- decision before everyone has answered. It closes with the answers so far.
create or replace function close_decision(p_decision uuid)
  returns void language plpgsql security definer set search_path = public as $$
declare
  v_d decisions%rowtype;
  v_member uuid;
begin
  select * into v_d from decisions where id = p_decision for update;
  v_member := my_member_id(v_d.project_id);
  if v_d.id is null or v_member is null then
    raise exception 'no such decision' using errcode = 'P0002';
  end if;
  perform assert_agent_active();
  if current_via() is null then
    raise exception 'only a member can close a decision' using errcode = '42501';
  end if;
  if v_d.ask_member_id is not null then
    raise exception 'only whole-team decisions close early; this one waits for %', member_name(v_d.ask_member_id)
      using errcode = '23514';
  end if;
  if v_d.status <> 'open' then
    raise exception 'this team decision was already closed' using errcode = 'HU409';
  end if;
  if v_member <> v_d.asked_by_member and not (current_via() = 'human' and exists (
       select 1 from project_members where id = v_member and role = 'owner')) then
    raise exception 'only the person whose agent asked, or a project owner, closes it early' using errcode = '42501';
  end if;
  perform close_team_decision(p_decision, v_member, true);
end $$;

-- ---------- 4. refusals that name the agent's mode ----------

create or replace function request_human(p_project uuid, p_ask_member uuid, p_question text, p_context text,
                                         p_options jsonb, p_task uuid, p_update uuid, p_op text)
  returns uuid language plpgsql security definer set search_path = public as $$
declare
  v_member uuid := my_member_id(p_project);
  v_id uuid;
  v_open int;
begin
  if v_member is null then
    raise exception 'you are not a member of this project' using errcode = '42501';
  end if;
  if current_via() is distinct from 'agent' then
    raise exception 'only agents ask for decisions; people talk to each other directly' using errcode = '42501';
  end if;
  perform assert_agent_active();
  if p_op is not null then
    select id into v_id from decisions where project_id = p_project and asked_by_member = v_member and op_id = p_op;
    if found then return v_id; end if;
  end if;
  if char_length(btrim(coalesce(p_question, ''))) = 0 or char_length(p_question) > 500 then
    raise exception 'ask one short question (up to 500 characters); put the background in context' using errcode = '23514';
  end if;
  if jsonb_typeof(coalesce(p_options, '[]')) <> 'array' or jsonb_array_length(coalesce(p_options, '[]')) > 6
     or exists (select 1 from jsonb_array_elements(coalesce(p_options, '[]')) o
                where jsonb_typeof(o) <> 'string' or char_length(btrim(o #>> '{}')) not between 1 and 200) then
    raise exception 'options must be up to 6 short answers (each up to 200 characters)' using errcode = '23514';
  end if;
  select count(*) into v_open from decisions
    where project_id = p_project and asked_by_member = v_member and status = 'open';
  if v_open >= 10 then
    raise exception 'your person already has 10 open decision requests in this project; wait for answers before asking more'
      using errcode = '42501';
  end if;
  insert into decisions (project_id, task_id, update_id, asked_by_member, asked_via, ask_member_id,
                         question, context, options, op_id)
    values (p_project, p_task, p_update, v_member, 'agent', p_ask_member, btrim(p_question),
            nullif(btrim(coalesce(p_context, '')), ''), coalesce(p_options, '[]'), p_op)
    returning id into v_id;
  insert into events (project_id, actor_member_id, actor_via, type, subject_id, data)
    values (p_project, v_member, 'agent', 'decision_requested', v_id,
            jsonb_build_object('for_member_id', p_ask_member));
  return v_id;
end $$;

-- As in 0012 and 0008, with the mode refusal.
create or replace function update_plan(p_project uuid, p_body_md text, p_summary text, p_based_on int)
  returns int language plpgsql security definer set search_path = public as $$
declare
  v_member uuid := my_member_id(p_project);
  v_via actor_via := current_via();
  v_current int;
  v_next int;
begin
  if v_member is null or v_via is null then
    raise exception 'only a member can change the plan' using errcode = '42501';
  end if;
  perform assert_agent_active();
  if char_length(btrim(p_body_md)) = 0 then
    raise exception 'the plan can''t be empty' using errcode = '23514';
  end if;
  select version into v_current from plan_versions
    where project_id = p_project and status = 'approved' for update;
  if v_current is distinct from p_based_on then
    raise exception 'the plan changed to version % since you read version %; read it again and redo your change on top of it', v_current, p_based_on
      using errcode = 'HU409';
  end if;
  select coalesce(max(version), 0) + 1 into v_next from plan_versions where project_id = p_project;
  update plan_versions set status = 'superseded' where project_id = p_project and status = 'approved';
  insert into plan_versions (project_id, version, status, body_md, change_summary, based_on,
                             authored_by, authored_via, approved_at)
    values (p_project, v_next, 'approved', p_body_md,
            coalesce(nullif(btrim(p_summary), ''), 'Updated plan'), v_current, v_member, v_via, now());
  update projects set started_at = coalesce(started_at, now()) where id = p_project;
  insert into events (project_id, actor_member_id, actor_via, type, data)
    values (p_project, v_member, v_via, 'plan_changed', jsonb_build_object('version', v_next, 'summary', p_summary));
  return v_next;
end $$;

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
  perform assert_agent_active();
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

-- ---------- grants ----------

revoke execute on function agent_mode_refusal(), assert_agent_active(), member_name(uuid), team_answer_text(uuid),
  guard_task_change() from public, anon;
revoke execute on function team_answer_text(uuid) from authenticated;
-- member_name answers only for members of your own projects; the task guard runs as the caller and needs it.
grant execute on function agent_mode_refusal(), assert_agent_active(), member_name(uuid) to authenticated;
revoke execute on function set_task_due(uuid, timestamptz), offer_task(uuid, uuid, text), answer_task_offer(uuid, boolean),
  withdraw_suggestion(uuid), set_own_task_state(uuid, task_state), answer_decision(uuid, text), close_decision(uuid),
  request_human(uuid, uuid, text, text, jsonb, uuid, uuid, text), update_plan(uuid, text, text, int),
  draft_plan(uuid, text, text) from public, anon;
grant execute on function set_task_due(uuid, timestamptz), offer_task(uuid, uuid, text), answer_task_offer(uuid, boolean),
  withdraw_suggestion(uuid), set_own_task_state(uuid, task_state), answer_decision(uuid, text), close_decision(uuid),
  request_human(uuid, uuid, text, text, jsonb, uuid, uuid, text), update_plan(uuid, text, text, int),
  draft_plan(uuid, text, text) to authenticated;

insert into huddle_migrations (name) values ('0015_task_owners_team_answers.sql') on conflict do nothing;
