-- Huddle: wake a person's agent when the team adds course requirements (M2-2).
--
-- A person sets up a Claude scheduled task (claude.ai/code/routines) with an
-- API trigger and pastes its fire URL and token into Huddle. When they add
-- course requirements, or press "Ask my agent now", Huddle POSTs to that URL
-- and their agent drafts the plan and suggests tasks in the cloud.
--
-- The token lives in Supabase Vault; run_triggers (from 0001) keeps only its
-- secret id. Only the person reads their own token back, signed in on the page.
-- Stop removes the token from Vault at once (off means off, rule 3).
--
-- wake_requests records each ask per project, so the page shows "waiting for
-- an agent", and agents without wake-ups hear about it from the briefing on
-- their next session. An agent's draft, plan change or suggested tasks
-- finishes the open requests.

-- Local and test databases get a stand-in for Vault from scripts/local-bootstrap.sql.

alter table run_triggers add column if not exists wake_on_upload   boolean not null default true;
alter table run_triggers add column if not exists created_at       timestamptz not null default now();
alter table run_triggers add column if not exists last_session_url text;
alter table run_triggers add column if not exists last_error       text;

revoke all on run_triggers from anon;
revoke insert, update, delete, truncate on run_triggers from authenticated;
grant select on run_triggers to authenticated;

create table if not exists wake_requests (
  id           uuid primary key default gen_random_uuid(),
  project_id   uuid not null references projects (id) on delete cascade,
  requested_by uuid not null references project_members (id) on delete cascade,
  reason       text not null check (reason in ('context_added', 'asked')),
  created_at   timestamptz not null default now(),
  fired_at     timestamptz,
  fire_status  text check (fire_status in ('started', 'failed', 'not_set_up', 'off')),
  session_url  text check (session_url is null or session_url ~ '^https://claude\.ai/'),
  error        text check (char_length(error) <= 300),
  done_at      timestamptz,
  done_by      uuid references project_members (id) on delete set null
);
create index if not exists wake_requests_open on wake_requests (project_id, created_at) where done_at is null;

alter table wake_requests enable row level security;
revoke all on wake_requests from anon;
revoke insert, update, delete, truncate on wake_requests from authenticated;
grant select on wake_requests to authenticated;
drop policy if exists wake_requests_read on wake_requests;
create policy wake_requests_read on wake_requests for select using (is_member(project_id));

-- ---------- a person's wake-up ----------

create or replace function save_agent_wakeup(p_url text, p_token text, p_on_upload boolean)
  returns void language plpgsql security definer set search_path = public as $$
declare
  v_secret uuid;
begin
  if auth.uid() is null or current_via() is distinct from 'human' then
    raise exception 'only you, signed in on the page, can set up wake-ups' using errcode = '42501';
  end if;
  if p_url !~ '^https://api\.anthropic\.com/v1/claude_code/routines/trig_[A-Za-z0-9]{6,80}/fire$' then
    raise exception 'paste the Fire URL from your scheduled task''s API trigger; it starts with https://api.anthropic.com/v1/claude_code/routines/' using errcode = '22023';
  end if;
  select token_secret_id into v_secret from run_triggers where user_id = auth.uid();
  if p_token is null or btrim(p_token) = '' then
    -- Keep the saved token; change only the URL or the setting.
    if v_secret is null then
      raise exception 'paste the token you generated for the API trigger' using errcode = '22023';
    end if;
  elsif btrim(p_token) !~ '^sk-ant-oat01-[A-Za-z0-9_-]{20,250}$' then
    raise exception 'that doesn''t look like a scheduled task token; it starts with sk-ant-oat01-' using errcode = '22023';
  elsif v_secret is null then
    v_secret := vault.create_secret(btrim(p_token), 'huddle-wake-' || auth.uid()::text || '-' || gen_random_uuid()::text,
                                    'Huddle: fires this person''s Claude scheduled task');
  else
    perform vault.update_secret(v_secret, btrim(p_token));
  end if;
  insert into run_triggers (user_id, fire_url, token_secret_id, enabled, wake_on_upload)
    values (auth.uid(), p_url, v_secret, true, coalesce(p_on_upload, true))
    on conflict (user_id) do update set fire_url = excluded.fire_url, token_secret_id = excluded.token_secret_id,
      enabled = true, wake_on_upload = excluded.wake_on_upload, last_error = null;
