-- =====================================================================
-- Khalifa IT Knowledge Hub — Supabase schema (replaces Google Sheets)
-- Run once in: Supabase Dashboard > SQL Editor > New query > Run
-- Column names are quoted camelCase on purpose so rows match the UI 1:1.
-- =====================================================================

create extension if not exists pgcrypto;

-- ---------------------------------------------------------------------
-- 1. Profiles (one row per auth user)
-- ---------------------------------------------------------------------
create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  email text not null unique,
  "displayName" text not null default '',
  role text not null default 'VIEWER' check (role in ('ADMIN','CONTRIBUTOR','VIEWER','IT_TEAM')),
  active boolean not null default false,
  "mustChangePassword" boolean not null default false,
  "jobTitle" text not null default 'IT Support Senior Supervisor',
  department text not null default 'Xceed Contact Center',
  "aboutMe" text not null default '',
  "photoUrl" text not null default '',
  "photoPath" text not null default '',
  language text not null default 'en',
  "createdAt" timestamptz not null default now(),
  "lastLogin" timestamptz
);

-- Role helpers (SECURITY DEFINER so RLS policies can call them safely)
create or replace function public.kh_ok(roles text[]) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.profiles p
    where p.id = auth.uid() and p.active and not p."mustChangePassword" and p.role = any(roles)
  );
$$;

create or replace function public.kh_email() returns text
language sql stable security definer set search_path = public as $$
  select email from public.profiles where id = auth.uid();
$$;

create or replace function public.kh_is_service() returns boolean
language sql stable as $$
  select coalesce(auth.role(), '') = 'service_role';
$$;

-- New auth user -> profile. The FIRST user ever becomes an active ADMIN.
-- Later users are inactive VIEWERs unless created by the admin-users Edge
-- Function (which sets app_metadata, writable only with the service key).
create or replace function public.kh_handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
declare first_user boolean;
begin
  select not exists (select 1 from public.profiles) into first_user;
  insert into public.profiles (id, email, "displayName", role, active, "mustChangePassword")
  values (
    new.id,
    lower(new.email),
    coalesce(nullif(new.raw_user_meta_data->>'displayName', ''), new.email),
    case when first_user then 'ADMIN'
         else coalesce(nullif(new.raw_app_meta_data->>'kh_role', ''), 'VIEWER') end,
    first_user or coalesce(new.raw_app_meta_data->>'kh_active', 'false') = 'true',
    (not first_user) and coalesce(new.raw_app_meta_data->>'kh_must_change', 'false') = 'true'
  );
  return new;
end $$;

drop trigger if exists kh_on_auth_user_created on auth.users;
create trigger kh_on_auth_user_created
  after insert on auth.users for each row execute function public.kh_handle_new_user();

-- Password changed -> clear "must change password"
create or replace function public.kh_password_changed() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  update public.profiles set "mustChangePassword" = false where id = new.id;
  return new;
end $$;

drop trigger if exists kh_on_password_change on auth.users;
create trigger kh_on_password_change
  after update of encrypted_password on auth.users
  for each row when (old.encrypted_password is distinct from new.encrypted_password)
  execute function public.kh_password_changed();

alter table public.profiles enable row level security;

drop policy if exists profiles_select_self on public.profiles;
create policy profiles_select_self on public.profiles for select to authenticated
  using (id = auth.uid() or public.kh_ok(array['ADMIN']));

drop policy if exists profiles_update_self on public.profiles;
create policy profiles_update_self on public.profiles for update to authenticated
  using (id = auth.uid()) with check (id = auth.uid());

-- Users may only edit these columns of their own profile.
revoke update on public.profiles from authenticated, anon;
grant update ("displayName","jobTitle",department,"aboutMe","photoUrl","photoPath",language)
  on public.profiles to authenticated;

-- ---------------------------------------------------------------------
-- 2. Settings
-- ---------------------------------------------------------------------
create table if not exists public.settings (
  key text primary key,
  value text not null default '',
  "updatedAt" timestamptz not null default now()
);
alter table public.settings enable row level security;

drop policy if exists settings_public_read on public.settings;
create policy settings_public_read on public.settings for select to anon, authenticated
  using (key in ('portalTitle','portalSubtitle','portalLogoPath','themeAccent'));
drop policy if exists settings_admin_read on public.settings;
create policy settings_admin_read on public.settings for select to authenticated
  using (public.kh_ok(array['ADMIN']));
drop policy if exists settings_admin_write on public.settings;
create policy settings_admin_write on public.settings for all to authenticated
  using (public.kh_ok(array['ADMIN'])) with check (public.kh_ok(array['ADMIN']));

insert into public.settings (key, value) values
  ('themeAccent', '#00d9ff'),
  ('gmailSender', 'ahmed.khalifa@xceedcc.com')
on conflict (key) do nothing;

-- ---------------------------------------------------------------------
-- 3. Knowledge content + files
-- ---------------------------------------------------------------------
create table if not exists public.knowledge_content (
  "contentId" uuid primary key default gen_random_uuid(),
  title text not null,
  category text not null default 'General',
  summary text not null default '',
  body text not null default '',
  visibility text not null default 'PRIVATE' check (visibility in ('PUBLIC','PRIVATE')),
  "fileName" text not null default '',
  "mimeType" text not null default '',
  "videoUrl" text not null default '',
  "createdBy" text not null default '',
  "createdAt" timestamptz not null default now(),
  "updatedAt" timestamptz not null default now(),
  status text not null default 'ACTIVE' check (status in ('ACTIVE','DELETED'))
);

alter table public.knowledge_content add column if not exists "videoUrl" text not null default '';

