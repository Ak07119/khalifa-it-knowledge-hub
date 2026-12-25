-- generates 05-privileges.sql : who may call each function / read or write each table.
-- pg_dump runs with --no-privileges (its default-privilege lines fail on a new Supabase project),
-- and a new project grants EXECUTE on every new function to anon/authenticated, so this file puts back
-- every REVOKE/GRANT exactly as it is now.
set search_path = pg_catalog, pg_temp;  -- so every name in the output is written in full (public.xxx)
with f as (
  select format('%I.%I(%s)', n.nspname, p.proname, pg_get_function_identity_arguments(p.oid)) as obj,
         case p.prokind when 'p' then 'PROCEDURE' else 'FUNCTION' end as kw,
         coalesce(p.proacl, acldefault('f'::"char", p.proowner)) as acl
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public' and p.prokind in ('f','p')
    and not exists (select 1 from pg_depend d where d.classid = 'pg_proc'::regclass and d.objid = p.oid and d.deptype = 'e')
), t as (
  select c.oid, format('%I.%I', n.nspname, c.relname) as obj,
         case c.relkind when 'S' then 'SEQUENCE' else 'TABLE' end as kw,
         coalesce(c.relacl, acldefault((case c.relkind when 'S' then 's' else 'r' end)::"char", c.relowner)) as acl
  from pg_class c join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public' and c.relkind in ('r','p','v','m','f','S')
    and not exists (select 1 from pg_depend d where d.classid = 'pg_class'::regclass and d.objid = c.oid and d.deptype = 'e')
), lines as (
  select 1 as grp, obj, 0 as o, format('revoke all on %s %s from public, anon, authenticated, service_role;', kw, obj) as line from f
  union all
  select 1, f.obj, 1, format('grant execute on %s %s to %s;', f.kw, f.obj, case when a.grantee = 0 then 'public' else quote_ident(rl.rolname) end)
  from f cross join lateral aclexplode(f.acl) a left join pg_roles rl on rl.oid = a.grantee
  where a.privilege_type = 'EXECUTE' and (a.grantee = 0 or rl.rolname in ('anon','authenticated','service_role'))
  union all
  select 2, obj, 0, format('revoke all on %s %s from public, anon, authenticated, service_role;', kw, obj) from t
  union all
  select 2, t.obj, 1, format('grant %s on %s %s to %s;', string_agg(a.privilege_type, ', ' order by a.privilege_type), t.kw, t.obj,
                               case when a.grantee = 0 then 'public' else quote_ident(rl.rolname) end)
  from t cross join lateral aclexplode(t.acl) a left join pg_roles rl on rl.oid = a.grantee
  where a.grantee = 0 or rl.rolname in ('anon','authenticated','service_role')
  group by t.obj, t.kw, a.grantee, rl.rolname
  union all
  select 3, t.obj, 2, format('grant %s (%I) on table %s to %s;', a.privilege_type, at.attname, t.obj,
                               case when a.grantee = 0 then 'public' else quote_ident(rl.rolname) end)
  from t join pg_attribute at on at.attrelid = t.oid and at.attnum > 0 and not at.attisdropped and at.attacl is not null
  cross join lateral aclexplode(at.attacl) a left join pg_roles rl on rl.oid = a.grantee
  where a.grantee = 0 or rl.rolname in ('anon','authenticated','service_role')
)
select line from lines order by grp, obj, o, line;