end $$;

-- Stop: the token leaves Vault and the row goes, so nothing can fire it again.
create or replace function stop_agent_wakeup()
  returns void language plpgsql security definer set search_path = public as $$
declare
  v_secret uuid;
begin
  if auth.uid() is null or current_via() is distinct from 'human' then
    raise exception 'only you, signed in on the page, can stop wake-ups' using errcode = '42501';
  end if;
  delete from run_triggers where user_id = auth.uid() returning token_secret_id into v_secret;
  if v_secret is not null then
    delete from vault.secrets where id = v_secret;
  end if;
end $$;

-- The caller's own fire URL and token, for the page's server to call it. Never anyone else's.
create or replace function my_agent_wakeup()
  returns table (fire_url text, token text, wake_on_upload boolean)
  language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null or current_via() is distinct from 'human' then
    raise exception 'only you, signed in on the page, can use your wake-up' using errcode = '42501';
  end if;
  return query
    select t.fire_url, s.decrypted_secret::text, t.wake_on_upload
    from run_triggers t join vault.decrypted_secrets s on s.id = t.token_secret_id
    where t.user_id = auth.uid() and t.enabled;
end $$;

-- ---------- requests per project ----------

-- Records that a person wants an agent to draft the plan and suggest tasks.
-- Returns null when the same project was asked less than 2 minutes ago and
-- nobody has answered yet: one wake-up covers several files added together.
create or replace function request_agent_wake(p_project uuid, p_reason text)
  returns uuid language plpgsql security definer set search_path = public as $$
declare
  v_me uuid;
  v_id uuid;
begin
  if current_via() is distinct from 'human' then
    raise exception 'only people ask agents to plan, on the project page' using errcode = '42501';
  end if;
  select id into v_me from project_members where project_id = p_project and user_id = auth.uid();
  if v_me is null then
    raise exception 'you are not a member of this project' using errcode = '42501';
  end if;
  if exists (select 1 from wake_requests where project_id = p_project and done_at is null
               and created_at > now() - interval '2 minutes') then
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

-- What happened when the page's server called the person's scheduled task.
create or replace function record_agent_wake(p_request uuid, p_status text, p_session_url text, p_error text)
  returns void language plpgsql security definer set search_path = public as $$
begin
  if current_via() is distinct from 'human' then
    raise exception 'only people record wake-ups' using errcode = '42501';
  end if;
  update wake_requests r set fired_at = case when p_status = 'started' then now() end, fire_status = p_status,
         session_url = p_session_url, error = left(p_error, 300)
    where r.id = p_request
      and r.requested_by in (select id from project_members where user_id = auth.uid());
  if p_status in ('started', 'failed') then
    update run_triggers set last_fired_at = now(), last_status = case when p_status = 'started' then 200 end,
           last_session_url = coalesce(p_session_url, last_session_url), last_error = left(p_error, 300)
      where user_id = auth.uid();
  end if;
end $$;

-- An agent's draft, plan change or suggested tasks answers the open requests.
create or replace function finish_wake_requests() returns trigger
  language plpgsql security definer set search_path = public as $$
begin
  if new.actor_via = 'agent' and new.type in ('plan_drafted', 'plan_changed', 'tasks_suggested') then
    update wake_requests set done_at = new.at, done_by = new.actor_member_id
      where project_id = new.project_id and done_at is null;
  end if;
  return new;
end $$;
drop trigger if exists events_finish_wake_requests on events;
create trigger events_finish_wake_requests after insert on events
  for each row execute function finish_wake_requests();

revoke execute on function save_agent_wakeup(text, text, boolean), stop_agent_wakeup(), my_agent_wakeup(),
  request_agent_wake(uuid, text), record_agent_wake(uuid, text, text, text), finish_wake_requests() from public;
grant execute on function save_agent_wakeup(text, text, boolean), stop_agent_wakeup(), my_agent_wakeup(),
  request_agent_wake(uuid, text), record_agent_wake(uuid, text, text, text) to authenticated;

insert into huddle_migrations (name) values ('0014_agent_wakeups.sql') on conflict do nothing;