create table if not exists public.stored_files (
  "fileId" uuid primary key default gen_random_uuid(),
  "contentId" uuid not null references public.knowledge_content("contentId") on delete cascade,
  "storagePath" text not null,
  "fileName" text not null default '',
  "mimeType" text not null default '',
  "uploadedBy" text not null default '',
  "createdAt" timestamptz not null default now()
);
create index if not exists stored_files_content_idx on public.stored_files("contentId");

-- Only admins can change visibility or ownership; contributors edit their own content.
create or replace function public.kh_content_guard() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if not public.kh_ok(array['ADMIN']) then
    new.visibility := old.visibility;
    new."createdBy" := old."createdBy";
    new."createdAt" := old."createdAt";
  end if;
  new."updatedAt" := now();
  return new;
end $$;
drop trigger if exists kh_content_guard_trg on public.knowledge_content;
create trigger kh_content_guard_trg before update on public.knowledge_content
  for each row execute function public.kh_content_guard();

alter table public.knowledge_content enable row level security;
alter table public.stored_files enable row level security;

drop policy if exists content_read on public.knowledge_content;
create policy content_read on public.knowledge_content for select to anon, authenticated
  using (status = 'ACTIVE' and (visibility = 'PUBLIC' or public.kh_ok(array['ADMIN','CONTRIBUTOR','VIEWER'])));

drop policy if exists content_insert on public.knowledge_content;
create policy content_insert on public.knowledge_content for insert to authenticated
  with check (
    public.kh_ok(array['ADMIN','CONTRIBUTOR'])
    and "createdBy" = public.kh_email()
    and (visibility = 'PRIVATE' or public.kh_ok(array['ADMIN']))
  );

drop policy if exists content_update on public.knowledge_content;
create policy content_update on public.knowledge_content for update to authenticated
  using (public.kh_ok(array['ADMIN']) or (public.kh_ok(array['CONTRIBUTOR']) and "createdBy" = public.kh_email()))
  with check (public.kh_ok(array['ADMIN']) or (public.kh_ok(array['CONTRIBUTOR']) and "createdBy" = public.kh_email()));

drop policy if exists files_read on public.stored_files;
create policy files_read on public.stored_files for select to anon, authenticated
  using (exists (
    select 1 from public.knowledge_content c
    where c."contentId" = stored_files."contentId" and c.status = 'ACTIVE'
      and (c.visibility = 'PUBLIC' or public.kh_ok(array['ADMIN','CONTRIBUTOR','VIEWER']))
  ));

drop policy if exists files_insert on public.stored_files;
create policy files_insert on public.stored_files for insert to authenticated
  with check (public.kh_ok(array['ADMIN','CONTRIBUTOR']) and "uploadedBy" = public.kh_email());

-- ---------------------------------------------------------------------
-- 4. Inventory tables (written only through kh_import_batch)
-- ---------------------------------------------------------------------
create table if not exists public.devices (
  "serialNumber" text primary key,
  "computerName" text not null default '',
  "ipAddress" text not null default '',
  "currentUser" text not null default '',
  "currentUserDisplayName" text not null default '',
  "adPath" text not null default '',
  "macAddress" text not null default '',
  ram text not null default '',
  model text not null default '',
  manufacturer text not null default '',
  os text not null default '',
  "osName" text not null default '',
  "osRelease" text not null default '',
  "osArchitecture" text not null default '',
  "adLastLogon" text not null default '',
  online text not null default '',
  "lastScan" text not null default '',
  "firstSeen" timestamptz not null default now(),
  "lastUpdated" timestamptz not null default now(),
  "sourceReport" text not null default ''
);
create index if not exists devices_name_idx on public.devices (lower("computerName"));

create table if not exists public.disks (
  "diskKey" text primary key,
  "serialNumber" text not null,
  "computerName" text not null default '',
  "physicalType" text not null default '',
  model text not null default '',
  "diskSerial" text not null default '',
  "sizeGB" text not null default '',
  "smartStatus" text not null default '',
  "healthStatus" text not null default '',
  "healthPercent" text not null default '',
  temperature text not null default '',
  "driveLetter" text not null default '',
  "lastScan" text not null default '',
  "sourceReport" text not null default '',
  active boolean not null default true
);
create index if not exists disks_serial_idx on public.disks ("serialNumber");

create table if not exists public.software (
  "softwareKey" text primary key,
  "serialNumber" text not null,
  "computerName" text not null default '',
  name text not null,
  version text not null default '',
  "scanDate" text not null default '',
  "lastSeen" timestamptz not null default now(),
  "presentInLatest" boolean not null default true,
  "sourceReport" text not null default ''
);
create index if not exists software_serial_idx on public.software ("serialNumber");

create table if not exists public.bitlocker (
  "recordId" uuid primary key default gen_random_uuid(),
  "serialNumber" text not null,
  "computerName" text not null default '',
  "currentUser" text not null default '',
  "displayName" text not null default '',
  "keyProtectorId" text not null,
  "recoveryPassword" text not null default '',
  "scanDate" text not null default '',
  "sourceReport" text not null default '',
  "lastUpdated" timestamptz not null default now(),
  unique ("serialNumber", "keyProtectorId")
);

create table if not exists public.drive_space (
  "recordId" uuid primary key default gen_random_uuid(),
  "serialNumber" text not null,
  "computerName" text not null default '',
  "driveLetter" text not null default '',
  "totalGB" text not null default '',
  "freeGB" text not null default '',
  "freePercent" text not null default '',
  "scanDate" text not null default '',
  "sourceReport" text not null default '',
  unique ("serialNumber", "driveLetter", "scanDate")
);

create table if not exists public.windows_details (
  "recordId" uuid primary key default gen_random_uuid(),
  "serialNumber" text not null,
  "computerName" text not null default '',
  "osName" text not null default '',
  release text not null default '',
  architecture text not null default '',
  "installedKeyText" text not null default '',
  "scanDate" text not null default '',
  "sourceReport" text not null default '',
  unique ("serialNumber", "scanDate")
);

