#!/usr/bin/env python3
"""Upload the storage/ folder of a backup back into a Supabase project (all buckets, same paths).
Usage:  SUPABASE_URL=https://<ref>.supabase.co SUPABASE_SERVICE_ROLE_KEY=<key> python3 restore_storage.py <backup>/storage
Run it first on the newest *-with-files backup, then on every newer backup, oldest to newest
(files that exist already are replaced). The buckets must exist first (database/07-storage.sql).
Exit code 1 if any file failed."""
import mimetypes, os, sys, urllib.parse, urllib.request

src = sys.argv[1].rstrip("/")
base = os.environ["SUPABASE_URL"].rstrip("/")
key = os.environ["SUPABASE_SERVICE_ROLE_KEY"]
SKIP = {"README-STORAGE.txt", "ALL-FILES-LIST.tsv", "STORAGE-ERRORS.txt", "SKIPPED.txt", "NOT-INCLUDED.txt"}
ok = bad = 0
errors = []
for bucket in sorted(os.listdir(src)):
    bdir = os.path.join(src, bucket)
    if not os.path.isdir(bdir):
        continue  # the notes/lists at the top level of storage/
    for root, _, files in os.walk(bdir):
        for fn in sorted(files):
            full = os.path.join(root, fn)
            name = os.path.relpath(full, bdir).replace(os.sep, "/")
            if fn in SKIP and root == bdir:
                continue
            url = "%s/storage/v1/object/%s/%s" % (base, urllib.parse.quote(bucket), urllib.parse.quote(name, safe="/"))
            ctype = mimetypes.guess_type(fn)[0] or "application/octet-stream"
            try:
                with open(full, "rb") as f:
                    data = f.read()
                req = urllib.request.Request(url, data=data, method="POST", headers={
                    "Authorization": "Bearer " + key, "apikey": key, "Content-Type": ctype, "x-upsert": "true"})
                with urllib.request.urlopen(req, timeout=300) as r:
                    r.read()
                ok += 1
            except Exception as e:  # keep going, report at the end
                bad += 1
                errors.append("%s/%s: %s" % (bucket, name, e))
print("uploaded: %d, failed: %d" % (ok, bad))
for e in errors:
    print("  " + e)
sys.exit(1 if bad else 0)
