-- Huddle: what each connected AI app is, as the app and its agent report it.
--   app_name, app_version : sent by the AI app when it connects (MCP clientInfo),
--                           e.g. "claude-ai" or "codex-mcp-client"
--   model, reasoning_effort: reported by the agent with the report_agent_info tool
-- Teammates see these per app, without client ids. Safe to paste more than once.

alter table agent_connections
  add column if not exists app_name            text check (char_length(app_name) <= 100),
  add column if not exists app_version         text check (char_length(app_version) <= 50),
  add column if not exists model               text check (char_length(model) <= 80),
  add column if not exists reasoning_effort    text check (char_length(reasoning_effort) <= 40),
  add column if not exists details_reported_at timestamptz;

-- An agent's own requests may record its check-in and these details, but not
-- change who the row belongs to or undo a disconnect (revoked_at is set only
-- by disconnect_agent, which runs as the table owner).
revoke all on agent_connections from anon, authenticated;
grant select on agent_connections to authenticated;
grant insert (user_id, oauth_client_id) on agent_connections to authenticated;
grant update (last_seen_at, app_name, app_version, model, reasoning_effort, details_reported_at)
  on agent_connections to authenticated;

-- A person's connected apps, for them or a teammate: newest check-in first.
create or replace function agent_apps(p_user uuid)
  returns table (app_name text, app_version text, model text, reasoning_effort text,
                 details_reported_at timestamptz, first_seen_at timestamptz, last_seen_at timestamptz)
  language sql stable security definer set search_path = public as $$
  select c.app_name, c.app_version, c.model, c.reasoning_effort, c.details_reported_at,
         c.first_seen_at, c.last_seen_at
  from agent_connections c
  where c.user_id = p_user
    and (c.revoked_at is null or c.last_seen_at > c.revoked_at)
    and (p_user = auth.uid() or shares_project(p_user))
  order by c.last_seen_at desc;
$$;

-- For the project's Team cards: each member's most recently seen app.
create or replace function project_agent_apps(p_project uuid)
  returns table (member_id uuid, app_name text, model text)
  language sql stable security definer set search_path = public as $$
  select distinct on (m.id) m.id, c.app_name, c.model
  from project_members m
  join agent_connections c on c.user_id = m.user_id
    and (c.revoked_at is null or c.last_seen_at > c.revoked_at)
  where m.project_id = p_project and is_member(p_project)
  order by m.id, c.last_seen_at desc;
$$;

revoke execute on function agent_apps(uuid), project_agent_apps(uuid) from public, anon;
grant execute on function agent_apps(uuid), project_agent_apps(uuid) to authenticated;

insert into huddle_migrations (name) values ('0007_agent_details.sql') on conflict do nothing;
