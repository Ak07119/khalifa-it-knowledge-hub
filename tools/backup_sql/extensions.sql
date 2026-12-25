-- generates 00-extensions.sql : every extension the project uses (plpgsql is built in)
set search_path = pg_catalog, pg_temp;  -- so every name in the output is written in full (public.xxx)
select format('create extension if not exists %I with schema %I;', e.extname, n.nspname)
from pg_extension e join pg_namespace n on n.oid = e.extnamespace
where e.extname <> 'plpgsql'
order by e.extname;
