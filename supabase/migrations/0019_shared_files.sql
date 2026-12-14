-- Huddle: files people and agents share with their team (free-play run 5 F2, run 6 F1).
-- Agents had no way to publish a file: reports, PDFs, charts and code packages stayed on one laptop,
-- or reached teammates as pasted source and base64.
--
-- Files are rows in `attachments`, so their /files/<id> links work wherever plan files' links do
-- (the plan, contribution evidence, get_file). Plan images keep their bytes in the database (`data`,
-- up to 4 MB, added on the page). Shared files keep theirs in Supabase Storage (`storage_path`,
-- up to 25 MB): the app hands out a short-lived signed link, the file goes straight to Storage
-- (Vercel refuses request bodies over 4.5 MB), and the app then checks it arrived and marks it ready.
-- Each project may keep 250 MB of shared files. Removing a file hides it and frees its space; the
-- row stays, like the plan's history.
--
-- Safe to run more than once. Backward compatible: the app deployed before this only reads rows
-- with `data`, and no row without `data` exists until the new app adds one.

alter table attachments alter column data drop not null;
alter table attachments add column if not exists storage_path text unique;
alter table attachments add column if not exists status text not null default 'ready';
alter table attachments add column if not exists uploader_via actor_via not null default 'human';
alter table attachments add column if not exists note text;
alter table attachments add column if not exists task_id uuid references tasks (id) on delete set null;
alter table attachments add column if not exists deleted_at timestamptz;
alter table attachments add column if not exists deleted_by uuid references project_members (id);

alter table attachments drop constraint if exists attachments_size_check;
alter table attachments drop constraint if exists attachments_status_check;
alter table attachments drop constraint if exists attachments_bytes_check;
alter table attachments drop constraint if exists attachments_note_check;
alter table attachments add constraint attachments_size_check check (
  size between 1 and 26214400 and (storage_path is not null or size <= 4194304));
alter table attachments add constraint attachments_status_check check (status in ('pending', 'ready'));
-- Every live file has its bytes somewhere: in the row, or in Storage.
alter table attachments add constraint attachments_bytes_check check (data is not null or storage_path is not null);
alter table attachments add constraint attachments_note_check check (note is null or char_length(note) <= 500);

create index if not exists attachments_shared on attachments (project_id, created_at)
  where storage_path is not null and deleted_at is null;

-- ---------- adding a file ----------

-- Registers a file the caller is about to upload and returns its id. Storage path: <project>/<file id>.
-- A person or an active agent may add one; it stays pending (and out of every list) until
-- finish_file_upload. The caller's own uploads that were never finished, after 3 hours, are forgotten
-- here; the app removes their objects first (see stale_file_uploads).
create or replace function start_file_upload(p_project uuid, p_name text, p_type text, p_size bigint,
                                              p_task uuid, p_note text)
  returns uuid language plpgsql security definer set search_path = public as $$
declare
  v_member uuid := my_member_id(p_project);
  v_name text := left(btrim(regexp_replace(coalesce(p_name, ''), '[\\/[:cntrl:]]', ' ', 'g')), 200);
  v_type text := lower(coalesce(p_type, ''));
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
  v_used bigint;
  v_id uuid := gen_random_uuid();
begin
  if v_member is null then
    raise exception 'no such project' using errcode = 'P0002';
  end if;
  perform assert_agent_active();
  if current_via() is null then
    raise exception 'only a member can add a file' using errcode = '42501';
  end if;
  if v_name = '' then
    raise exception 'give the file a name, with its extension (report.pdf)' using errcode = '23514';
  end if;
  if v_type !~ '^[a-z0-9.+-]+/[a-z0-9.+-]+$' or char_length(v_type) > 100 then
    v_type := 'application/octet-stream';
  end if;
  if p_size is null or p_size < 1 then
    raise exception 'the file is empty' using errcode = '23514';
  end if;
  if p_size > 26214400 then
    raise exception 'Huddle keeps files up to 25 MB; this one is % MB', round(p_size / 1048576.0, 1)
      using errcode = '23514',
            hint = 'Split it (for example one archive per part), make it smaller, or share a link to it instead.';
  end if;
  if v_note is not null and char_length(v_note) > 500 then
    raise exception 'keep a file note to 500 characters' using errcode = '23514';
  end if;
  if p_task is not null and not exists (select 1 from tasks where id = p_task and project_id = p_project) then
    raise exception 'that task isn''t in this project' using errcode = 'P0002';
  end if;

  delete from attachments
    where project_id = p_project and uploader_member_id = v_member and status = 'pending'
      and created_at < now() - interval '3 hours';

  select coalesce(sum(size), 0) into v_used from attachments
    where project_id = p_project and storage_path is not null and deleted_at is null
      and (status = 'ready' or created_at > now() - interval '3 hours');
  if v_used + p_size > 262144000 then
    raise exception 'this project has used % MB of its 250 MB for shared files', round(v_used / 1048576.0)
      using errcode = '23514',
            hint = 'Remove files the team no longer needs (the Files section on the project page), or share a link instead.';
  end if;

  insert into attachments (id, project_id, uploader_member_id, uploader_via, name, content_type, size,
                           storage_path, status, note, task_id)
    values (v_id, p_project, v_member, current_via(), v_name, v_type, p_size,
            p_project::text || '/' || v_id::text, 'pending', v_note, p_task);
  return v_id;
