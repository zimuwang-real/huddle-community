-- Huddle: files over 5 MB in the Files section go to the uploader's own Google Drive.
-- Huddle stays on Supabase's free plan for files and keeps only the text and light files
-- (up to 5 MB: text, PDFs, a few ordinary images); anything bigger goes to the person's Drive (the plan
-- editor's M1-13 path, shared with the project's members as editors per F9) and is listed in Files like
-- any other file. Files of 5–25 MB shared before this stay as they are.
--
-- A Drive file is a row in `attachments` with a link (`drive_url`) instead of bytes, so its
-- /files/<id> link works wherever other files' links do (it redirects to Drive). It doesn't count
-- toward the project's 250 MB. Removing it hides it in Huddle; the file stays in its owner's Drive.
--
-- Safe to run more than once. Backward compatible: the app deployed before this lists only rows with
-- bytes in Storage, and serves only rows with `data`, so it ignores Drive rows.

alter table attachments add column if not exists drive_url text;
-- Drive files can be bigger than an int holds (2 GB).
alter table attachments alter column size type bigint;

alter table attachments drop constraint if exists attachments_size_check;
alter table attachments drop constraint if exists attachments_bytes_check;
alter table attachments drop constraint if exists attachments_drive_url_check;
alter table attachments add constraint attachments_size_check check (
  size >= 1 and (drive_url is not null or (size <= 26214400 and (storage_path is not null or size <= 4194304))));
-- Every live file has its bytes somewhere: in the row, in Storage, or in someone's Drive.
alter table attachments add constraint attachments_bytes_check check (
  data is not null or storage_path is not null or drive_url is not null);
-- A plain web link (the app checks it's Google Drive's), and only for rows without bytes here.
alter table attachments add constraint attachments_drive_url_check check (
  drive_url is null or (drive_url ~ '^https?://[^\s<>"'']+$' and char_length(drive_url) <= 500
                        and data is null and storage_path is null));

drop index if exists attachments_shared;
create index if not exists attachments_files on attachments (project_id, created_at)
  where (storage_path is not null or drive_url is not null) and deleted_at is null;

-- ---------- adding a Drive file ----------

-- Lists a file the caller has put in their own Google Drive and tells the team. A person or an active
-- agent may add one. Adding the same link again returns the file already listed.
create or replace function add_drive_file(p_project uuid, p_name text, p_type text, p_size bigint, p_url text,
                                          p_task uuid, p_note text)
  returns uuid language plpgsql security definer set search_path = public as $$
declare
  v_member uuid := my_member_id(p_project);
  v_name text := left(btrim(regexp_replace(coalesce(p_name, ''), '[\\/[:cntrl:]]', ' ', 'g')), 200);
  v_type text := lower(coalesce(p_type, ''));
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
  v_url text := btrim(coalesce(p_url, ''));
  v_id uuid;
begin
  if v_member is null then
    raise exception 'no such project' using errcode = 'P0002';
  end if;
  perform assert_agent_active();
  if current_via() is null then
    raise exception 'only a member can add a file' using errcode = '42501';
  end if;
  if v_name = '' then
    raise exception 'give the file a name, with its extension (video.mp4)' using errcode = '23514';
  end if;
  if v_url !~ '^https?://[^\s<>"'']+$' or char_length(v_url) > 500 then
    raise exception 'that isn''t a Google Drive link' using errcode = '23514';
  end if;
  if v_type !~ '^[a-z0-9.+-]+/[a-z0-9.+-]+$' or char_length(v_type) > 100 then
    v_type := 'application/octet-stream';
  end if;
  if p_size is null or p_size < 1 then
    raise exception 'the file is empty' using errcode = '23514';
  end if;
  if v_note is not null and char_length(v_note) > 500 then
    raise exception 'keep a file note to 500 characters' using errcode = '23514';
  end if;
  if p_task is not null and not exists (select 1 from tasks where id = p_task and project_id = p_project) then
    raise exception 'that task isn''t in this project' using errcode = 'P0002';
  end if;

  select id into v_id from attachments
    where project_id = p_project and drive_url = v_url and deleted_at is null limit 1;
  if v_id is not null then
    return v_id;
  end if;

  v_id := gen_random_uuid();
  insert into attachments (id, project_id, uploader_member_id, uploader_via, name, content_type, size,
                           drive_url, status, note, task_id)
    values (v_id, p_project, v_member, current_via(), v_name, v_type, p_size, v_url, 'ready', v_note, p_task);
  insert into events (project_id, actor_member_id, actor_via, type, subject_id, data)
    values (p_project, v_member, current_via(), 'file_added', v_id,
            jsonb_build_object('name', v_name, 'size', p_size, 'type', v_type, 'note', v_note,
                               'task_id', p_task, 'link', '/files/' || v_id::text, 'in_google_drive', true));
  return v_id;
end $$;

-- ---------- Huddle's own limit: 5 MB ----------

-- As in 0019, with new uploads capped at 5 MB (the table still allows the 25 MB files already shared).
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
  if p_size > 5242880 then
    raise exception 'Huddle keeps files up to 5 MB; this one is % MB', round(p_size / 1048576.0, 1)
      using errcode = '23514',
            hint = 'A person adds a bigger file in the Files section of the project page, which puts it in their Google Drive.';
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

-- As in 0019, with the 5 MB cap.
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
  if p_size is null or p_size < 1 or p_size > 5242880 then
    raise exception 'the uploaded file is empty or over 5 MB' using errcode = '23514';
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

-- As in 0019, and Drive files too: hides the file in Huddle for the member who added it (the person or
-- their agent). Returns the Storage path for the app to remove (none for a Drive file, which stays in
-- its owner's Drive).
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
  if v_file.storage_path is null and v_file.drive_url is null then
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

revoke execute on function add_drive_file(uuid, text, text, bigint, text, uuid, text) from public, anon;
grant execute on function add_drive_file(uuid, text, text, bigint, text, uuid, text) to authenticated;

insert into huddle_migrations (name) values ('0020_drive_files.sql') on conflict do nothing;
