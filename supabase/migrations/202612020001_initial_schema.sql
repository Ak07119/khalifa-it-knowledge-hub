-- Khalifa IT Knowledge Hub: fresh Supabase schema.
-- No legacy Google Sheets data is imported. Reports will be uploaded after migration.
create extension if not exists pgcrypto;

create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  email text unique not null,
  display_name text not null default '',
  role text not null default 'VIEWER' check (role in ('ADMIN','CONTRIBUTOR','VIEWER')),
  active boolean not null default true,
  must_change_password boolean not null default false,
  job_title text not null default '',
  department text not null default '',
  about_me text not null default '',
  photo_path text,
  language text not null default 'en',
  created_at timestamptz not null default now(),
  last_login timestamptz
);

create table if not exists public.settings (
  key text primary key,
  value jsonb not null default 'null'::jsonb,
  updated_at timestamptz not null default now()
);

create table if not exists public.knowledge_content (
  content_id uuid primary key default gen_random_uuid(),
  title text not null,
  category text not null default 'General',
  summary text not null default '',
  body text not null default '',
  visibility text not null default 'PRIVATE' check (visibility in ('PRIVATE','PUBLIC')),
  file_path text,
  file_name text,
  mime_type text,
  created_by uuid references auth.users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  status text not null default 'ACTIVE' check (status in ('ACTIVE','DELETED'))
);

create table if not exists public.computer_inventory (
  serial_number text primary key,
  computer_name text not null default '',
  ip_address text, current_user text, current_user_display_name text,
  ad_path text, mac_address text, ram text, model text, manufacturer text,
  os text, os_name text, os_release text, os_architecture text,
  ad_last_logon timestamptz, online text, last_scan timestamptz,
  first_seen timestamptz not null default now(), last_updated timestamptz not null default now(),
  source_report text
);
create index if not exists computer_inventory_name_idx on public.computer_inventory (lower(computer_name));
create index if not exists computer_inventory_user_idx on public.computer_inventory (lower(current_user));

create table if not exists public.disk_inventory (
  disk_key text primary key,
  serial_number text not null references public.computer_inventory(serial_number) on delete cascade,
  computer_name text, physical_type text, model text, disk_serial text,
  size_gb numeric, smart_status text, health_status text, health_percent numeric,
  temperature numeric, drive_letter text, last_scan timestamptz, source_report text,
  active boolean not null default true
);
create index if not exists disk_inventory_serial_idx on public.disk_inventory(serial_number);

create table if not exists public.software_inventory (
  software_key text primary key,
  serial_number text not null references public.computer_inventory(serial_number) on delete cascade,
  computer_name text, name text not null, version text, scan_date timestamptz,
  last_seen timestamptz, present_in_latest boolean not null default true, source_report text
);
create index if not exists software_inventory_serial_idx on public.software_inventory(serial_number);
create index if not exists software_inventory_name_idx on public.software_inventory(lower(name));

create table if not exists public.bitlocker_data (
  record_id uuid primary key default gen_random_uuid(),
  serial_number text not null references public.computer_inventory(serial_number) on delete cascade,
  computer_name text, current_user text, display_name text,
  key_protector_id text, recovery_password text not null,
  scan_date timestamptz, source_report text, last_updated timestamptz not null default now()
);

create table if not exists public.drive_space (
  record_id uuid primary key default gen_random_uuid(),
  serial_number text not null references public.computer_inventory(serial_number) on delete cascade,
  computer_name text, drive_letter text, total_gb numeric, free_gb numeric,
  free_percent numeric, scan_date timestamptz, source_report text
);
create table if not exists public.windows_details (
  record_id uuid primary key default gen_random_uuid(),
  serial_number text not null references public.computer_inventory(serial_number) on delete cascade,
  computer_name text, os_name text, release text, architecture text,
  installed_key_text text, scan_date timestamptz, source_report text
);

