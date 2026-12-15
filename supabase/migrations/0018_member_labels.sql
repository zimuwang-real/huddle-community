-- Live two-person check (2026-11-18), F1: two members both called "Casey Reed" were indistinguishable.
-- The page said "asks Casey and Casey", and the database's own refusals said "this task is Casey's".
--
-- member_label(member, full) names a member so that nobody else in the same project reads the same:
--   short (full = false): the first name ("Casey"); if a teammate has the same first name, the whole
--     name ("Casey Reed" next to "Casey Chen"); if the whole name is shared too, the first name and the
--     sign-in email's local part ("Casey (casey.r)").
--   full (full = true): the display name ("Casey Reed"), plus the email's local part only when a
--     teammate has the same display name ("Casey Reed (casey.r)").
-- The whole email is used only when two same-named members also share the local part.
--
-- member_name(member), which 0015-0017's functions use in their messages, now returns the short label.
--
-- Idempotent, and backward compatible with the app deployed before it: member_name keeps its signature
-- and still returns the first name whenever it isn't shared; member_label is new and only the new app
-- calls it. Nothing is stored or changed in any table.

create or replace function member_label(p_member uuid, p_full boolean) returns text
  language sql stable security definer set search_path = public as $$
  with me as (
    select m.id, m.project_id,
           regexp_replace(btrim(pr.display_name), '\s+', ' ', 'g') as name,
           coalesce(nullif(split_part(pr.email, '@', 1), ''), left(m.id::text, 8)) as local_part,
           pr.email
    from project_members m join profiles pr on pr.id = m.user_id
    where m.id = p_member and is_member(m.project_id)
  ), others as (
    select regexp_replace(btrim(pr.display_name), '\s+', ' ', 'g') as name,
           coalesce(nullif(split_part(pr.email, '@', 1), ''), left(o.id::text, 8)) as local_part
    from me join project_members o on o.project_id = me.project_id and o.id <> me.id
    join profiles pr on pr.id = o.user_id
  )
  select case
    when not p_full and not exists (
        select 1 from others where lower(split_part(others.name, ' ', 1)) = lower(split_part(me.name, ' ', 1)))
      then split_part(me.name, ' ', 1)
    when not exists (select 1 from others where lower(others.name) = lower(me.name))
      then me.name
    else
      (case when p_full then me.name else split_part(me.name, ' ', 1) end) || ' (' ||
      (case when exists (select 1 from others where lower(others.name) = lower(me.name)
                           and lower(others.local_part) = lower(me.local_part))
            then coalesce(nullif(me.email, ''), left(me.id::text, 8)) else me.local_part end) || ')'
  end
  from me;
$$;

create or replace function member_name(p_member uuid) returns text
  language sql stable security definer set search_path = public as $$
  select member_label(p_member, false);
$$;

-- As with member_name (0015): it answers only for members of your own projects.
revoke execute on function member_label(uuid, boolean) from public, anon;
grant execute on function member_label(uuid, boolean) to authenticated;

insert into huddle_migrations (name) values ('0018_member_labels.sql') on conflict do nothing;