create table if not exists public.computer_name_history (
  "historyId" uuid primary key default gen_random_uuid(),
  "serialNumber" text not null,
  "oldName" text not null default '',
  "newName" text not null default '',
  "changedAt" timestamptz not null default now(),
  "sourceReport" text not null default ''
);
create index if not exists name_history_serial_idx on public.computer_name_history ("serialNumber");

-- ---------------------------------------------------------------------
-- 5. Import / automation / audit tables
-- ---------------------------------------------------------------------
create table if not exists public.import_history (
  "importId" text primary key,
  "messageId" text not null default '',
  "attachmentName" text not null default '',
  "reportFamily" text not null default '',
  "ruleId" text not null default '',
  status text not null default '',
  "rowsRead" integer not null default 0,
  "rowsMerged" integer not null default 0,
  exceptions integer not null default 0,
  "processedAt" timestamptz not null default now(),
  "storagePath" text not null default ''
);

create table if not exists public.pdq_rules (
  "ruleId" uuid primary key default gen_random_uuid(),
  name text not null,
  enabled boolean not null default true,
  sender text not null default '',
  "subjectMode" text not null default 'CONTAINS',
  "subjectPattern" text not null,
  "attachmentRegex" text not null,
  "reportFamily" text not null default 'ARCHIVE_ONLY',
  "headerRow" integer not null default 1,
  "serialColumn" text not null default 'Serial',
  "columnMapJson" text not null default '{}',
  "groupHeaderMode" text not null default '',
  notes text not null default '',
  "createdAt" timestamptz not null default now(),
  "updatedAt" timestamptz not null default now()
);

create table if not exists public.processed_emails (
  "messageId" text not null,
  "attachmentKey" text not null,
  status text not null default '',
  "processedAt" timestamptz not null default now(),
  "ruleId" text not null default '',
  "attachmentName" text not null default '',
  primary key ("messageId", "attachmentKey")
);

create table if not exists public.import_exceptions (
  "exceptionId" uuid primary key default gen_random_uuid(),
  "messageId" text not null default '',
  "attachmentName" text not null default '',
  "reportFamily" text not null default '',
  "computerName" text not null default '',
  "serialNumber" text not null default '',
  reason text not null default '',
  "createdAt" timestamptz not null default now(),
  resolved boolean not null default false
);

create table if not exists public.audit_log (
  "auditId" uuid primary key default gen_random_uuid(),
  "timestamp" timestamptz not null default now(),
  "actorEmail" text not null default 'SYSTEM',
  action text not null,
  "entityType" text not null default '',
  "entityId" text not null default '',
  details text not null default '{}'
);
create index if not exists audit_ts_idx on public.audit_log ("timestamp" desc);

-- RLS: read policies per role; NO write policies for inventory (RPC only)
alter table public.devices enable row level security;
alter table public.disks enable row level security;
alter table public.software enable row level security;
alter table public.bitlocker enable row level security;
alter table public.drive_space enable row level security;
alter table public.windows_details enable row level security;
alter table public.computer_name_history enable row level security;
alter table public.import_history enable row level security;
alter table public.pdq_rules enable row level security;
alter table public.processed_emails enable row level security;
alter table public.import_exceptions enable row level security;
alter table public.audit_log enable row level security;

do $$
declare t text;
begin
  foreach t in array array['devices','disks','software','drive_space','windows_details','computer_name_history'] loop
    execute format('drop policy if exists %I on public.%I', t || '_read', t);
    execute format(
      'create policy %I on public.%I for select to authenticated using (public.kh_ok(array[''ADMIN'',''CONTRIBUTOR'',''VIEWER'']))',
      t || '_read', t);
  end loop;
  -- IT_TEAM (inventory.html): read-only on the device tables, nothing else
  foreach t in array array['devices','disks','software','drive_space','windows_details'] loop
    execute format('drop policy if exists %I on public.%I', t || '_read', t);
    execute format(
      'create policy %I on public.%I for select to authenticated using (public.kh_ok(array[''ADMIN'',''CONTRIBUTOR'',''VIEWER'',''IT_TEAM'']))',
      t || '_read', t);
  end loop;
end $$;

drop policy if exists bitlocker_read on public.bitlocker;
create policy bitlocker_read on public.bitlocker for select to authenticated
  using (public.kh_ok(array['ADMIN']));

drop policy if exists import_history_admin on public.import_history;
create policy import_history_admin on public.import_history for all to authenticated
  using (public.kh_ok(array['ADMIN'])) with check (public.kh_ok(array['ADMIN']));

drop policy if exists pdq_rules_admin on public.pdq_rules;
create policy pdq_rules_admin on public.pdq_rules for all to authenticated
  using (public.kh_ok(array['ADMIN'])) with check (public.kh_ok(array['ADMIN']));

drop policy if exists import_exceptions_admin on public.import_exceptions;
create policy import_exceptions_admin on public.import_exceptions for select to authenticated
  using (public.kh_ok(array['ADMIN']));

drop policy if exists audit_admin on public.audit_log;
create policy audit_admin on public.audit_log for select to authenticated
  using (public.kh_ok(array['ADMIN']));
-- processed_emails: no policies => only the service role (Edge Function) can touch it.

-- ---------------------------------------------------------------------
-- 6. RPC: audit, login, stats, user admin
-- ---------------------------------------------------------------------
create or replace function public.kh_audit(p_action text, p_type text, p_id text, p_details jsonb default '{}'::jsonb)
returns void language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null and not public.kh_is_service() then return; end if;
  insert into public.audit_log ("actorEmail", action, "entityType", "entityId", details)
  values (coalesce(public.kh_email(), 'SYSTEM'), p_action, coalesce(p_type, ''), coalesce(p_id, ''), coalesce(p_details, '{}'::jsonb)::text);