create table if not exists public.import_history (
  import_id uuid primary key default gen_random_uuid(),
  message_id text, attachment_name text, report_family text, rule_id text,
  status text not null, rows_read integer not null default 0,
  rows_merged integer not null default 0, exceptions integer not null default 0,
  processed_at timestamptz not null default now(), storage_path text
);
create table if not exists public.pdq_rules (
  rule_id uuid primary key default gen_random_uuid(),
  name text not null, enabled boolean not null default true, sender text,
  subject_mode text not null default 'CONTAINS', subject_pattern text not null default '',
  attachment_regex text not null default '', report_family text not null,
  header_row integer not null default 1, serial_column text,
  column_map_json jsonb not null default '{}'::jsonb, group_header_mode text,
  notes text, created_at timestamptz not null default now(), updated_at timestamptz not null default now()
);
create table if not exists public.processed_emails (
  id bigint generated always as identity primary key,
  message_id text not null, attachment_key text not null, status text not null,
  processed_at timestamptz not null default now(), rule_id uuid references public.pdq_rules(rule_id),
  attachment_name text, unique(message_id, attachment_key)
);
create table if not exists public.audit_log (
  audit_id uuid primary key default gen_random_uuid(),
  timestamp timestamptz not null default now(), actor_email text,
  action text not null, entity_type text, entity_id text, details jsonb not null default '{}'::jsonb
);
create table if not exists public.import_exceptions (
  exception_id uuid primary key default gen_random_uuid(),
  message_id text, attachment_name text, report_family text,
  computer_name text, serial_number text, reason text not null,
  created_at timestamptz not null default now(), resolved boolean not null default false
);
create table if not exists public.stored_files (
  file_id uuid primary key default gen_random_uuid(),
  content_id uuid references public.knowledge_content(content_id) on delete cascade,
  storage_path text not null, file_name text, mime_type text,
  visibility text not null default 'PRIVATE' check (visibility in ('PRIVATE','PUBLIC')),
  uploaded_by uuid references auth.users(id), created_at timestamptz not null default now()
);
create table if not exists public.computer_name_history (
  history_id uuid primary key default gen_random_uuid(),
  serial_number text not null references public.computer_inventory(serial_number) on delete cascade,
  old_name text, new_name text, changed_at timestamptz not null default now(), source_report text
);
create table if not exists public.aggregate_reports (
  record_id uuid primary key default gen_random_uuid(),
  report_family text, item_name text, item_version text, publisher text,
  computer_count integer not null default 0, source_report text, imported_at timestamptz not null default now()
);
create table if not exists public.import_jobs (
  job_id uuid primary key default gen_random_uuid(),
  report_family text not null, source_name text not null, storage_path text,
  status text not null default 'QUEUED',
  total_rows bigint not null default 0, processed_rows bigint not null default 0,
  added bigint not null default 0, updated bigint not null default 0,
  skipped bigint not null default 0, exceptions bigint not null default 0,
  cursor_json jsonb not null default '{}'::jsonb,
  owner_id uuid references auth.users(id),
  created_at timestamptz not null default now(), updated_at timestamptz not null default now()
);

create or replace function public.current_user_role()
returns text language sql stable security definer set search_path = public
as $$ select role from public.profiles where id = auth.uid() and active = true $$;

create or replace function public.is_admin()
returns boolean language sql stable security definer set search_path = public
as $$ select coalesce(public.current_user_role() = 'ADMIN', false) $$;

alter table public.profiles enable row level security;
alter table public.settings enable row level security;
alter table public.knowledge_content enable row level security;
alter table public.computer_inventory enable row level security;
alter table public.disk_inventory enable row level security;
alter table public.software_inventory enable row level security;
alter table public.bitlocker_data enable row level security;
alter table public.drive_space enable row level security;
alter table public.windows_details enable row level security;
alter table public.import_history enable row level security;
alter table public.pdq_rules enable row level security;
alter table public.processed_emails enable row level security;
alter table public.audit_log enable row level security;
alter table public.import_exceptions enable row level security;
alter table public.stored_files enable row level security;
alter table public.computer_name_history enable row level security;
alter table public.aggregate_reports enable row level security;
alter table public.import_jobs enable row level security;

-- Public users can only read explicitly published content.
create policy "public can read published content" on public.knowledge_content
for select using (status = 'ACTIVE' and visibility = 'PUBLIC');
create policy "authenticated users read allowed content" on public.knowledge_content
for select to authenticated using (
  status = 'ACTIVE' and (visibility = 'PUBLIC' or public.current_user_role() in ('ADMIN','CONTRIBUTOR','VIEWER'))
);
create policy "admins and contributors create content" on public.knowledge_content
for insert to authenticated with check (public.current_user_role() in ('ADMIN','CONTRIBUTOR') and created_by = auth.uid());
create policy "admins and contributors update content" on public.knowledge_content
for update to authenticated using (public.current_user_role() in ('ADMIN','CONTRIBUTOR')) with check (public.current_user_role() in ('ADMIN','CONTRIBUTOR'));
create policy "admins manage content" on public.knowledge_content
for delete to authenticated using (public.is_admin());

create policy "users read own profile" on public.profiles for select to authenticated using (id = auth.uid() or public.is_admin());
create policy "users update own profile" on public.profiles for update to authenticated using (id = auth.uid()) with check (id = auth.uid());
create policy "admins manage profiles" on public.profiles for all to authenticated using (public.is_admin()) with check (public.is_admin());

create policy "authenticated private app data" on public.computer_inventory for select to authenticated using (public.current_user_role() in ('ADMIN','CONTRIBUTOR','VIEWER'));
create policy "authenticated private disks" on public.disk_inventory for select to authenticated using (public.current_user_role() in ('ADMIN','CONTRIBUTOR','VIEWER'));
create policy "authenticated private software" on public.software_inventory for select to authenticated using (public.current_user_role() in ('ADMIN','CONTRIBUTOR','VIEWER'));
create policy "admin only bitlocker" on public.bitlocker_data for select to authenticated using (public.is_admin());
create policy "authenticated private drive space" on public.drive_space for select to authenticated using (public.current_user_role() in ('ADMIN','CONTRIBUTOR','VIEWER'));
create policy "authenticated private windows details" on public.windows_details for select to authenticated using (public.current_user_role() in ('ADMIN','CONTRIBUTOR','VIEWER'));

do $$
declare t text;
begin
  foreach t in array array['settings','import_history','pdq_rules','processed_emails','audit_log','import_exceptions','stored_files','computer_name_history','aggregate_reports','import_jobs'] loop
    execute format('create policy "admins only %s" on public.%I for all to authenticated using (public.is_admin()) with check (public.is_admin())', t, t);
  end loop;
end $$;

-- Do not expose BitLocker recovery passwords or Windows product keys through public policies.
-- All report ingestion is performed by trusted server-side code using a service role.