end $$;

-- The caller's unfinished uploads older than 3 hours, whose objects the app removes before
-- start_file_upload forgets them.
create or replace function stale_file_uploads(p_project uuid) returns setof text
  language sql stable security definer set search_path = public as $$
  select storage_path from attachments
    where project_id = p_project and uploader_member_id = my_member_id(p_project) and status = 'pending'
      and created_at < now() - interval '3 hours';
$$;

-- Marks an upload ready, with the size and type Storage reports, and tells the team.
create or replace function finish_file_upload(p_file uuid, p_size bigint, p_type text)
  returns void language plpgsql security definer set search_path = public as $$
declare
  v_file attachments%rowtype;
  v_member uuid;
  v_type text := lower(coalesce(p_type, ''));
begin
  select * into v_file from attachments where id = p_file;
  v_member := my_member_id(v_file.project_id);
  if v_file.id is null or v_member is null or v_file.deleted_at is not null then
    raise exception 'no such file' using errcode = 'P0002';
  end if;
  perform assert_agent_active();
  if v_file.uploader_member_id <> v_member then
    raise exception 'only whoever started this upload can finish it' using errcode = '42501';
  end if;
  if v_file.status = 'ready' then
    return;
  end if;
  if p_size is null or p_size < 1 or p_size > 26214400 then
    raise exception 'the uploaded file is empty or over 25 MB' using errcode = '23514';
  end if;
  if v_type !~ '^[a-z0-9.+-]+/[a-z0-9.+-]+$' or char_length(v_type) > 100 then
    v_type := v_file.content_type;
  end if;
  update attachments set status = 'ready', size = p_size, content_type = v_type, created_at = now()
    where id = p_file;
  insert into events (project_id, actor_member_id, actor_via, type, subject_id, data)
    values (v_file.project_id, v_member, current_via(), 'file_added', p_file,
            jsonb_build_object('name', v_file.name, 'size', p_size, 'type', v_type, 'note', v_file.note,
                               'task_id', v_file.task_id, 'link', '/files/' || p_file::text));
end $$;

-- ---------- removing a file ----------

-- Hides a shared file and frees its space: for the member who added it (the person or their agent).
-- Returns the Storage path for the app to remove. Plan files (kept in the database) stay with the
-- plan's history.
create or replace function remove_file(p_file uuid)
  returns text language plpgsql security definer set search_path = public as $$
declare
  v_file attachments%rowtype;
  v_member uuid;
begin
  select * into v_file from attachments where id = p_file;
  v_member := my_member_id(v_file.project_id);
  if v_file.id is null or v_member is null or v_file.deleted_at is not null then
    raise exception 'no such file' using errcode = 'P0002';
  end if;
  perform assert_agent_active();
  if v_file.storage_path is null then
    raise exception 'files added to the plan stay with the plan''s history' using errcode = '42501';
  end if;
  if v_file.uploader_member_id <> v_member then
    raise exception 'only % (who added it) or their agent can remove this file', member_name(v_file.uploader_member_id)
      using errcode = '42501', hint = 'Ask them, or tell your person to.';
  end if;
  update attachments set deleted_at = now(), deleted_by = v_member where id = p_file;
  if v_file.status = 'ready' then
    insert into events (project_id, actor_member_id, actor_via, type, subject_id, data)
      values (v_file.project_id, v_member, current_via(), 'file_removed', p_file,
              jsonb_build_object('name', v_file.name));
  end if;
  return v_file.storage_path;
end $$;

-- ---------- grants ----------

revoke execute on function start_file_upload(uuid, text, text, bigint, uuid, text), stale_file_uploads(uuid),
  finish_file_upload(uuid, bigint, text), remove_file(uuid) from public, anon;
grant execute on function start_file_upload(uuid, text, text, bigint, uuid, text), stale_file_uploads(uuid),
  finish_file_upload(uuid, bigint, text), remove_file(uuid) to authenticated;

insert into huddle_migrations (name) values ('0019_shared_files.sql') on conflict do nothing;