end $$;

create or replace function public.kh_login_done() returns void
language plpgsql security definer set search_path = public as $$
begin
  update public.profiles set "lastLogin" = now() where id = auth.uid();
  perform public.kh_audit('LOGIN', 'Session', auth.uid()::text, '{}'::jsonb);
end $$;

create or replace function public.kh_stats() returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.kh_ok(array['ADMIN','CONTRIBUTOR','VIEWER']) then
    raise exception 'Insufficient permissions.';
  end if;
  return jsonb_build_object(
    'devices', (select count(*) from public.devices),
    'content', (select count(*) from public.knowledge_content where status = 'ACTIVE'),
    'public',  (select count(*) from public.knowledge_content where status = 'ACTIVE' and visibility = 'PUBLIC'),
    'private', (select count(*) from public.knowledge_content where status = 'ACTIVE' and visibility = 'PRIVATE'),
    'users',   (select count(*) from public.profiles),
    'imports', (select count(*) from public.import_history),
    'apps',    (select count(*) from public.software),
    'disks',   (select count(*) from public.disks),
    'gmailRules', (select count(*) from public.pdq_rules where enabled)
  );
end $$;

create or replace function public.kh_admin_set_user_active(p_email text, p_active boolean) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.kh_ok(array['ADMIN']) then raise exception 'Insufficient permissions.'; end if;
  if lower(p_email) = public.kh_email() and not p_active then
    raise exception 'You cannot disable your own account.';
  end if;
  update public.profiles set active = p_active where email = lower(p_email);
  if not found then raise exception 'User not found'; end if;
  perform public.kh_audit('USER_STATUS', 'User', lower(p_email), jsonb_build_object('active', p_active));
end $$;

-- ---------------------------------------------------------------------
-- 7. RPC: import one batch of already-mapped rows (all report families)
--    Used by the browser (manual import) and by the gmail-intake Edge Function.
-- ---------------------------------------------------------------------
create or replace function public.kh_norm_serial(v text) returns text
language sql immutable as $$
  select case when upper(btrim(coalesce(v, ''))) in ('', 'INVALID', 'N/A', 'UNKNOWN')
              then '' else upper(btrim(v)) end;
$$;

