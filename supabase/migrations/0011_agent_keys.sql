-- Huddle: connect an agent by pasting one prompt.
--
-- A person creates a personal agent key on the page. It's shown once, inside
-- a ready-to-paste prompt; the agent (Claude Code, Codex, Cursor...) registers
-- Huddle's connector with the key as its bearer token, with no browser sign-in.
-- Only the key's SHA-256 hash is stored. A key acts exactly like an OAuth
-- agent token for its person (via = agent, the agent's mode applies) and stops
-- working the moment it's revoked. Safe to paste more than once.
--
-- Numbered 0011: 0008-0010 landed first (project setup, agent preferences, attachments).

create table if not exists agent_keys (
  id           uuid primary key default gen_random_uuid(),
  user_id      uuid not null references profiles (id) on delete cascade,
  key_hash     text not null unique check (key_hash ~ '^[0-9a-f]{64}$'),
  label        text not null default 'Connect prompt' check (char_length(label) between 1 and 60),
  created_at   timestamptz not null default now(),
  last_used_at timestamptz,
  revoked_at   timestamptz
);
create index if not exists agent_keys_user on agent_keys (user_id, created_at);

alter table agent_keys enable row level security;
revoke all on agent_keys from anon, authenticated;
grant select on agent_keys to authenticated;

drop policy if exists agent_keys_read on agent_keys;
create policy agent_keys_read on agent_keys for select using (user_id = auth.uid());

-- A person makes a key for their own agent. The page creates the random key
-- and passes only its hash.
create or replace function create_agent_key(p_hash text, p_label text)
  returns uuid language plpgsql security definer set search_path = public as $$
declare
  v_id uuid;
begin
  if auth.uid() is null or current_via() is distinct from 'human' then
    raise exception 'only you, signed in on the page, can create a connect key' using errcode = '42501';
  end if;
  if (select count(*) from agent_keys where user_id = auth.uid() and revoked_at is null) >= 10 then
    raise exception 'you already have 10 connect keys; revoke one you no longer use first' using errcode = '42501';
  end if;
  insert into agent_keys (user_id, key_hash, label)
    values (auth.uid(), p_hash, coalesce(nullif(btrim(p_label), ''), 'Connect prompt'))
    returning id into v_id;
  return v_id;
end $$;

create or replace function revoke_agent_key(p_key uuid)
  returns void language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null or current_via() is distinct from 'human' then
    raise exception 'only you, signed in on the page, can revoke a connect key' using errcode = '42501';
  end if;
  update agent_keys set revoked_at = now() where id = p_key and user_id = auth.uid() and revoked_at is null;
  if not found then
    raise exception 'that key was already revoked' using errcode = 'P0002';
  end if;
  -- The key's connection stops counting as checked in.
  update agent_connections set revoked_at = now()
    where user_id = auth.uid() and oauth_client_id = 'huddle-key:' || p_key;
end $$;

-- The connector looks a key up before it knows who is calling, so this runs
-- for the anonymous role. It reveals nothing unless you hold the key itself.
create or replace function agent_key_owner(p_hash text)
  returns table (key_id uuid, user_id uuid, created_at timestamptz)
  language plpgsql security definer set search_path = public as $$
begin
  return query
    update agent_keys k set last_used_at = now()
    where k.key_hash = p_hash and k.revoked_at is null
    returning k.id, k.user_id, k.created_at;
end $$;

revoke execute on function create_agent_key(text, text), revoke_agent_key(uuid), agent_key_owner(text) from public;
grant execute on function create_agent_key(text, text), revoke_agent_key(uuid) to authenticated;
grant execute on function agent_key_owner(text) to anon;

insert into huddle_migrations (name) values ('0011_agent_keys.sql') on conflict do nothing;
