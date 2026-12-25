-- generates 07-storage.sql : the storage buckets and their access policies, ready to run.
set search_path = pg_catalog, pg_temp;  -- so every name in the output is written in full (public.xxx)
select line from (
  select 1 as o, id as k, format('insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types) values (%L, %L, %s, %s, %s) on conflict (id) do update set public = excluded.public, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;',
         id, name, case when public then 'true' else 'false' end, coalesce(file_size_limit::text, 'null'), coalesce(quote_literal(allowed_mime_types::text) || '::text[]', 'null')) as line
  from storage.buckets
  union all
  select 2, tablename || '.' || policyname,
         format('drop policy if exists %I on %I.%I;', policyname, schemaname, tablename) || chr(10) ||
         format('create policy %I on %I.%I as %s for %s to %s', policyname, schemaname, tablename, lower(permissive), lower(cmd),
                (select string_agg(case when rn::text = 'public' then 'public' else quote_ident(rn::text) end, ', ') from unnest(roles) rn))
         || case when qual is not null then ' using (' || qual || ')' else '' end
         || case when with_check is not null then ' with check (' || with_check || ')' else '' end || ';'
  from pg_policies where schemaname = 'storage'
) x order by o, k;