create or replace function public.kh_import_batch(p_family text, p_rows jsonb, p_source text, p_msg text default 'MANUAL')
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_added int := 0; v_updated int := 0; v_exc int := 0; v_n int;
begin
  if not (public.kh_is_service() or public.kh_ok(array['ADMIN'])) then
    raise exception 'Insufficient permissions.';
  end if;
  if p_rows is null or jsonb_typeof(p_rows) <> 'array' then
    return jsonb_build_object('added', 0, 'updated', 0, 'exceptions', 0);
  end if;

  -- Wide staging set: every destination field any family may use
  create temp table if not exists kh_stage (
    ord bigint, sn text,
    "serialNumber" text, "computerName" text, "ipAddress" text, "currentUser" text,
    "currentUserDisplayName" text, "adPath" text, "macAddress" text, ram text, model text,
    manufacturer text, os text, "osName" text, "osRelease" text, "osArchitecture" text,
    "adLastLogon" text, online text, "lastScan" text, "physicalType" text, "diskSerial" text,
    "sizeGB" text, "smartStatus" text, health text, temperature text, "driveLetter" text,
    "displayName" text, "keyProtectorId" text, "recoveryPassword" text, "scanDate" text,
    release text, architecture text, "installedKeyText" text, "totalGB" text, "freeGB" text,
    "freePercent" text, name text, version text
  ) on commit drop;
  truncate kh_stage;

  insert into kh_stage
  select (row_number() over ())::bigint, public.kh_norm_serial(r."serialNumber"), r."serialNumber", r."computerName", r."ipAddress",
         r."currentUser", r."currentUserDisplayName", r."adPath", r."macAddress", r.ram, r.model,
         r.manufacturer, r.os, r."osName", r."osRelease", r."osArchitecture", r."adLastLogon", r.online,
         r."lastScan", r."physicalType", r."diskSerial", r."sizeGB", r."smartStatus", r.health,
         r.temperature, r."driveLetter", r."displayName", r."keyProtectorId", r."recoveryPassword",
         r."scanDate", r.release, r.architecture, r."installedKeyText", r."totalGB", r."freeGB",
         r."freePercent", r.name, r.version
  from jsonb_to_recordset(p_rows) as r(
    "serialNumber" text, "computerName" text, "ipAddress" text, "currentUser" text,
    "currentUserDisplayName" text, "adPath" text, "macAddress" text, ram text, model text,
    manufacturer text, os text, "osName" text, "osRelease" text, "osArchitecture" text,
    "adLastLogon" text, online text, "lastScan" text, "physicalType" text, "diskSerial" text,
    "sizeGB" text, "smartStatus" text, health text, temperature text, "driveLetter" text,
    "displayName" text, "keyProtectorId" text, "recoveryPassword" text, "scanDate" text,
    release text, architecture text, "installedKeyText" text, "totalGB" text, "freeGB" text,
    "freePercent" text, name text, version text);

  update kh_stage set
    "computerName" = btrim(coalesce("computerName", '')),
    "scanDate" = coalesce(nullif(btrim(coalesce("scanDate", '')), ''), now()::text) where true;

  -- ---------------- MASTER ----------------
  if p_family = 'MASTER' then
    insert into public.import_exceptions ("messageId","attachmentName","reportFamily","computerName","serialNumber",reason)
      select p_msg, p_source, p_family, coalesce("computerName",''), '', 'Missing/invalid Serial Number'
      from kh_stage where sn = '';
    get diagnostics v_exc = row_count;

    -- one row per serial per batch (last wins)
    create temp table kh_m on commit drop as
      select distinct on (sn) * from kh_stage where sn <> '' order by sn, ord desc;

    insert into public.computer_name_history ("serialNumber","oldName","newName","sourceReport")
      select m.sn, d."computerName", m."computerName", p_source
      from kh_m m join public.devices d on d."serialNumber" = m.sn
      where d."computerName" <> '' and m."computerName" <> '' and d."computerName" <> m."computerName";

    with up as (
      insert into public.devices as d (
        "serialNumber","computerName","ipAddress","currentUser","currentUserDisplayName","adPath","macAddress",
        ram,model,manufacturer,os,"osName","osRelease","osArchitecture","adLastLogon",online,"lastScan","sourceReport")
      select sn, coalesce("computerName",''), coalesce("ipAddress",''), coalesce("currentUser",''),
             coalesce("currentUserDisplayName",''), coalesce("adPath",''), coalesce("macAddress",''),
             coalesce(ram,''), coalesce(model,''), coalesce(manufacturer,''), coalesce(os,''), coalesce("osName",''),
             coalesce("osRelease",''), coalesce("osArchitecture",''), coalesce("adLastLogon",''), coalesce(online,''),
             coalesce("lastScan",''), p_source
      from kh_m
      on conflict ("serialNumber") do update set
        "computerName" = coalesce(nullif(excluded."computerName",''), d."computerName"),
        "ipAddress" = coalesce(nullif(excluded."ipAddress",''), d."ipAddress"),
        "currentUser" = coalesce(nullif(excluded."currentUser",''), d."currentUser"),
        "currentUserDisplayName" = coalesce(nullif(excluded."currentUserDisplayName",''), d."currentUserDisplayName"),
        "adPath" = coalesce(nullif(excluded."adPath",''), d."adPath"),
        "macAddress" = coalesce(nullif(excluded."macAddress",''), d."macAddress"),
        ram = coalesce(nullif(excluded.ram,''), d.ram),
        model = coalesce(nullif(excluded.model,''), d.model),
        manufacturer = coalesce(nullif(excluded.manufacturer,''), d.manufacturer),
        os = coalesce(nullif(excluded.os,''), d.os),
        "osName" = coalesce(nullif(excluded."osName",''), d."osName"),
        "osRelease" = coalesce(nullif(excluded."osRelease",''), d."osRelease"),
        "osArchitecture" = coalesce(nullif(excluded."osArchitecture",''), d."osArchitecture"),
        "adLastLogon" = coalesce(nullif(excluded."adLastLogon",''), d."adLastLogon"),
        online = coalesce(nullif(excluded.online,''), d.online),
        "lastScan" = coalesce(nullif(excluded."lastScan",''), d."lastScan"),
        "lastUpdated" = now(),
        "sourceReport" = excluded."sourceReport"
      returning (xmax = 0) as inserted
    )
    select count(*) filter (where inserted), count(*) filter (where not inserted) into v_added, v_updated from up;

  -- ---------------- BITLOCKER ----------------
  elsif p_family = 'BITLOCKER' then
    insert into public.import_exceptions ("messageId","attachmentName","reportFamily","computerName","serialNumber",reason)
      select p_msg, p_source, p_family, coalesce("computerName",''), sn,
             case when sn = '' then 'Missing/invalid Serial Number' else 'Missing KeyProtectorId' end
      from kh_stage where sn = '' or coalesce(btrim("keyProtectorId"), '') = '';
    get diagnostics v_exc = row_count;

    with up as (
      insert into public.bitlocker as b ("serialNumber","computerName","currentUser","displayName","keyProtectorId",
                                          "recoveryPassword","scanDate","sourceReport")
      select distinct on (sn, btrim("keyProtectorId")) sn, coalesce("computerName",''), coalesce("currentUser",''),
             coalesce("displayName",''), btrim("keyProtectorId"), coalesce("recoveryPassword",''), "scanDate", p_source
      from kh_stage where sn <> '' and coalesce(btrim("keyProtectorId"), '') <> ''
      order by sn, btrim("keyProtectorId"), ord desc
      on conflict ("serialNumber","keyProtectorId") do update set
        "computerName" = excluded."computerName", "currentUser" = excluded."currentUser",
        "displayName" = excluded."displayName", "recoveryPassword" = excluded."recoveryPassword",
        "scanDate" = excluded."scanDate", "sourceReport" = excluded."sourceReport", "lastUpdated" = now()
      returning (xmax = 0) as inserted
    )
    select count(*) filter (where inserted), count(*) filter (where not inserted) into v_added, v_updated from up;

  -- ---------------- DISK ----------------
  elsif p_family = 'DISK' then
    insert into public.import_exceptions ("messageId","attachmentName","reportFamily","computerName","serialNumber",reason)
      select p_msg, p_source, p_family, coalesce("computerName",''), '', 'Missing/invalid Serial Number'
      from kh_stage where sn = '';
    get diagnostics v_exc = row_count;

    with up as (
      insert into public.disks as k ("diskKey","serialNumber","computerName","physicalType",model,"diskSerial","sizeGB",
                                      "smartStatus","lastScan","sourceReport",active)
      select distinct on (key) key, sn, coalesce("computerName",''), coalesce("physicalType",''), coalesce(model,''),
             btrim(coalesce("diskSerial",'')), coalesce("sizeGB",''), coalesce("smartStatus",''), coalesce("lastScan",''),
             p_source, true
      from (
        select s.*, sn || '|' || case when btrim(coalesce("diskSerial",'')) <> ''
                                      then btrim("diskSerial")
                                      else coalesce(model,'') || '|' || coalesce("physicalType",'') end as key
        from kh_stage s where sn <> ''
      ) x order by key, ord desc
      on conflict ("diskKey") do update set
        "computerName" = coalesce(nullif(excluded."computerName",''), k."computerName"),
        "physicalType" = coalesce(nullif(excluded."physicalType",''), k."physicalType"),
        model = coalesce(nullif(excluded.model,''), k.model),
        "diskSerial" = coalesce(nullif(excluded."diskSerial",''), k."diskSerial"),
        "sizeGB" = coalesce(nullif(excluded."sizeGB",''), k."sizeGB"),
        "smartStatus" = coalesce(nullif(excluded."smartStatus",''), k."smartStatus"),
        "lastScan" = coalesce(nullif(excluded."lastScan",''), k."lastScan"),
        "sourceReport" = excluded."sourceReport", active = true
      returning (xmax = 0) as inserted
    )
    select count(*) filter (where inserted), count(*) filter (where not inserted) into v_added, v_updated from up;

  -- ---------------- DISK_HEALTH ----------------
  elsif p_family = 'DISK_HEALTH' then
    insert into public.import_exceptions ("messageId","attachmentName","reportFamily","computerName","serialNumber",reason)
      select p_msg, p_source, p_family, coalesce("computerName",''), '', 'Missing/invalid Serial Number'
      from kh_stage where sn = '';
    get diagnostics v_exc = row_count;

    with prep as (
      select s.*,
             coalesce((regexp_match(coalesce(health,''), '(\d+(?:\.\d+)?)\s*%'))[1], '') as pct,
             btrim(regexp_replace(coalesce(health,''), '\s*\d+(?:\.\d+)?\s*%', '')) as status,
             coalesce((regexp_match(coalesce(temperature,''), '-?\d+(?:\.\d+)?'))[1], '') as temp,
             btrim(coalesce("diskSerial",'')) as dser
      from kh_stage s where sn <> ''
    ), keyed as (
      select p.*,
             coalesce(
               (select k."diskKey" from public.disks k where k."serialNumber" = p.sn and k."diskSerial" = p.dser limit 1),
               p.sn || '|' || case when p.dser <> '' then p.dser else coalesce(p.model,'') || '|' end
             ) as key
      from prep p
    ), up as (
      insert into public.disks as k ("diskKey","serialNumber","computerName",model,"diskSerial","healthStatus",
                                      "healthPercent",temperature,"driveLetter","lastScan","sourceReport",active)
      select distinct on (key) key, sn, coalesce("computerName",''), coalesce(model,''), dser, status, pct, temp,
             coalesce("driveLetter",''), coalesce("lastScan",''), p_source, true
      from keyed order by key, ord desc
      on conflict ("diskKey") do update set
        "computerName" = coalesce(nullif(excluded."computerName",''), k."computerName"),
        model = coalesce(nullif(excluded.model,''), k.model),
        "diskSerial" = coalesce(nullif(excluded."diskSerial",''), k."diskSerial"),
        "healthStatus" = coalesce(nullif(excluded."healthStatus",''), k."healthStatus"),
        "healthPercent" = coalesce(nullif(excluded."healthPercent",''), k."healthPercent"),
        temperature = coalesce(nullif(excluded.temperature,''), k.temperature),
        "driveLetter" = coalesce(nullif(excluded."driveLetter",''), k."driveLetter"),
        "lastScan" = coalesce(nullif(excluded."lastScan",''), k."lastScan"),
        "sourceReport" = excluded."sourceReport", active = true
      returning (xmax = 0) as inserted
    )
    select count(*) filter (where inserted), count(*) filter (where not inserted) into v_added, v_updated from up;

  -- ---------------- WINDOWS_KEY ----------------
  elsif p_family = 'WINDOWS_KEY' then
    insert into public.import_exceptions ("messageId","attachmentName","reportFamily","computerName","serialNumber",reason)
      select p_msg, p_source, p_family, coalesce("computerName",''), '', 'Missing/invalid Serial Number'
      from kh_stage where sn = '';
    get diagnostics v_exc = row_count;

    with up as (
      insert into public.windows_details as w ("serialNumber","computerName","osName",release,architecture,
                                                "installedKeyText","scanDate","sourceReport")
      select distinct on (sn, "scanDate") sn, coalesce("computerName",''), coalesce("osName",''), coalesce(release,''),
             coalesce(architecture,''), coalesce("installedKeyText",''), "scanDate", p_source
      from kh_stage where sn <> '' order by sn, "scanDate", ord desc
      on conflict ("serialNumber","scanDate") do update set
        "computerName" = excluded."computerName", "osName" = excluded."osName", release = excluded.release,
        architecture = excluded.architecture, "installedKeyText" = excluded."installedKeyText",
        "sourceReport" = excluded."sourceReport"
      returning (xmax = 0) as inserted
    )
    select count(*) filter (where inserted), count(*) filter (where not inserted) into v_added, v_updated from up;

  -- ---------------- DRIVE_SPACE ----------------
  elsif p_family = 'DRIVE_SPACE' then
    create temp table kh_d on commit drop as
      with dev as (
        select lower(btrim("computerName")) as n, count(*) as cnt, min("serialNumber") as rsn
        from public.devices where btrim("computerName") <> '' group by 1
      )
      select s.*, case when s.sn <> '' then s.sn when dev.cnt = 1 then dev.rsn else null end as rsn
      from kh_stage s left join dev on dev.n = lower(s."computerName");

    insert into public.import_exceptions ("messageId","attachmentName","reportFamily","computerName","serialNumber",reason)
      select p_msg, p_source, p_family, coalesce("computerName",''), '', 'No unique Master match by Computer Name'
      from kh_d where rsn is null;
    get diagnostics v_exc = row_count;

    with up as (
      insert into public.drive_space as ds ("serialNumber","computerName","driveLetter","totalGB","freeGB","freePercent",
                                            "scanDate","sourceReport")
      select distinct on (rsn, coalesce("driveLetter",''), "scanDate") rsn, coalesce("computerName",''),
             coalesce("driveLetter",''), coalesce("totalGB",''), coalesce("freeGB",''), coalesce("freePercent",''),
             "scanDate", p_source
      from kh_d where rsn is not null order by rsn, coalesce("driveLetter",''), "scanDate", ord desc
      on conflict ("serialNumber","driveLetter","scanDate") do update set
        "computerName" = excluded."computerName", "totalGB" = excluded."totalGB", "freeGB" = excluded."freeGB",
        "freePercent" = excluded."freePercent", "sourceReport" = excluded."sourceReport"
      returning (xmax = 0) as inserted
    )
    select count(*) filter (where inserted), count(*) filter (where not inserted) into v_added, v_updated from up;

  -- ---------------- APPLICATIONS_GROUPED ----------------
  elsif p_family = 'APPLICATIONS_GROUPED' then
    -- "computerName" carries the group header; resolve only unique Master matches
    create temp table kh_a on commit drop as
      with dev as (
        select lower(btrim("computerName")) as n, count(*) as cnt, min("serialNumber") as rsn
        from public.devices where btrim("computerName") <> '' group by 1
      )
      select s.*, coalesce(dev.cnt, 0) as cnt, dev.rsn
      from kh_stage s left join dev on dev.n = lower(s."computerName")
      where coalesce(btrim(s.name), '') <> '';

    insert into public.import_exceptions ("messageId","attachmentName","reportFamily","computerName","serialNumber",reason)
      select p_msg, p_source, p_family, coalesce("computerName",''), '',
             case when coalesce("computerName",'') = '' then 'Grouped application row has no preceding computer-name group header'
                  when cnt = 0 then 'No unique Master match for computer "' || "computerName" || '"'
                  else 'Ambiguous Master match for computer "' || "computerName" || '"' end
      from kh_a where cnt <> 1;
    get diagnostics v_exc = row_count;

    with up as (
      insert into public.software as sw ("softwareKey","serialNumber","computerName",name,version,"scanDate","lastSeen",
                                          "presentInLatest","sourceReport")
      select distinct on (key) key, rsn, "computerName", btrim(name), btrim(coalesce(version,'')), "scanDate", now(), true, p_source
      from (
        select a.*, rsn || '|' || lower(btrim(name)) || '|' || lower(btrim(coalesce(version,''))) as key
        from kh_a a where cnt = 1
      ) x order by key, ord desc
      on conflict ("softwareKey") do update set
        "lastSeen" = now(), "presentInLatest" = true, "sourceReport" = excluded."sourceReport"
      returning (xmax = 0) as inserted
    )
    select count(*) filter (where inserted), count(*) filter (where not inserted) into v_added, v_updated from up;

  else
    raise exception 'Unsupported report family: %', p_family;
  end if;

  return jsonb_build_object('added', v_added, 'updated', v_updated, 'exceptions', v_exc);
