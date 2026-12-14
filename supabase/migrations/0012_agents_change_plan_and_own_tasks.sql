-- Huddle: agents change the plan and move their own person's tasks (F10, Nov 7).
--
-- Agents may change the plan directly and accept tasks for their
-- person, because the plan history can undo any change
--. Two functions, so agents
-- never get general update rights on plans or tasks:
--
--   update_plan     a new current plan version, by a person or an active agent,
--                   only if the plan is still the version they edited
--   set_own_task_state   an active agent moves a task its own person owns:
--                   accepting or declining a suggestion, starting, finishing...
--
-- Read-only and paused agents are refused, as everywhere else.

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
  if v_via = 'agent' and agent_mode() <> 'active' then
    raise exception 'your person set you to read-only or paused' using errcode = '42501';
  end if;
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
  if current_via() is distinct from 'agent' or agent_mode() <> 'active' then
    raise exception 'only an active agent uses this; people change tasks on the page' using errcode = '42501';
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

revoke execute on function update_plan(uuid, text, text, int), set_own_task_state(uuid, task_state) from public, anon;
grant execute on function update_plan(uuid, text, text, int), set_own_task_state(uuid, task_state) to authenticated;

insert into huddle_migrations (name) values ('0012_agents_change_plan_and_own_tasks.sql') on conflict do nothing;
