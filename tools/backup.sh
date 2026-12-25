#!/usr/bin/env bash
# Khalifa IT Knowledge Hub - full backup: database (schema, data, users, privileges, auth triggers, storage policies, cron)
# + storage files (all of them weekly, new/changed ones in every other backup) + code with full git history -> one zip -> Google Drive.
# Runs from GitHub Actions (.github/workflows/backup.yml). All secrets come from environment variables.
# DRY_RUN=1 builds the zip structure only (no database, no upload) for local testing.
set -euo pipefail
# the runner ships PostgreSQL 16 tools; the server is 17, so use the 17 client we installed
[ -d /usr/lib/postgresql/17/bin ] && export PATH="/usr/lib/postgresql/17/bin:$PATH"

STAMP=$(TZ=Africa/Cairo date +%Y-%m-%d_%H%M)
KIND=with-files; [ "${INCLUDE_STORAGE:-1}" = "0" ] && KIND=db-only
NAME="Khalifa-Hub-Backup-$STAMP-$KIND"
TMP="${RUNNER_TEMP:-/tmp}"
WORK="$TMP/$NAME"; OUT="$TMP/backup-out"
PROJECT_URL="${SUPABASE_URL:-https://rbzfvvwuzvclkyprhwwi.supabase.co}"
KEEP_DAYS="${KEEP_DAYS:-30}"
INCLUDE_STORAGE="${INCLUDE_STORAGE:-1}"   # 0 = database + code only (files are saved weekly)
DRY="${DRY_RUN:-0}"
START=$(date +%s)
rm -rf "$WORK" "$OUT"; mkdir -p "$WORK/database" "$WORK/storage" "$WORK/code" "$OUT"
FAIL=0

if [ "$DRY" != "1" ]; then
  : "${SUPABASE_DB_URL:?SUPABASE_DB_URL secret is missing}"
  : "${GDRIVE_CLIENT_ID:?GDRIVE_CLIENT_ID secret is missing}"
  : "${GDRIVE_CLIENT_SECRET:?GDRIVE_CLIENT_SECRET secret is missing}"
  : "${GDRIVE_REFRESH_TOKEN:?GDRIVE_REFRESH_TOKEN secret is missing}"
fi

echo "== 1/5 code =="
git bundle create "$WORK/code/repo.bundle" --all
git archive --format=zip HEAD -o "$WORK/code/code-snapshot.zip"
cp RESTORE.md "$WORK/README-RESTORE.md"