end $$;

revoke all on function public.kh_import_batch(text, jsonb, text, text) from public, anon;
grant execute on function public.kh_import_batch(text, jsonb, text, text) to authenticated, service_role;

-- ---------------------------------------------------------------------
-- 8. Storage buckets + policies
-- ---------------------------------------------------------------------
insert into storage.buckets (id, name, public) values
  ('content-files', 'content-files', false),
  ('avatars',       'avatars',       false),
  ('branding',      'branding',      true),
  ('pdq-archive',   'pdq-archive',   false)
on conflict (id) do nothing;

-- content-files: upload by ADMIN/CONTRIBUTOR; read follows content visibility
drop policy if exists kh_cf_insert on storage.objects;
create policy kh_cf_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'content-files' and public.kh_ok(array['ADMIN','CONTRIBUTOR']));

drop policy if exists kh_cf_read on storage.objects;
create policy kh_cf_read on storage.objects for select to anon, authenticated
  using (bucket_id = 'content-files' and exists (
    select 1 from public.stored_files f
    join public.knowledge_content c on c."contentId" = f."contentId"
    where f."storagePath" = storage.objects.name and c.status = 'ACTIVE'
      and (c.visibility = 'PUBLIC' or public.kh_ok(array['ADMIN','CONTRIBUTOR','VIEWER']))
  ));

