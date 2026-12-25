-- generates 06-auth-triggers.sql : our triggers on Supabase's own tables (auth.users ...).
-- pg_dump --schema=public does not include them, but without them a new user gets no profile/role
-- and "must change password" never clears.
set search_path = pg_catalog, pg_temp;  -- so every name in the output is written in full (public.xxx)
select format('drop trigger if exists %I on %I.%I;', t.tgname, n.nspname, c.relname) || chr(10) || pg_get_triggerdef(t.oid) || ';'
from pg_trigger t
join pg_class c on c.oid = t.tgrelid join pg_namespace n on n.oid = c.relnamespace
join pg_proc p on p.oid = t.tgfoid join pg_namespace pn on pn.oid = p.pronamespace
where not t.tgisinternal and n.nspname not in ('public') and pn.nspname = 'public'
order by n.nspname, c.relname, t.tgname;
