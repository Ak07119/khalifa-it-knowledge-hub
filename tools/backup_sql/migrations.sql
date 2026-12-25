-- generates 08-migration-history.sql : every database change ever applied, in order (reference / audit trail).
set search_path = pg_catalog, pg_temp;  -- so every name in the output is written in full (public.xxx)
select format(E'-- ===== %s  %s =====\n%s;\n', version, coalesce(name, ''), array_to_string(statements, E';\n'))
from supabase_migrations.schema_migrations order by version;
