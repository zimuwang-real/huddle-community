-- Huddle: files and images people drop into a project's plan.
-- The plan's Markdown links to /files/<id>; the app serves the bytes to project
-- members only. Up to 4 MB a file (Vercel's request limit is 4.5 MB); the app
-- also caps each project at 50 MB. Only people add files; agents read them.
-- Files are kept for the life of the project, like the plan's history.
-- Safe to paste more than once.

create table if not exists attachments (
  id                 uuid primary key default gen_random_uuid(),
  project_id         uuid not null references projects (id) on delete cascade,
  uploader_member_id uuid not null references project_members (id),
  name               text not null check (char_length(name) between 1 and 200),
  content_type       text not null check (char_length(content_type) between 1 and 100),
  size               int  not null check (size between 1 and 4194304),
  data               bytea not null,
  created_at         timestamptz not null default now()
);

create index if not exists attachments_project on attachments (project_id, created_at);

alter table attachments enable row level security;
revoke all on attachments from anon, authenticated;
grant select, insert on attachments to authenticated;

drop policy if exists attachments_read on attachments;
drop policy if exists attachments_insert on attachments;
create policy attachments_read on attachments for select using (is_member(project_id));
create policy attachments_insert on attachments for insert with check (
  current_via() = 'human'
  and uploader_member_id = my_member_id(project_id));

insert into huddle_migrations (name) values ('0010_attachments.sql') on conflict do nothing;