-- avatars: each user owns the folder named after their user id
drop policy if exists kh_av_all on storage.objects;
create policy kh_av_all on storage.objects for all to authenticated
  using (bucket_id = 'avatars' and (storage.foldername(name))[1] = auth.uid()::text)
  with check (bucket_id = 'avatars' and (storage.foldername(name))[1] = auth.uid()::text);

-- branding: public read (bucket is public), admin write
drop policy if exists kh_br_write on storage.objects;
create policy kh_br_write on storage.objects for all to authenticated
  using (bucket_id = 'branding' and public.kh_ok(array['ADMIN']))
  with check (bucket_id = 'branding' and public.kh_ok(array['ADMIN']));

-- pdq-archive: admin can archive manual imports and read; Edge Function uses the service role
drop policy if exists kh_pdq_admin on storage.objects;
create policy kh_pdq_admin on storage.objects for all to authenticated
  using (bucket_id = 'pdq-archive' and public.kh_ok(array['ADMIN']))
  with check (bucket_id = 'pdq-archive' and public.kh_ok(array['ADMIN']));

-- ---------------------------------------------------------------------
-- 9. Lock down default privileges (RLS does the rest)
-- ---------------------------------------------------------------------
revoke all on public.processed_emails from anon, authenticated;
revoke insert, update, delete on public.devices, public.disks, public.software, public.bitlocker,
  public.drive_space, public.windows_details, public.computer_name_history,
  public.import_exceptions, public.audit_log from authenticated, anon;
