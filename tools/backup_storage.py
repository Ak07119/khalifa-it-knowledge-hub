#!/usr/bin/env python3
"""Download every Storage object (all buckets) into <dest>/<bucket>/<path>.
Usage: backup_storage.py <objects.tsv> <dest> ; env: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY
objects.tsv = lines of "bucket<TAB>object name". Exit code 1 if any file failed."""
import os, sys, urllib.parse, urllib.request, urllib.error

tsv, dest = sys.argv[1], sys.argv[2]
base = os.environ["SUPABASE_URL"].rstrip("/")
key = os.environ["SUPABASE_SERVICE_ROLE_KEY"]
ok = bad = nbytes = 0
errors = []
for line in open(tsv, encoding="utf-8"):
    line = line.rstrip("\n")
    if not line or "\t" not in line:
        continue
    bucket, name = line.split("\t", 1)
    if name.endswith("/.emptyFolderPlaceholder") or name == ".emptyFolderPlaceholder":
        continue
    url = "%s/storage/v1/object/%s/%s" % (base, urllib.parse.quote(bucket), urllib.parse.quote(name, safe="/"))
    out = os.path.join(dest, bucket, *name.split("/"))
    os.makedirs(os.path.dirname(out), exist_ok=True)
    try:
        req = urllib.request.Request(url, headers={"Authorization": "Bearer " + key, "apikey": key})
        with urllib.request.urlopen(req, timeout=120) as r, open(out, "wb") as f:
            while True:
                chunk = r.read(1 << 20)
                if not chunk:
                    break
                f.write(chunk); nbytes += len(chunk)
        ok += 1
    except Exception as e:  # keep going, report at the end
        bad += 1
        errors.append("%s/%s: %s" % (bucket, name, e))
print("storage files saved: %d (%.1f MB), failed: %d" % (ok, nbytes / 1048576, bad))
if errors:
    with open(os.path.join(dest, "STORAGE-ERRORS.txt"), "w", encoding="utf-8") as f:
        f.write("\n".join(errors) + "\n")
    sys.exit(1)
