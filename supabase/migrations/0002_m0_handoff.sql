-- Huddle M0: reconcile the 0001 draft with low-level design v0.2 (section 7)
-- and add what the first agent-to-agent handoff needs.
--
-- How access works:
--   The app server connects to Postgres and, inside each transaction, switches
--   to the `authenticated` role and sets request.jwt.claims to
--   {"sub": <user id>, "role": "authenticated", "huddle_via": "human"|"agent"}.
--   Row-level security then applies to every query. `huddle_via` is set only
--   by the server from the verified credential (browser session = human,
--   OAuth token = agent). Requests that reach Postgres any other way (for
--   example PostgREST with a user's JWT) carry no huddle_via, so every write
--   policy below rejects them.

-- ---------- actor helpers ----------
create function current_via() returns actor_via
  language sql stable as $$
  select nullif(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'huddle_via', '')::actor_via;
$$;

-- ---------- 1. no deletes by members (retention D10) ----------
-- Replace 0001's FOR ALL policies, which also allowed deletes.
drop policy own_settings on agent_settings;
drop policy own_triggers on run_triggers;
drop policy own_cursors on read_cursors;

create policy own_settings_read on agent_settings for select using (
  exists (select 1 from project_members m where m.id = member_id and m.user_id = auth.uid()));
create policy own_settings_update on agent_settings for update using (
  current_via() = 'human'
  and exists (select 1 from project_members m where m.id = member_id and m.user_id = auth.uid()));
create policy own_triggers_read on run_triggers for select using (user_id = auth.uid());
create policy own_cursors_read on read_cursors for select using (
  exists (select 1 from project_members m where m.id = member_id and m.user_id = auth.uid()));
create policy own_cursors_write on read_cursors for insert with check (
  current_via() is not null
  and exists (select 1 from project_members m where m.id = member_id and m.user_id = auth.uid()));
create policy own_cursors_update on read_cursors for update using (
  current_via() is not null
  and exists (select 1 from project_members m where m.id = member_id and m.user_id = auth.uid()));

-- Table privileges: nobody outside the service role deletes anything, and
-- anonymous callers get nothing. Expired projects are removed by a
-- service-role job (M2).
revoke all on all tables in schema public from anon;
revoke delete, truncate on all tables in schema public from authenticated;
grant select, insert, update on all tables in schema public to authenticated;
grant usage on all sequences in schema public to authenticated;

-- ---------- 2. same-project relationships ----------
alter table project_members add constraint project_members_project_id_id_key unique (project_id, id);
alter table tasks           add constraint tasks_project_id_id_key unique (project_id, id);
alter table updates         add constraint updates_project_id_id_key unique (project_id, id);
alter table messages        add constraint messages_project_id_id_key unique (project_id, id);

alter table tasks add constraint tasks_owner_same_project
  foreign key (project_id, owner_member_id) references project_members (project_id, id);
alter table tasks add constraint tasks_reviewer_same_project
  foreign key (project_id, reviewer_member_id) references project_members (project_id, id);
alter table tasks add constraint tasks_waiting_same_project
  foreign key (project_id, waiting_on_member_id) references project_members (project_id, id);
alter table tasks add constraint tasks_creator_same_project
  foreign key (project_id, created_by_member) references project_members (project_id, id);

alter table plan_versions add constraint plan_author_same_project
  foreign key (project_id, authored_by) references project_members (project_id, id);

alter table updates add constraint updates_author_same_project
  foreign key (project_id, author_member_id) references project_members (project_id, id);
alter table updates add constraint updates_task_same_project
  foreign key (project_id, task_id) references tasks (project_id, id);

alter table messages add constraint messages_from_same_project
  foreign key (project_id, from_member_id) references project_members (project_id, id);
alter table messages add constraint messages_to_same_project
  foreign key (project_id, to_member_id) references project_members (project_id, id);

alter table links add constraint links_author_same_project
  foreign key (project_id, added_by) references project_members (project_id, id);
alter table events add constraint events_actor_same_project
  foreign key (project_id, actor_member_id) references project_members (project_id, id);

-- ---------- 3. contributions (a handoff that carries understanding) ----------
alter type update_kind add value if not exists 'contribution';

alter table updates alter column task_id drop not null;
alter table updates drop constraint updates_body_md_check;
alter table updates add constraint updates_body_md_len check (char_length(body_md) <= 20000);
alter table updates alter column body_md set default '';
alter table updates
  add column summary     text check (summary is null or char_length(summary) between 1 and 1500),
  add column rationale   text check (rationale is null or char_length(rationale) <= 5000),
  add column evidence    jsonb not null default '[]' check (jsonb_typeof(evidence) = 'array'),
  add column uncertainty text check (uncertainty is null or char_length(uncertainty) <= 3000),
  add column next_step   text check (next_step is null or char_length(next_step) <= 3000),
  add column op_id       text check (op_id is null or char_length(op_id) between 1 and 100);

-- plan_version = the plan version the author actually followed.
alter table updates add constraint updates_plan_version_exists
  foreign key (project_id, plan_version) references plan_versions (project_id, version);

create unique index updates_op_once on updates (project_id, author_member_id, op_id)
  where op_id is not null;

-- ---------- 4. questions and answers between agents ----------
alter table messages
  add column kind        text not null default 'note' check (kind in ('question', 'answer', 'note')),
  add column reply_to_id uuid,
  add column update_id   uuid,
  add column op_id       text check (op_id is null or char_length(op_id) between 1 and 100);

alter table messages add constraint messages_reply_same_project
  foreign key (project_id, reply_to_id) references messages (project_id, id);
alter table messages add constraint messages_update_same_project
  foreign key (project_id, update_id) references updates (project_id, id);
alter table messages add constraint messages_answer_has_question
  check (kind <> 'answer' or reply_to_id is not null);

create unique index messages_op_once on messages (project_id, from_member_id, op_id)
  where op_id is not null;

-- Recipients may only change delivery status, never the content.
revoke update on messages from authenticated;
grant update (status, delivered_at, acknowledged_at) on messages to authenticated;

-- ---------- 5. write policies (human vs agent actor) ----------
create policy profiles_insert_self on profiles for insert with check (
  id = auth.uid() and current_via() = 'human');
create policy profiles_update_self on profiles for update using (
  id = auth.uid() and current_via() = 'human');

-- Tasks: people manage tasks on the page in M0; agents read them.
create policy tasks_insert_human on tasks for insert with check (
  current_via() = 'human'
  and created_via = 'human'
  and created_by_member = my_member_id(project_id));
create policy tasks_update_human on tasks for update using (
  current_via() = 'human' and is_member(project_id));

-- Updates/contributions: written as yourself, labelled with how you acted.
create policy updates_insert_self on updates for insert with check (
  current_via() is not null
  and author_via = current_via()
  and author_member_id = my_member_id(project_id));
revoke update on updates from authenticated;

-- Messages: sent as yourself; delivery status changed only by the recipient,
-- and only by the side it was addressed to (agent inbox vs human inbox).
create policy messages_insert_self on messages for insert with check (
  current_via() is not null
  and from_via = current_via()
  and from_member_id = my_member_id(project_id));
create policy messages_recipient_status on messages for update using (
  to_member_id = my_member_id(project_id)
  and ((to_agent and current_via() = 'agent') or (not to_agent and current_via() = 'human')));

-- Events: appended as yourself.
create policy events_insert_self on events for insert with check (
  current_via() is not null
  and actor_via = current_via()
  and actor_member_id = my_member_id(project_id));
revoke update on events from authenticated;

-- Invites: any member may create one, as a human.
create policy invites_insert_member on invites for insert with check (
  current_via() = 'human' and created_by = my_member_id(project_id));

-- Agent connections: recorded by the agent's own requests.
create policy own_connections_insert on agent_connections for insert with check (
  user_id = auth.uid() and current_via() = 'agent');
create policy own_connections_update on agent_connections for update using (
  user_id = auth.uid() and current_via() = 'agent');

-- plan_versions, plan_approvals, project_members and projects have no direct
-- write policies: they change only through the functions below.

-- ---------- 6. operations that need several rows at once ----------
-- Create a project with its owner and a first plan. Humans only.
create function create_project(p_title text, p_expires_at timestamptz, p_plan_md text)
  returns uuid language plpgsql security definer set search_path = public as $$
declare
  v_project uuid;
  v_member uuid;
begin
  if auth.uid() is null or current_via() is distinct from 'human' then
    raise exception 'only a signed-in person can create a project' using errcode = '42501';
  end if;
  insert into projects (title, created_by, expires_at)
    values (p_title, auth.uid(), p_expires_at) returning id into v_project;
  insert into project_members (project_id, user_id, role, rules_confirmed_version)
    values (v_project, auth.uid(), 'owner', 1) returning id into v_member;
  insert into plan_versions (project_id, version, status, body_md, authored_by, authored_via, approved_at)
    values (v_project, 1, 'approved', p_plan_md, v_member, 'human', now());
  insert into events (project_id, actor_member_id, actor_via, type, data)
    values (v_project, v_member, 'human', 'project_created', jsonb_build_object('title', p_title));
  return v_project;
end $$;

-- M0 shortcut: saving the plan makes it the current version immediately.
-- M1 replaces this with majority approval (LLD v0.2 section 8).
create function save_plan(p_project uuid, p_body_md text, p_change_summary text)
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
  insert into events (project_id, actor_member_id, actor_via, type, data)
    values (p_project, v_member, 'human', 'plan_changed',
            jsonb_build_object('version', v_next, 'summary', p_change_summary));
  return v_next;
end $$;

-- Join with an invite link. The raw token never touches the database.
create function accept_invite(p_token text)
  returns uuid language plpgsql security definer set search_path = public as $$
declare
  v_invite invites%rowtype;
  v_member uuid;
begin
  if auth.uid() is null or current_via() is distinct from 'human' then
    raise exception 'sign in to join' using errcode = '42501';
  end if;
  select * into v_invite from invites
    where token_hash = encode(sha256(convert_to(p_token, 'UTF8')), 'hex') for update;
  if not found or v_invite.expires_at < now() or v_invite.uses >= v_invite.max_uses then
    raise exception 'this invite link is invalid or expired' using errcode = 'P0002';
  end if;
  select id into v_member from project_members
    where project_id = v_invite.project_id and user_id = auth.uid();
  if v_member is null then
    insert into project_members (project_id, user_id, role, rules_confirmed_version)
      values (v_invite.project_id, auth.uid(), 'member', null) returning id into v_member;
    update invites set uses = uses + 1 where id = v_invite.id;
    insert into events (project_id, actor_member_id, actor_via, type, data)
      values (v_invite.project_id, v_member, 'human', 'member_joined', '{}');
  end if;
  return v_invite.project_id;
end $$;

-- Teammates can see whether each member's agent has checked in, without
-- seeing each other's connection records.
create function project_agent_status(p_project uuid)
  returns table (member_id uuid, last_seen_at timestamptz)
  language sql stable security definer set search_path = public as $$
  select m.id, max(c.last_seen_at)
  from project_members m
  left join agent_connections c on c.user_id = m.user_id and c.revoked_at is null
  where m.project_id = p_project and is_member(p_project)
  group by m.id;
$$;

revoke execute on function create_project(text, timestamptz, text) from public, anon;
revoke execute on function save_plan(uuid, text, text) from public, anon;
revoke execute on function accept_invite(text) from public, anon;
revoke execute on function project_agent_status(uuid) from public, anon;
grant execute on function create_project(text, timestamptz, text) to authenticated;
grant execute on function save_plan(uuid, text, text) to authenticated;
grant execute on function accept_invite(text) to authenticated;
grant execute on function project_agent_status(uuid) to authenticated;
grant execute on function current_via() to authenticated;