NEWF=0
if [ "$DRY" != "1" ]; then
  echo "== 2/5 database =="
  PGOPTS=(--no-owner --no-privileges)
  Q=(psql "$SUPABASE_DB_URL" -v ON_ERROR_STOP=1 -qAt)
  gen() {  # gen <generator.sql> <output file> <title> : run a query from tools/backup_sql, its rows are ready-to-run SQL
    { echo "-- $3"; echo "-- generated $(TZ=Africa/Cairo date '+%Y-%m-%d %H:%M') (Cairo) by tools/backup_sql/$1"; echo; "${Q[@]}" -f "tools/backup_sql/$1"; } > "$WORK/database/$2"
  }
  gen extensions.sql 00-extensions.sql "Extensions the project uses. Run first."
  pg_dump "$SUPABASE_DB_URL" "${PGOPTS[@]}" --schema-only --schema=public -f "$WORK/database/01-schema-public.sql"
  # a new Supabase project already has the public schema: without this the restore stops at its first statement
  sed -i 's/^CREATE SCHEMA public;$/CREATE SCHEMA IF NOT EXISTS public;/' "$WORK/database/01-schema-public.sql"
  {
    echo "SET session_replication_role = replica;"
    pg_dump "$SUPABASE_DB_URL" "${PGOPTS[@]}" --data-only --schema=public --schema=auth \
      --exclude-table-data='auth.audit_log_entries' --exclude-table-data='auth.refresh_tokens' \
      --exclude-table-data='auth.sessions' --exclude-table-data='auth.one_time_tokens' \
      --exclude-table-data='auth.flow_state' --exclude-table-data='auth.schema_migrations' \
      --exclude-table-data='auth.instances' --exclude-table-data='auth.mfa_*'
  } > "$WORK/database/02-data-public-and-auth-users.sql"

  psql "$SUPABASE_DB_URL" -At -c "select format('select cron.schedule(%L, %L, %L);', jobname, schedule, command) from cron.job order by jobname" \
    > "$WORK/database/03-cron-jobs.sql"
  {
    echo "== Storage buckets =="; psql "$SUPABASE_DB_URL" -c "select id, name, public, file_size_limit, allowed_mime_types from storage.buckets order by 1"
    echo; echo "== Storage policies =="; psql "$SUPABASE_DB_URL" -c "select policyname, cmd, roles, qual, with_check from pg_policies where schemaname='storage' order by 1"
    echo; echo "== Extensions =="; psql "$SUPABASE_DB_URL" -c "select extname, extversion from pg_extension order by 1"
    echo; echo "== Vault secret names (values are NOT in the backup) =="; psql "$SUPABASE_DB_URL" -At -c "select name from vault.secrets order by 1"
    echo; echo "== Server =="; psql "$SUPABASE_DB_URL" -At -c "select version()"
  } > "$WORK/database/04-settings-reference.txt"
  gen privileges.sql    05-privileges.sql       "Who may call each function and read/write each table (exactly as in the live project). Run after 01 and 02."
  gen auth_triggers.sql 06-auth-triggers.sql    "Our triggers on Supabase's own tables (auth.users). Run after 02."
  gen storage.sql       07-storage.sql          "Storage buckets and their access policies. Run after 01."
  gen migrations.sql    08-migration-history.sql "Every database change ever applied, in order. Reference only - do NOT run it on a restored project."

  # every part must exist and have content, otherwise fail the run (the Hub then shows "Backup failed")
  for f in 00-extensions.sql 01-schema-public.sql 02-data-public-and-auth-users.sql 03-cron-jobs.sql 05-privileges.sql 06-auth-triggers.sql 07-storage.sql 08-migration-history.sql; do
    [ "$(grep -vc '^--\|^$' "$WORK/database/$f" || true)" -gt 0 ] || { echo "ERROR: database/$f is empty"; exit 1; }
  done
  ls -l "$WORK/database"

  # list of every storage file in the project (bucket, path, bytes, last change) - in every backup
  psql "$SUPABASE_DB_URL" -At -F $'\t' -c "select bucket_id, name from storage.objects where name is not null order by 1,2" > "$TMP/objects.tsv"
  { printf 'bucket\tpath\tbytes\tupdated_at\n'
    psql "$SUPABASE_DB_URL" -At -F $'\t' -c "select bucket_id, name, coalesce(metadata->>'size',''), coalesce(updated_at, created_at) from storage.objects where name is not null order by 1,2"
  } > "$WORK/storage/ALL-FILES-LIST.tsv"

  if [ "$INCLUDE_STORAGE" = "1" ]; then
    echo "== 3/5 storage files (all) =="
    cp "$TMP/objects.tsv" "$TMP/to-download.tsv"
  else
    # database-only backup: still save the files that were added or changed since the last full (-with-files) backup,
    # so nothing uploaded between two full backups can be lost.
    SINCE=$(psql "$SUPABASE_DB_URL" -At -c "select coalesce(max(\"at\" - make_interval(secs => seconds) - interval '15 minutes'), 'epoch'::timestamptz)::text from public.backup_log where storage and status = 'OK'")
    echo "== 3/5 storage files: only new or changed since $SINCE =="
    psql "$SUPABASE_DB_URL" -At -F $'\t' -c "select bucket_id, name from storage.objects where name is not null and coalesce(updated_at, created_at) > '$SINCE'::timestamptz order by 1,2" > "$TMP/to-download.tsv"
    {
      echo "This is a database-only backup. The storage/ folder holds ONLY the files added or changed since $SINCE,"
      echo "the start of the last full backup (the newest backup whose name ends with -with-files.zip)."
      echo "To get every file back: upload storage/ from that full backup first, then storage/ from each newer backup, oldest to newest."
      echo "ALL-FILES-LIST.tsv lists every file the project had when this backup ran."
    } > "$WORK/storage/README-STORAGE.txt"
  fi
  NEWF=$(grep -c . "$TMP/to-download.tsv" || true)
  if [ "$NEWF" -gt 0 ]; then
    if [ -n "${SUPABASE_SERVICE_ROLE_KEY:-}" ]; then
      SUPABASE_URL="$PROJECT_URL" python3 tools/backup_storage.py "$TMP/to-download.tsv" "$WORK/storage" || FAIL=1
    else
      echo "SUPABASE_SERVICE_ROLE_KEY not set - storage files skipped" | tee "$WORK/storage/SKIPPED.txt"; FAIL=1
    fi
  else
    echo "no new storage files"
  fi
fi

