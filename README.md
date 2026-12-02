# Khalifa IT Knowledge Hub

Static web app hosted on **GitHub Pages**, backed entirely by **Supabase** (Postgres, Auth, Storage, Edge Functions).
No Google Apps Script is used any more.

| Part | Where |
|---|---|
| UI | `index.html` (single page) |
| API layer (replaces `google.script.run`) | `api.js` |
| Public settings (Supabase URL + anon key) | `config.js` |
| Database, RLS, RPC, Storage buckets | `supabase/schema.sql` |
| Create users (admin only) | `supabase/functions/admin-users` |
| Gmail PDQ report intake | `supabase/functions/gmail-intake` |

Roles: `ADMIN`, `CONTRIBUTOR`, `VIEWER`. All permissions are enforced in the database with Row Level Security, not in the browser.

## One-time setup

### 1. Database (already applied to project `rbzfvvwuzvclkyprhwwi`)
`supabase/schema.sql` was applied as migrations. To rebuild elsewhere: run it in *SQL Editor*, then deploy both Edge Functions.

### 2. Auth settings (Supabase Dashboard > Authentication)
1. **Sign In / Providers > Email**: turn **off** "Allow new users to sign up".
2. Set minimum password length to **14**.

### 3. First admin
Dashboard > Authentication > Users > **Add user > Create new user**, tick *Auto Confirm User*.
The **first** user ever created becomes an active `ADMIN` automatically. Sign in on the site with it; add everybody else from *User Management* (they get a temporary password and must change it at first login).

### 4. Gmail intake (optional, replaces the Apps Script hourly trigger)
1. Google Cloud Console: create a project, enable **Gmail API**, create an **OAuth client ID**, and add `https://developers.google.com/oauthplayground` as an authorised redirect URI.
2. OAuth Playground (gear icon: *Use your own OAuth credentials*): authorise scope `https://www.googleapis.com/auth/gmail.readonly` with the mailbox that receives the PDQ reports, then *Exchange authorization code for tokens* and copy the **refresh token**.
3. Supabase Dashboard > Edge Functions > Secrets, add:
   `GMAIL_CLIENT_ID`, `GMAIL_CLIENT_SECRET`, `GMAIL_REFRESH_TOKEN`, `CRON_SECRET` (any long random string).
4. Enable the `pg_cron` and `pg_net` extensions, then schedule it hourly (replace `<CRON_SECRET>`):

```sql
select cron.schedule('gmail-intake-hourly', '0 * * * *', $$
  select net.http_post(
    url     := 'https://rbzfvvwuzvclkyprhwwi.supabase.co/functions/v1/gmail-intake',
    headers := jsonb_build_object('Content-Type','application/json','x-cron-secret','<CRON_SECRET>'),
    body    := '{}'::jsonb);
$$);
```
"Run now" in *Automation & Email* calls the same function with the admin's session.

## Notes
- Manual imports (CSV/XLS/XLSX) are parsed in the browser (SheetJS, loaded on demand) and merged by the `kh_import_batch` database function in batches. An import in progress is kept in memory: if you reload the page mid-import, just start it again (merges are idempotent).
- Files: attachments live in the private `content-files` bucket (5 MB limit in the UI), profile photos in `avatars`, the logo in the public `branding` bucket, archived reports in `pdq-archive`.
- Sessions sign out after 15 idle minutes (`IDLE_MINUTES` in `config.js`).
- The anon key in `config.js` is public by design. Never put the `service_role` key in the repo.
