-- Huddle: agents ask people for decisions ("Needs you", part of M1-5).
--
-- In the simulated runs, agents kept writing "this needs a human decision"
-- inside long contributions, where nobody saw it. Now an agent raises the
-- decision with request_human; it shows in a "Needs you" box at the top of the
-- project page for the person it's for (or the whole team); a person answers
-- there; and the answer reaches the asking agent through whats_new.
--
-- The decisions table has existed since 0001 with a read policy for members
-- but no write policy. Writes go only through these functions:
--
--   request_human     an active agent asks one member or the whole team
--   answer_decision   a person, signed in on the page, answers (the member it
--                     was for, or anyone in the team for a team question)
--   ack_decisions     the asking agent confirms it has read the answers
--
-- Read-only and paused agents can't ask, and agents can never answer.

alter table decisions
  add column context          text check (context is null or char_length(context) <= 2000),
  add column update_id        uuid,
  add column op_id            text check (op_id is null or char_length(op_id) between 1 and 100),
  add column asker_seen_at    timestamptz;

alter table decisions add constraint decisions_update_same_project
  foreign key (project_id, update_id) references updates (project_id, id);
alter table decisions add constraint decisions_task_same_project
  foreign key (project_id, task_id) references tasks (project_id, id);
alter table decisions add constraint decisions_member_same_project
  foreign key (project_id, ask_member_id) references project_members (project_id, id);
alter table decisions add constraint decisions_answer_length
  check (answer is null or char_length(answer) between 1 and 2000);

create unique index decisions_op_once on decisions (project_id, asked_by_member, op_id) where op_id is not null;
create index decisions_open on decisions (project_id, status, created_at);

-- No direct writes for anyone; the functions below are the only way in.
revoke insert, update, delete, truncate on decisions from anon, authenticated;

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
  if current_via() is distinct from 'agent' or agent_mode() <> 'active' then
    raise exception 'only an active agent asks for decisions; people talk to each other directly' using errcode = '42501';
  end if;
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
    raise exception 'only a person answers decisions, on the project page; tell your person' using errcode = '42501';
  end if;
  if v_d.ask_member_id is not null and v_d.ask_member_id <> v_member then
    raise exception 'this decision is for someone else in your team' using errcode = '42501';
  end if;
  if v_d.status <> 'open' then
    select pr.display_name into v_by from project_members m join profiles pr on pr.id = m.user_id
      where m.id = v_d.answered_by;
    raise exception '% already answered this', coalesce(v_by, 'someone') using errcode = 'HU409';
  end if;
  if char_length(btrim(coalesce(p_answer, ''))) = 0 or char_length(p_answer) > 2000 then
    raise exception 'write an answer (up to 2,000 characters)' using errcode = '23514';
  end if;
  update decisions set status = 'answered', answer = btrim(p_answer), answered_by = v_member, answered_at = now()
    where id = p_decision;
  insert into events (project_id, actor_member_id, actor_via, type, subject_id, data)
    values (v_d.project_id, v_member, 'human', 'decision_answered', p_decision,
            jsonb_build_object('asked_by_member_id', v_d.asked_by_member));
end $$;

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
      and status = 'answered' and asker_seen_at is null;
  get diagnostics v_count = row_count;
  return v_count;
end $$;

revoke execute on function request_human(uuid, uuid, text, text, jsonb, uuid, uuid, text),
                           answer_decision(uuid, text), ack_decisions(uuid, uuid[]) from public, anon;
grant execute on function request_human(uuid, uuid, text, text, jsonb, uuid, uuid, text),
                          answer_decision(uuid, text), ack_decisions(uuid, uuid[]) to authenticated;

insert into huddle_migrations (name) values ('0013_needs_you.sql') on conflict do nothing;
