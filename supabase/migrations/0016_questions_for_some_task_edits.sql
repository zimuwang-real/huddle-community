-- Huddle: questions for a few named people, withdrawing a question that's no
-- longer needed, and editing a task's text (free-play run 5, Nov 17).
--
-- 1. Questions for some of the team (run 5 F4). request_human took one member
--    or no one, so a question for "Maya and Priya" became a question for the
--    whole team: it waited for everyone, and a teammate who joined later
--    inherited it. A decision can now name 2 to 8 members (ask_member_ids). It
--    waits only for them, collects one answer each (decision_answers, as for
--    whole-team questions since 0015) and closes when all of them have
--    answered. Members who join later aren't added.
--
-- 2. Withdrawing a question (run 5 F3). close_decision closed only whole-team
--    questions early, so a one-person question nobody needed any more stayed in
--    that person's "Needs you". Now the person whose agent asked it, or the
--    person it's for (each on the page or through their active agent), can
--    withdraw it with a short reason (close_reason). The asking agent hears
--    about it in whats_new when someone else withdrew it. Whole-team and group
--    questions still close early with the answers so far (the asker or a
--    project owner), and keep the reason too.
--
-- 3. Editing a task's title and description (run 5 F5): edit_task, for the
--    owner (person or active agent), anyone for an unowned task, or whoever
--    suggested it while it's still a suggestion nobody has decided. The old
--    text is kept in the task_edited event.
--
-- What it does to existing rows: adds two empty columns to decisions. Nothing
-- is updated or deleted. The old request_human and close_decision signatures
-- keep working (they call the new ones), so the app deployed before this
-- migration's code still runs against it.
-- Safe to run more than once.

-- ---------- columns ----------

alter table decisions add column if not exists ask_member_ids uuid[];
alter table decisions add column if not exists close_reason text;
do $$ begin
  alter table decisions add constraint decisions_ask_members_size
    check (ask_member_ids is null or (ask_member_id is null and cardinality(ask_member_ids) between 2 and 8));
exception when duplicate_object then null; end $$;
do $$ begin
  alter table decisions add constraint decisions_close_reason_length
    check (close_reason is null or char_length(close_reason) <= 500);
exception when duplicate_object then null; end $$;

-- Whether an open decision is waiting for this member's answer.
create or replace function decision_waits_on(p_decision uuid, p_member uuid) returns boolean
  language sql stable security definer set search_path = public as $$
  select coalesce((
    select d.status = 'open' and case
      when d.ask_member_id is not null then d.ask_member_id = p_member
      else (d.ask_member_ids is null or p_member = any(d.ask_member_ids))
        and not exists (select 1 from decision_answers a where a.decision_id = d.id and a.member_id = p_member)
    end
    from decisions d where d.id = p_decision and is_member(d.project_id)), false);
$$;

-- ---------- 1. asking: one member, a few named members, or the whole team ----------

create or replace function request_human(p_project uuid, p_ask_member uuid, p_ask_members uuid[], p_question text,
                                         p_context text, p_options jsonb, p_task uuid, p_update uuid, p_op text)
  returns uuid language plpgsql security definer set search_path = public as $$
declare
  v_member uuid := my_member_id(p_project);
  v_id uuid;
  v_open int;
  v_some uuid[];
  v_one uuid := p_ask_member;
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
  if p_ask_members is not null and cardinality(p_ask_members) > 0 then
    if p_ask_member is not null then
      raise exception 'pass for_member_id for one person or for_member_ids for several, not both' using errcode = '23514';
    end if;
    -- Each member once, in the order given.
    select array_agg(x order by o) into v_some
      from (select x, min(o) as o from unnest(p_ask_members) with ordinality u(x, o) group by x) s;
    if cardinality(v_some) > 8 then
      raise exception 'name up to 8 members in for_member_ids; leave both out to ask the whole team' using errcode = '23514';
    end if;
    if exists (select 1 from unnest(v_some) x
               where not exists (select 1 from project_members m where m.id = x and m.project_id = p_project)) then
      raise exception 'every id in for_member_ids must be a member of this project (member ids from get_project)'
        using errcode = '23514';
    end if;
    if cardinality(v_some) = 1 then
      v_one := v_some[1];
      v_some := null;
    end if;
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
    raise exception 'your person already has 10 open decision requests in this project; wait for answers, or withdraw ones that are no longer needed (close_request), before asking more'
      using errcode = '42501';
  end if;
  insert into decisions (project_id, task_id, update_id, asked_by_member, asked_via, ask_member_id, ask_member_ids,
                         question, context, options, op_id)
    values (p_project, p_task, p_update, v_member, 'agent', v_one, v_some, btrim(p_question),
            nullif(btrim(coalesce(p_context, '')), ''), coalesce(p_options, '[]'), p_op)
    returning id into v_id;
  insert into events (project_id, actor_member_id, actor_via, type, subject_id, data)
    values (p_project, v_member, 'agent', 'decision_requested', v_id,
            jsonb_build_object('for_member_id', v_one, 'for_member_ids', to_jsonb(v_some)));
  return v_id;