echo "== 4/5 manifest =="
{
  echo "Khalifa IT Knowledge Hub - backup"
  echo "Created (Cairo): $(TZ=Africa/Cairo date '+%Y-%m-%d %H:%M')"
  echo "Git commit: $(git rev-parse HEAD)"
  echo "Supabase project: $PROJECT_URL"
  echo "How to restore: see README-RESTORE.md"
  echo
  echo "Row counts (compare after a restore):"
  if [ "$DRY" != "1" ]; then
    psql "$SUPABASE_DB_URL" -At -F ' : ' -c "select table_name, (xpath('/row/c/text()', query_to_xml(format('select count(*) as c from %I.%I', table_schema, table_name), false, true, '')))[1]::text from information_schema.tables where table_schema='public' and table_type='BASE TABLE' order by 1"
    echo "auth users : $(psql "$SUPABASE_DB_URL" -At -c 'select count(*) from auth.users')"
    echo "storage files in the project : $(grep -c . "$TMP/objects.tsv" || true)  (in this zip: $([ "$INCLUDE_STORAGE" = "1" ] && echo "all of them" || echo "$NEWF new or changed - the rest are in the latest -with-files.zip"))"
  else echo "(dry run)"; fi
} > "$WORK/MANIFEST.txt"

echo "== 5/5 zip + upload =="
ZIP="$OUT/$NAME.zip"
if [ -n "${BACKUP_ZIP_PASSWORD:-}" ]; then
  (cd "$TMP" && 7z a -tzip -mem=AES256 -p"$BACKUP_ZIP_PASSWORD" -bso0 -bsp0 "$ZIP" "$NAME")
else
  echo "NOTE: BACKUP_ZIP_PASSWORD is not set - the zip is NOT encrypted (protected only by the Google Drive account)."
  (cd "$TMP" && zip -rq "$ZIP" "$NAME")
fi
ls -l "$ZIP"
if [ "$DRY" = "1" ]; then echo "dry run done: $ZIP"; exit 0; fi

export RCLONE_CONFIG_GD_TYPE=drive RCLONE_CONFIG_GD_CLIENT_ID="$GDRIVE_CLIENT_ID" RCLONE_CONFIG_GD_CLIENT_SECRET="$GDRIVE_CLIENT_SECRET" RCLONE_CONFIG_GD_SCOPE=drive.file
export RCLONE_CONFIG_GD_TOKEN="{\"access_token\":\"\",\"token_type\":\"Bearer\",\"refresh_token\":\"$GDRIVE_REFRESH_TOKEN\",\"expiry\":\"2000-01-01T00:00:00Z\"}"
DEST="GD:Khalifa-Hub-Backups"
rclone mkdir "$DEST"
rclone copy "$ZIP" "$DEST"
want=$(stat -c %s "$ZIP")
got=$(rclone lsjson "$DEST" --files-only | python3 -c "import sys,json; n='$NAME.zip'; print(next((f['Size'] for f in json.load(sys.stdin) if f['Name']==n), -1))")
if [ "$want" != "$got" ]; then echo "UPLOAD CHECK FAILED (local $want, drive $got)"; exit 1; fi
echo "uploaded and verified: $NAME.zip ($want bytes)"
rclone delete "$DEST" --min-age "${KEEP_DAYS}d" --include "Khalifa-Hub-Backup-*.zip"

# tell the Hub (backup log + dashboard)
DBMB=$(du -m "$WORK/database/02-data-public-and-auth-users.sql" | cut -f1); STMB=$(du -sm "$WORK/storage" | cut -f1)
STATUS=OK; ERR=""
if [ "$FAIL" != "0" ]; then STATUS=PARTIAL; ERR="Some storage files could not be saved (see STORAGE-ERRORS.txt inside the zip)."; fi
STORAGE=false; [ "$INCLUDE_STORAGE" = "1" ] && STORAGE=true
if [ -n "${SUPABASE_SERVICE_ROLE_KEY:-}" ]; then
  curl -sS -o /dev/null -w "log saved in the Hub: HTTP %{http_code}\n" -X POST "$PROJECT_URL/rest/v1/rpc/kh_backup_finish" \
    -H "apikey: $SUPABASE_SERVICE_ROLE_KEY" -H "Authorization: Bearer $SUPABASE_SERVICE_ROLE_KEY" -H "Content-Type: application/json" \
    -d "$(jq -n --arg st "$STATUS" --arg f "$NAME.zip" --argjson b "$want" --argjson s "$STORAGE" --argjson sec "$(( $(date +%s) - START ))" --argjson db "$DBMB" --argjson sm "$STMB" --argjson nf "$NEWF" --arg parts "$(ls "$WORK/database" | tr '\n' ' ')" --arg e "$ERR" \
      '{p_status:$st,p_file:$f,p_bytes:$b,p_storage:$s,p_seconds:$sec,p_details:{dbMb:$db,storageMb:$sm,files:$nf,parts:($parts|rtrimstr(" "))},p_error:$e}')" || true
fi
echo "done: $STATUS"
