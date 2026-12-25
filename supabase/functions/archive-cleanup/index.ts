// Edge Function: archive-cleanup
// Daily (pg_cron "archive-cleanup") deletes raw report files from the "pdq-archive" bucket that are older than
// Settings "archive_keep_days" (Admin > Backups, default 60; 0 = keep forever) AND whose data is already in the
// database (latest import status IMPORTED / IMPORTED_WITH_EXCEPTIONS). Files that were only archived, failed or are
// still partial are never deleted. The original e-mails stay in Gmail. Keeps Storage (free plan: 1 GB) and the
// weekly backup zip from growing without limit.
// Auth: the cron shared secret (header x-cron-secret, same as gmail-intake). Body {"dryRun":true} only counts.
// deno-lint-ignore-file no-explicit-any
import { createClient } from "jsr:@supabase/supabase-js@2";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

Deno.serve(async (req) => {
  if (req.method !== "POST") return json({ error: "POST only" }, 405);
  const url = Deno.env.get("SUPABASE_URL")!;
  const service = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
  const admin = createClient(url, service, { auth: { persistSession: false } });

  const hdr = req.headers.get("x-cron-secret") || "";
  const envSecret = Deno.env.get("CRON_SECRET");
  let ok = !!envSecret && hdr === envSecret;
  if (!ok && hdr) {
    const { data } = await admin.rpc("kh_cron_ok", { p: hdr });
    ok = data === true;
  }
  if (!ok) return json({ error: "Unauthorized" }, 401);

  const body: any = await req.json().catch(() => ({}));
  const dry = body?.dryRun === true;
  let deleted = 0, bytes = 0, errors = 0, lastError = "", found = 0;
  try {
    for (let round = 0; round < 10; round++) {          // at most 10 x 500 files per day
      const { data: rows, error } = await admin.rpc("kh_archive_expired", { p_limit: 500 });
      if (error) throw new Error(error.message);
      const list = (rows || []) as { path: string; bytes: number }[];
      found += list.length;
      if (!list.length || dry) break;
      for (let i = 0; i < list.length; i += 100) {
        const part = list.slice(i, i + 100);
        const { data: gone, error: re } = await admin.storage.from("pdq-archive").remove(part.map((r) => r.path));
        if (re) { errors += part.length; lastError = re.message; continue; }
        const names = new Set((gone || []).map((g: any) => g.name));
        for (const r of part) if (names.has(r.path)) { deleted++; bytes += Number(r.bytes || 0); } else { errors++; lastError = "not deleted: " + r.path; }
      }
      if (errors) break;                                  // don't loop on files that refuse to go
      if (list.length < 500) break;
    }
  } catch (e) {
    errors++; lastError = String((e as Error).message || e);
  }
  if (!dry) await admin.rpc("kh_archive_cleanup_done", { p_deleted: deleted, p_bytes: bytes, p_errors: errors, p_error: lastError });
  return json({ dryRun: dry, eligible: found, deleted, mb: Math.round(bytes / 104857.6) / 10, errors, error: lastError });
});