end $$;

-- The signature the app used before this migration: one member or the whole team.
create or replace function request_human(p_project uuid, p_ask_member uuid, p_question text, p_context text,
                                         p_options jsonb, p_task uuid, p_update uuid, p_op text)
  returns uuid language sql security definer set search_path = public as $$
  select request_human(p_project, p_ask_member, null::uuid[], p_question, p_context, p_options, p_task, p_update, p_op);
$$;

-- ---------- answering: each named member once, closing when all of them have ----------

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
  if v_d.ask_member_ids is not null and not (v_member = any(v_d.ask_member_ids)) then
    raise exception 'this decision is for %; only they answer it',
      (select string_agg(member_name(x), ', ') from unnest(v_d.ask_member_ids) x) using errcode = '42501';
  end if;
  if v_d.status <> 'open' then
    if v_d.status = 'withdrawn' then
      raise exception 'this decision was withdrawn, so it needs no answer' using errcode = 'HU409';
    end if;
    if v_d.ask_member_id is null then
      raise exception 'this decision was already closed' using errcode = 'HU409';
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
    -- A group question waits only for its named members; a whole-team one for every member.
    if not exists (select 1 from project_members m where m.project_id = v_d.project_id
                   and (v_d.ask_member_ids is null or m.id = any(v_d.ask_member_ids))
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

-- ---------- 2. closing or withdrawing ----------

-- One-person question: the asker or the person it's for withdraws it (person or active agent).
-- Group or whole-team question: the asker or a project owner closes it with the answers so far.
create or replace function close_decision(p_decision uuid, p_reason text)
  returns text language plpgsql security definer set search_path = public as $$
declare
  v_d decisions%rowtype;
  v_member uuid;
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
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
  if char_length(coalesce(v_reason, '')) > 500 then
    raise exception 'keep the reason to one line (up to 500 characters)' using errcode = '23514';
  end if;
  if v_d.status <> 'open' then
    raise exception 'this decision is already %', case v_d.status when 'answered' then 'answered' else 'closed' end
      using errcode = 'HU409';
  end if;
  if v_d.ask_member_id is not null then
    if v_member <> v_d.asked_by_member and v_member <> v_d.ask_member_id then
      raise exception 'only the person whose agent asked it, or %, can withdraw it', member_name(v_d.ask_member_id)
        using errcode = '42501';
    end if;
    update decisions set status = 'withdrawn', answered_by = v_member, answered_at = now(), close_reason = v_reason,
           -- The asker's agent hears about it in whats_new unless its own side withdrew it.
           asker_seen_at = case when v_member = asked_by_member then now() else null end
      where id = p_decision;
    insert into events (project_id, actor_member_id, actor_via, type, subject_id, data)
      values (v_d.project_id, v_member, current_via(), 'decision_withdrawn', p_decision,
              jsonb_build_object('asked_by_member_id', v_d.asked_by_member, 'for_member_id', v_d.ask_member_id,
                                 'reason', v_reason));
    return 'withdrawn';
  end if;
  if v_member <> v_d.asked_by_member and not (current_via() = 'human' and exists (
       select 1 from project_members where id = v_member and role = 'owner')) then
    raise exception 'only the person whose agent asked, or a project owner, closes it early' using errcode = '42501';
  end if;
  perform close_team_decision(p_decision, v_member, true);
  update decisions set close_reason = v_reason where id = p_decision;
  return (select status::text from decisions where id = p_decision);
end $$;

-- The signature the app used before this migration.
create or replace function close_decision(p_decision uuid)
  returns void language plpgsql security definer set search_path = public as $$
begin
  perform close_decision(p_decision, null::text);
end $$;

-- The asking agent confirms it read answers, and withdrawals by the person it asked.
create or replace function ack_decisions(p_project uuid, p_ids uuid[])
  returns int language plpgsql security definer set search_path = public as $$
declare
  v_member uuid := my_member_id(p_project);
  v_count int;
begin
  if v_member is null or current_via() is distinct from 'agent' then
    return 0;
  end if;
  update decisions set asker_seen_at = now()
    where project_id = p_project and id = any(p_ids) and asked_by_member = v_member
      and status in ('answered', 'withdrawn') and asker_seen_at is null;
  get diagnostics v_count = row_count;
  return v_count;
end $$;

-- ---------- 3. editing a task's text ----------

-- p_title or p_description null keeps that part as it is.
create or replace function edit_task(p_task uuid, p_title text, p_description text)
  returns void language plpgsql security definer set search_path = public as $$
declare
  v_task tasks%rowtype;
  v_member uuid;
  v_title text := nullif(btrim(coalesce(p_title, '')), '');
  v_changed text[] := '{}';
begin
  select * into v_task from tasks where id = p_task for update;
  v_member := my_member_id(v_task.project_id);
  if v_task.id is null or v_member is null then
    raise exception 'no such task' using errcode = 'P0002';
  end if;
  perform assert_agent_active();
  if current_via() is null then
    raise exception 'only a member can edit a task' using errcode = '42501';
  end if;
  if not (v_task.owner_member_id is null or v_task.owner_member_id = v_member
          or (v_task.created_by_member = v_member and v_task.state = 'proposed'
              and not (v_task.created_via = 'agent' and v_task.reviewed_by is not null))) then
    raise exception 'this task is %''s; only % (or their agent) edits it. Ask them, or post the correction in a contribution',
      member_name(v_task.owner_member_id), member_name(v_task.owner_member_id) using errcode = '42501';
  end if;
  if p_title is not null and (v_title is null or char_length(v_title) > 200) then
    raise exception 'a task title is 1 to 200 characters' using errcode = '23514';
  end if;
  if p_description is not null and char_length(p_description) > 20000 then
    raise exception 'a task description is limited to 20,000 characters' using errcode = '23514';
  end if;
  if v_title is not null and v_title <> v_task.title then v_changed := array_append(v_changed, 'title'); end if;
  if p_description is not null and p_description <> v_task.description_md then v_changed := array_append(v_changed, 'description'); end if;
  if cardinality(v_changed) = 0 then
    return;
  end if;
  update tasks set title = coalesce(v_title, title), description_md = coalesce(p_description, description_md),
         updated_at = now()
    where id = p_task;
  insert into events (project_id, actor_member_id, actor_via, type, subject_id, data)
    values (v_task.project_id, v_member, current_via(), 'task_edited', p_task,
            jsonb_build_object('title', coalesce(v_title, v_task.title), 'changed', to_jsonb(v_changed),
                               'old_title', v_task.title, 'old_description', left(v_task.description_md, 4000),
                               'owner_member_id', v_task.owner_member_id));
end $$;

-- ---------- grants ----------

revoke execute on function decision_waits_on(uuid, uuid),
  request_human(uuid, uuid, uuid[], text, text, jsonb, uuid, uuid, text),
  request_human(uuid, uuid, text, text, jsonb, uuid, uuid, text), answer_decision(uuid, text),
  close_decision(uuid, text), close_decision(uuid), ack_decisions(uuid, uuid[]), edit_task(uuid, text, text)
  from public, anon;
grant execute on function decision_waits_on(uuid, uuid),
  request_human(uuid, uuid, uuid[], text, text, jsonb, uuid, uuid, text),
  request_human(uuid, uuid, text, text, jsonb, uuid, uuid, text), answer_decision(uuid, text),
  close_decision(uuid, text), close_decision(uuid), ack_decisions(uuid, uuid[]), edit_task(uuid, text, text)
  to authenticated;

insert into huddle_migrations (name) values ('0016_questions_for_some_task_edits.sql') on conflict do nothing;