revoke all on public.devices, public.disks, public.software, public.bitlocker, public.drive_space,
  public.windows_details, public.computer_name_history, public.import_history, public.pdq_rules,
  public.import_exceptions, public.audit_log, public.profiles from anon;

-- ---------------------------------------------------------------------
-- 10. Function privileges (kh_ok / kh_email stay callable: RLS policies use them)
-- ---------------------------------------------------------------------
revoke execute on function public.kh_audit(text, text, text, jsonb), public.kh_login_done(),
  public.kh_stats(), public.kh_admin_set_user_active(text, boolean) from public, anon;
grant execute on function public.kh_audit(text, text, text, jsonb), public.kh_login_done(),
  public.kh_stats(), public.kh_admin_set_user_active(text, boolean) to authenticated, service_role;
revoke execute on function public.kh_handle_new_user(), public.kh_password_changed(),
  public.kh_content_guard() from public, anon, authenticated;

-- 11. Hourly Gmail intake (cron secret kept in Vault, no env secret needed)
-- create extension if not exists pg_net with schema extensions; create extension if not exists pg_cron with schema pg_catalog;
-- select vault.create_secret(encode(extensions.gen_random_bytes(32),'hex'),'kh_cron_secret');
-- function public.kh_cron_ok(text) (service_role only) compares the x-cron-secret header with that secret;
-- select cron.schedule('gmail-intake-hourly','0 * * * *', $$ select net.http_post(url:='https://<project>.supabase.co/functions/v1/gmail-intake', headers:=jsonb_build_object('Content-Type','application/json','x-cron-secret',(select decrypted_secret from vault.decrypted_secrets where name='kh_cron_secret')), body:='{}'::jsonb, timeout_milliseconds:=120000) $$);

-- ============ Device history & status (applied as migrations device_history_and_status + device_track_clock_ts) ============
alter table public.devices
  add column if not exists status text not null default 'ACTIVE' check (status in ('ACTIVE','MISSING','RETIRED')),
  add column if not exists "lastSeenInReport" timestamptz,
  add column if not exists "missingSince" timestamptz;
create index if not exists devices_status_idx on public.devices (status);
create table if not exists public.device_history (
  id bigint generated always as identity primary key,
  "serialNumber" text not null,
  "changedAt" timestamptz not null default now(),
  "eventType" text not null check ("eventType" in ('FIRST_SEEN','BASELINE','CHANGE','MISSING','RETURNED','RETIRED','REACTIVATED')),
  field text not null default '', "oldValue" text not null default '', "newValue" text not null default '', "sourceReport" text not null default ''
);
create index if not exists device_history_serial_idx on public.device_history ("serialNumber","changedAt" desc);
alter table public.device_history enable row level security;
create policy device_history_read on public.device_history for select to authenticated
  using (public.kh_ok(array['ADMIN','CONTRIBUTOR','VIEWER','IT_TEAM']));
-- Trigger kh_device_track (BEFORE INSERT/UPDATE on devices): logs FIRST_SEEN / CHANGE / RETURNED and sets lastSeenInReport.
-- RPCs: kh_now(), kh_mark_missing(run_started, min_ratio=0.8) [guarded], kh_admin_set_device_status(serial,status), kh_device_counts().
-- Full definitions live in the Supabase project (see migrations list).

-- ============ Scan schedule & notifications (migration scan_schedule_and_notifications) ============
-- settings keys: scan_mode (INTERVAL|DAILY|ONCE|OFF), scan_interval_minutes, scan_daily_time (Cairo), scan_once_at,
--   scan_lookback_days, scan_next_at, scan_last_at, scan_last_summary
-- table notifications (admin read/update); RPCs kh_scan_state, kh_save_scan_settings, kh_scan_claim, kh_scan_finish, kh_notify, kh_scan_due
-- pg_cron job 'gmail-intake-due' runs every 5 minutes and calls the Edge Function only when kh_scan_due() is true.

-- ---------------------------------------------------------------------------
-- Disk report merge (applied via migrations disk_report_schema_view_rules, kh_import_disk_merge)
--  * disks: + "typeInferred" boolean, + "pdqDiskId" text
--  * kh_import_disk(p_msg, p_source): DISK family import. Matches an existing disk by normalized serial,
--    then by prefix, then pairs NVMe hex ids 1:1 per device; skips size-0 (USB) rows; infers type from
--    the model when PDQ says Not Available/Unspecified; keeps CrystalDiskInfo serial as diskSerial.
--  * kh_import_batch: DISK branch now calls kh_import_disk.
--  * devices_v: hasSsd/hasHdd also use physicalType; diskAttention also flags smartStatus Pred Fail.
--  * pdq_rules: new DISK rule for "Hard Disk serial number reports not short by Group"; DISK_HEALTH
--    regex excludes "serial number reports".

-- ---------------------------------------------------------------------------
-- AD cleanup (migration ad_cleanup_tables_import_views)
--  * ad_stale: one row per computer name listed in the "Active directory Last Logon 35 days ago" report
--  * kh_import_ad_stale + kh_import_batch family 'AD_STALE' (key = lower(computer name))
--  * ad_stale_v: status LISTED = present in the latest imported report, CLEARED = only in older ones;
--    clearedLast = present in the report before the latest; kind WFH/WFS; matched to devices by name
--  * kh_ad_stale_summary(): counters for the AD Cleanup page
--  * pdq_rules: mail rule "Active.directory.Last.Logon.*" (same sender/subject as the MASTER rule)
