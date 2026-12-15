-- Huddle E-5: a person disconnects one of their AI apps.
--
-- The page first revokes the app's grant in Supabase Auth (so its refresh
-- token stops working), then calls disconnect_agent. The connector rejects
-- any token issued before revoked_at (src/services/handoff.ts). Connecting
-- the app again gives newer tokens, which work; revoked_at is never cleared,
-- so older tokens stay refused. A connection counts as checked in only if
-- it checked in after its latest disconnect.

create function disconnect_agent(p_client_id text)
  returns void language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null or current_via() is distinct from 'human' then
    raise exception 'only a signed-in person can disconnect an agent' using errcode = '42501';
  end if;
  if p_client_id is null or char_length(p_client_id) not between 1 and 200 then
    raise exception 'unknown AI app' using errcode = '22023';
  end if;
  insert into agent_connections (user_id, oauth_client_id, revoked_at)
    values (auth.uid(), p_client_id, now())
    on conflict (user_id, oauth_client_id) do update set revoked_at = now();
end $$;

create or replace function project_agent_status(p_project uuid)
  returns table (member_id uuid, last_seen_at timestamptz)
  language sql stable security definer set search_path = public as $$
  select m.id, max(c.last_seen_at)
  from project_members m
  left join agent_connections c on c.user_id = m.user_id
    and (c.revoked_at is null or c.last_seen_at > c.revoked_at)
  where m.project_id = p_project and is_member(p_project)
  group by m.id;
$$;

revoke execute on function disconnect_agent(text) from public, anon;
grant execute on function disconnect_agent(text) to authenticated;
