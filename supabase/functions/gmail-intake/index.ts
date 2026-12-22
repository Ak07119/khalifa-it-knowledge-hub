// Edge Function: gmail-intake
// Scans the owner's Gmail for PDQ report attachments that match the enabled rules
// (Admin > Automation), archives them to Storage and merges them into the database.
// Replaces EmailIntake.gs (Apps Script + GmailApp).
//
// Required secrets (Supabase > Edge Functions > Secrets):
//   GMAIL_CLIENT_ID, GMAIL_CLIENT_SECRET, GMAIL_REFRESH_TOKEN   (scope: gmail.readonly)
//   CRON_SECRET   (any long random string; used by the hourly pg_cron call)
// deno-lint-ignore-file no-explicit-any
import { createClient } from "jsr:@supabase/supabase-js@2";
import * as XLSX from "npm:xlsx@0.18.5";
import { xlsxRows } from "./xlsx-stream.ts";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-cron-secret",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

const TIME_BUDGET_MS = 110_000; // stay under the Edge Function wall-clock limit; the next run continues
const IMPORTABLE = ["csv", "xls", "xlsx"];
const BATCH = 500;
const CHUNK_ROWS = 50_000; // APPLICATIONS (very large) reports are imported in slices of this many rows per invocation (Edge CPU limit)

// ---------------------------------------------------------------- helpers (mirror api.js)
const ext = (n: string) => String(n || "").split(".").pop()!.toLowerCase();
const normHeader = (v: unknown) =>
  String(v == null ? "" : v).trim().replace(/^PowerShell\s*\([^)]*\)\s*/i, "").replace(/\s+/g, " ").toLowerCase();
function buildMap(map: Record<string, string>) {
  const o: Record<string, string> = {};
  Object.keys(map || {}).forEach((k) => (o[normHeader(k)] = map[k]));
  return o;
}
function cellStr(v: unknown): string {
  if (v === null || v === undefined) return "";
  if (v instanceof Date) return isNaN(v.getTime()) ? "" : v.toISOString().slice(0, 19);
  return String(v);
}
function parseGrid(bytes: Uint8Array, fileName: string): string[][] {
  let wb: any;
  if (ext(fileName) === "csv") {
    let text = new TextDecoder("utf-8").decode(bytes);
    if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
    wb = XLSX.read(text, { type: "string", raw: true, dense: true });
  } else {
    wb = XLSX.read(bytes, { type: "array", cellDates: true, dense: true, sheets: 0, cellFormula: false, cellHTML: false, cellNF: false, cellStyles: false, cellText: false });
  }
  const ws = wb.Sheets[wb.SheetNames[0]];
  if (!ws) return [];
  return (XLSX.utils.sheet_to_json(ws, { header: 1, raw: true, defval: "", blankrows: true }) as any[][])
    .map((r) => r.map(cellStr));
}
// Shift schedule workbooks can start with chart sheets: use the sheet that holds the "Date" header
// (prefer the one named in the file name, e.g. "December 2026", then the first visible one).
function parseShiftGrid(bytes: Uint8Array, fileName: string): string[][] {
  if (ext(fileName) === "csv") return parseGrid(bytes, fileName);
  const wb: any = XLSX.read(bytes, { type: "array", cellDates: true, dense: true, cellFormula: false, cellHTML: false, cellNF: false, cellStyles: false, cellText: false });
  const norm = (x: string) => String(x || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  const base = norm(String(fileName || "").replace(/\.[^.]+$/, ""));
  const cands: any[] = [];
  (wb.SheetNames || []).forEach((n: string, i: number) => {
    try {
      const ws = wb.Sheets[n];
      if (!ws || ws["!type"] === "chart") return;
      const rows = (XLSX.utils.sheet_to_json(ws, { header: 1, raw: true, defval: "", blankrows: true }) as any[][]).map((r) => r.map(cellStr));
      if (!rows.slice(0, 15).some((r) => /^\s*date/i.test(String((r && r[0]) || "")))) return;
      const hidden = !!(wb.Workbook && wb.Workbook.Sheets && wb.Workbook.Sheets[i] && wb.Workbook.Sheets[i].Hidden);
      cands.push({ rows, hidden, inName: !!norm(n) && base.includes(norm(n)) });
    } catch { /* skip unreadable sheet */ }
  });
  const c = cands.find((x) => x.inName && !x.hidden) || cands.find((x) => !x.hidden) || cands[0];
  return c ? c.rows : [];
}
const rowEmpty = (row: string[]) => !row || row.every((v) => v === "" || v == null);

function ruleMatches(r: any, from: string, subject: string, name: string): boolean {
  if (r.sender && !from.toLowerCase().includes(String(r.sender).toLowerCase())) return false;
  const s = String(subject || "");
  if (r.subjectMode === "EXACT" ? s !== r.subjectPattern : !s.toLowerCase().includes(String(r.subjectPattern).toLowerCase())) return false;
  try { return new RegExp(r.attachmentRegex, "i").test(name); } catch { return false; }
}

function b64urlToBytes(s: string): Uint8Array {
  const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/"));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

// ---------------------------------------------------------------- Gmail
async function accessToken(): Promise<string> {
  const id = Deno.env.get("GMAIL_CLIENT_ID"), secret = Deno.env.get("GMAIL_CLIENT_SECRET"), refresh = Deno.env.get("GMAIL_REFRESH_TOKEN");
  if (!id || !secret || !refresh) throw new Error("Gmail secrets are not configured (GMAIL_CLIENT_ID / GMAIL_CLIENT_SECRET / GMAIL_REFRESH_TOKEN).");
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: id, client_secret: secret, refresh_token: refresh, grant_type: "refresh_token" }),
  });
  const j = await res.json();
  if (!res.ok || !j.access_token) throw new Error("Gmail authorization failed: " + (j.error_description || j.error || res.status));
  return j.access_token;
}
async function gmail(token: string, path: string): Promise<any> {
  const res = await fetch("https://gmail.googleapis.com/gmail/v1/users/me/" + path, { headers: { Authorization: "Bearer " + token } });
  if (!res.ok) throw new Error("Gmail API " + res.status + ": " + (await res.text()).slice(0, 200));
  return res.json();
}
function collectAttachments(part: any, out: any[]) {
  if (!part) return;
  const disp = (part.headers || []).find((h: any) => h.name.toLowerCase() === "content-disposition")?.value || "";
  const inlineImage = /^inline/i.test(disp) && String(part.mimeType || "").startsWith("image/");
  if (part.filename && part.body?.attachmentId && !inlineImage) {
    out.push({ filename: part.filename, attachmentId: part.body.attachmentId, size: part.body.size || 0 });
  }
  (part.parts || []).forEach((p: any) => collectAttachments(p, out));
}

// Default column maps (used when a rule has an empty column map)
const DEFAULT_MAPS: Record<string, Record<string,string>> = {"MASTER":{"Computer Serial Number":"serialNumber","Computer Name":"computerName","Computer IP Address":"ipAddress","Computer Current User Name":"currentUser","Computer Current User Display Name":"currentUserDisplayName","Computer AD Path":"adPath","Computer MAC Address":"macAddress","Computer Model":"model","Computer Manufacturer":"manufacturer","Computer O/S":"os","Computer SP / Release":"osRelease","Computer Online":"online","Computer Successful Scan Date":"lastScan","Computer AD Last Logon":"adLastLogon","Computer O/S Name":"osName","Computer Memory":"ram","Computer TPM State":"tpmState","Computer TPM Version":"tpmVersion","Computer O/S Architecture":"osArchitecture"},"BITLOCKER":{"Computer Serial Number":"serialNumber","Computer Name":"computerName","Computer Current User Name":"currentUser","Computer Current User Display Name":"displayName","PowerShell (Bitlocker Recovery Password) KeyProtectorId":"keyProtectorId","PowerShell (Bitlocker Recovery Password) RecoveryPassword":"recoveryPassword","Computer Successful Scan Date":"scanDate"},"DISK":{"Computer Serial Number":"serialNumber","Computer Name":"computerName","Disk Drive Physical Disk Type":"physicalType","Disk Drive Model":"model","Disk Drive Serial Number":"diskSerial","Disk Drive Size GB":"sizeGB","Disk Drive SMART Status":"smartStatus","Computer Successful Scan Date":"lastScan"},"DISK_HEALTH":{"Computer Serial Number":"serialNumber","Computer Name":"computerName","PowerShell (Disk Health Percentage) Model":"model","PowerShell (Disk Health Percentage) Serial":"diskSerial","PowerShell (Disk Health Percentage) Health":"health","PowerShell (Disk Health Percentage) Temp":"temperature","PowerShell (Disk Health Percentage) Letter":"driveLetter","Computer Successful Scan Date":"lastScan"},"WINDOWS_KEY":{"Computer Serial Number":"serialNumber","Computer Name":"computerName","Computer O/S Name":"osName","Computer SP / Release":"release","Computer O/S Architecture":"architecture","PowerShell (Get insatlled windows key) String":"installedKeyText","Computer Successful Scan Date":"scanDate"},"DRIVE_SPACE":{"Computer Name":"computerName","Computer Successful Scan Date":"scanDate","Logical Disk Device":"driveLetter","Logical Disk Size GB":"totalGB","Logical Disk Free Space GB":"freeGB","Logical Disk Free %":"freePercent"},"APPLICATIONS_GROUPED":{},"APPLICATIONS":{"Computer Name":"computerName","Name":"name","Computer Serial Number":"serialNumber","Application Version":"version","Computer Successful Scan Date":"scanDate"},"ARCHIVE_ONLY":{}};

// ---------------------------------------------------------------- import
async function importRows(admin: any, rule: any, grid: AsyncIterable<string[]> | Iterable<string[]>, source: string, msgId: string, maxRows = 0) {
  const family = rule.reportFamily;
  let added = 0, updated = 0, exceptions = 0, read = 0, done = true, nextRow = 0;
  let runStart: string | null = null;
  if (family === "MASTER") { const t = await admin.rpc("kh_now"); runStart = t.data || null; }
  const flush = async (rows: any[]) => {
    if (!rows.length) return;
    const { data, error } = await admin.rpc("kh_import_batch", { p_family: family, p_rows: rows, p_source: source, p_msg: msgId });
    if (error) throw new Error(error.message);
    added += Number(data.added || 0); updated += Number(data.updated || 0); exceptions += Number(data.exceptions || 0);
  };
  let map: Record<string, string> = {};
  try {
    let raw = JSON.parse(rule.columnMapJson || "{}");
    if (!raw || !Object.keys(raw).length) raw = DEFAULT_MAPS[family] || {};
    map = buildMap(raw);
  } catch { throw new Error("Rule column map is not valid JSON."); }

  let rows: any[] = [];
  if (family === "APPLICATIONS_GROUPED") {
    let group = "";
    for await (const row of grid) {
      if (rowEmpty(row)) continue;
      const first = String(row[0] || "").trim();
      if (normHeader(first) === "name") continue;
      if (first && row.slice(1).every((v) => v === "" || v == null)) { group = first; continue; }
      if (!first) continue;
      read++;
      rows.push({ computerName: group, name: first, version: row[1] || "", scanDate: row[2] || "" });
      if (rows.length >= 1000) { await flush(rows); rows = []; }
    }
  } else {
    const hr = Math.max(1, Number(rule.headerRow || 1));
    let heads: string[] = [], cols: (string | undefined)[] = [], idx = 0;
    const batchSize = maxRows > 0 ? 1000 : BATCH;
    for await (const row of grid) {
      idx++;
      if (idx < hr) continue;
      if (idx === hr) { heads = (row || []).map((x) => String(x || "").trim()); cols = heads.map((h) => map[normHeader(h)]); continue; }
      if (rowEmpty(row)) continue;
      read++;
      const o: Record<string, string> = {};
      for (let c = 0; c < cols.length; c++) { const d = cols[c]; if (d) o[d] = row[c] == null ? "" : row[c]; }
      rows.push(o);
      if (rows.length >= batchSize) { await flush(rows); rows = []; }
      if (maxRows > 0 && read >= maxRows) { done = false; nextRow = idx; break; }
    }
    if (done) nextRow = idx;
  }
  await flush(rows);
  if (family === "MASTER" && runStart) {
    // devices missing from this full report are flagged MISSING (never deleted); guarded against partial reports
    const { error } = await admin.rpc("kh_mark_missing", { p_run_started: runStart });
    if (error) console.error("kh_mark_missing failed:", error.message);
  }
  return { read, merged: added + updated, exceptions, done, nextRow };
}

// ---------------------------------------------------------------- main
Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  const started = Date.now();
  try {
    const url = Deno.env.get("SUPABASE_URL")!;
    const anon = Deno.env.get("SUPABASE_ANON_KEY")!;
    const service = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
    const admin = createClient(url, service, { auth: { persistSession: false } });

    // auth: hourly cron (shared secret) OR an active ADMIN's session
    const cronSecret = Deno.env.get("CRON_SECRET");
    const hdrSecret = req.headers.get("x-cron-secret") || "";
    let cronOk = !!cronSecret && hdrSecret === cronSecret;
    if (!cronOk && hdrSecret) {
      const { data: ok } = await admin.rpc("kh_cron_ok", { p: hdrSecret });
      cronOk = ok === true;
    }
    if (!cronOk) {
      const userClient = createClient(url, anon, { global: { headers: { Authorization: req.headers.get("Authorization") ?? "" } } });
      const { data: { user } } = await userClient.auth.getUser();
      if (!user) return json({ error: "Unauthorized" }, 401);
      const { data: prof } = await admin.from("profiles").select("role,active,mustChangePassword").eq("id", user.id).maybeSingle();
      if (!prof || !prof.active || prof.mustChangePassword || prof.role !== "ADMIN") return json({ error: "Insufficient permissions." }, 403);
    }

    const reqBody: any = await req.json().catch(() => ({}));
    let lookbackDays = 14;
    if (reqBody?.scheduled) {
      // scheduled run: claim this slot and set the next scan time (kept in Settings > Automation)
      const { data: cl } = await admin.rpc("kh_scan_claim");
      if (cl?.lookbackDays) lookbackDays = Number(cl.lookbackDays);
    } else {
      const { data: lb } = await admin.from("settings").select("value").eq("key", "scan_lookback_days").maybeSingle();
      const n = Number(lb?.value); if (n >= 1 && n <= 90) lookbackDays = n;
    }

    const { data: rules, error: rulesErr } = await admin.from("pdq_rules").select("*").eq("enabled", true);
    if (rulesErr) throw new Error(rulesErr.message);
    const summary: any = { scannedThreads: 0, matchedAttachments: 0, processed: 0, skipped: 0, errors: 0, remaining: 0, message: "", imported: [] as any[], failed: [] as string[] };
    if (!rules || !rules.length) {
      summary.message = "No enabled email rules.";
      await admin.rpc("kh_scan_finish", { p_summary: { ...summary, imported: [], failed: [], manual: !reqBody?.scheduled } });
      return json(summary);
    }

    const token = await accessToken();
    const senders = [...new Set(rules.map((r: any) => String(r.sender || "").trim().replace(/[^\w.@+-]/g, "")).filter(Boolean))];
    const anySender = rules.some((r: any) => !String(r.sender || "").trim());
    let gq = `newer_than:${lookbackDays}d has:attachment`;
    if (!anySender && senders.length) gq += " from:(" + senders.join(" OR ") + ")";
    const list = await gmail(token, "messages?" + new URLSearchParams({ q: gq, maxResults: "50" }));
    const ids: string[] = (list.messages || []).map((m: any) => m.id);
    summary.scannedThreads = ids.length;

    const { data: done } = ids.length
      ? await admin.from("processed_emails").select("messageId,attachmentKey,status,nextRow").in("messageId", ids)
      : { data: [] as any[] };
    const processed = new Set((done || []).filter((r: any) => r.status !== "ERROR" && r.status !== "PARTIAL").map((r: any) => r.messageId + "|" + r.attachmentKey));
    const partial = new Map<string, number>(); // large reports imported in slices: next row to import
    for (const r of (done || [])) if (r.status === "PARTIAL") partial.set(r.messageId + "|" + r.attachmentKey, Number(r.nextRow || 0));
    let needChain = false, heavyDone = false;

    const seen = new Set<string>(); // newest-first: one import per rule+file name (snapshot reports)
    for (const id of ids) {
      if (Date.now() - started > TIME_BUDGET_MS) { summary.remaining++; continue; }
      const msg = await gmail(token, `messages/${id}?format=full`);
      const hdr = (n: string) => (msg.payload?.headers || []).find((h: any) => h.name.toLowerCase() === n)?.value || "";
      const from = hdr("from"), subject = hdr("subject");
      const atts: any[] = [];
      collectAttachments(msg.payload, atts);

      for (const att of atts) {
        const key = att.filename + "|" + att.size;
        const rule = rules.find((r: any) => ruleMatches(r, from, subject, att.filename));
        if (!rule) { summary.skipped++; continue; }
        const group = rule.ruleId + "|" + att.filename.replace(/\.[^.]+$/, "").replace(/\d+/g, "#");
        const snapshot = rule.reportFamily !== "ARCHIVE_ONLY";
        if (processed.has(id + "|" + key)) { if (snapshot) seen.add(group); summary.skipped++; continue; }
        if (snapshot && seen.has(group)) {
          await admin.from("processed_emails").upsert({ messageId: id, attachmentKey: key, status: "SUPERSEDED", ruleId: rule.ruleId, attachmentName: att.filename });
          summary.skipped++; continue;
        }
        if (snapshot) seen.add(group);
        if (Date.now() - started > TIME_BUDGET_MS) { summary.remaining++; continue; }
        const chunked = rule.reportFamily === "APPLICATIONS" && ext(att.filename) === "xlsx";
        // a big report needs the whole CPU budget of an invocation: run it alone, defer the rest to the next one
        if (heavyDone || (chunked && (summary.processed + summary.errors) > 0)) { summary.remaining++; needChain = true; continue; }
        summary.matchedAttachments++;

        let status = "ARCHIVED_ONLY", read = 0, merged = 0, exceptions = 0, storagePath = "";
        const startRow = chunked ? (partial.get(id + "|" + key) || 0) : 0;
        try {
          const a = await gmail(token, `messages/${id}/attachments/${att.attachmentId}`);
          const bytes = b64urlToBytes(a.data);
          const stamp = new Date(Number(msg.internalDate || Date.now())).toISOString().replace(/[-:]/g, "").replace("T", "_").slice(0, 15);
          storagePath = `email/${stamp}_${id}_${att.filename.replace(/[^\w.\-]+/g, "_")}`;
          if (startRow === 0) {
            const up = await admin.storage.from("pdq-archive").upload(storagePath, bytes, { upsert: true });
            if (up.error) throw new Error("Archive upload failed: " + up.error.message);
          }

          if (rule.reportFamily === "SHIFT_SCHEDULE" && IMPORTABLE.includes(ext(att.filename))) {
            // monthly shift schedule: the whole sheet grid goes to the database, which finds the header, people and days
            const { data: sr, error: se } = await admin.rpc("kh_import_shift", { p_grid: parseShiftGrid(bytes, att.filename), p_source: att.filename, p_msg: id });
            if (se) throw new Error(se.message);
            read = Number(sr?.days || 0); merged = Number(sr?.assignments || 0); exceptions = 0;
            status = "IMPORTED";
          } else if (rule.reportFamily !== "ARCHIVE_ONLY" && IMPORTABLE.includes(ext(att.filename))) {
            const grid = ext(att.filename) === "xlsx" ? (startRow > 0 ? xlsxRows(bytes, 2, startRow) : xlsxRows(bytes)) : parseGrid(bytes, att.filename);
            const r = await importRows(admin, rule, grid, att.filename, id, chunked ? CHUNK_ROWS : 0);
            if (chunked && !r.done) {
              await admin.from("processed_emails").upsert({ messageId: id, attachmentKey: key, status: "PARTIAL", nextRow: r.nextRow, ruleId: rule.ruleId, attachmentName: att.filename });
              summary.remaining++; needChain = true; heavyDone = true;
              continue;
            }
            read = chunked ? r.nextRow : r.read; merged = r.merged; exceptions = r.exceptions;
            status = exceptions ? "IMPORTED_WITH_EXCEPTIONS" : "IMPORTED";
            if (chunked) heavyDone = true;
          }
          await admin.from("processed_emails").upsert({ messageId: id, attachmentKey: key, status, ruleId: rule.ruleId, attachmentName: att.filename });
          await admin.from("import_history").insert({
            importId: crypto.randomUUID(), messageId: id, attachmentName: att.filename, reportFamily: rule.reportFamily,
            ruleId: rule.ruleId, status, rowsRead: read, rowsMerged: merged, exceptions, storagePath,
          });
          await admin.rpc("kh_audit", { p_action: "PDQ_ATTACHMENT_PROCESSED", p_type: "Attachment", p_id: att.filename,
            p_details: { status, ruleId: rule.ruleId, merged, exceptions } });
          summary.processed++;
          if (status !== "ARCHIVED_ONLY") summary.imported.push({ file: att.filename, family: rule.reportFamily, rows: read, merged, exceptions });
          processed.add(id + "|" + key);
        } catch (e) {
          summary.errors++;
          const reason = String((e as Error)?.message ?? e);
          summary.failed.push(att.filename + ": " + reason.slice(0, 120));
          await admin.from("import_exceptions").insert({ messageId: id, attachmentName: att.filename, reportFamily: rule.reportFamily, reason });
          await admin.from("processed_emails").upsert({ messageId: id, attachmentKey: key, status: "ERROR", ruleId: rule.ruleId, attachmentName: att.filename });
          await admin.from("import_history").insert({
            importId: crypto.randomUUID(), messageId: id, attachmentName: att.filename, reportFamily: rule.reportFamily,
            ruleId: rule.ruleId, status: "ERROR", rowsRead: 0, rowsMerged: 0, exceptions: 1, storagePath,
          });
        }
      }
    }
    if (summary.remaining) summary.message = "Time budget reached; the remaining attachments will be picked up on the next run.";
    const manual = !reqBody?.scheduled;
    await admin.rpc("kh_scan_finish", { p_summary: { ...summary, manual }, p_retry: !!summary.remaining && !manual });
    if (summary.imported.length) {
      const rowsTotal = summary.imported.reduce((a: number, x: any) => a + (x.rows || 0), 0);
      await admin.rpc("kh_notify", {
        p_kind: "IMPORT",
        p_title: summary.imported.length === 1 ? "Report updated from email" : `${summary.imported.length} reports updated from email`,
        p_body: summary.imported.map((x: any) => `${x.file} (${x.family}, ${x.rows} rows)`).join("\n") + (summary.errors ? `\n${summary.errors} attachment(s) failed.` : ""),
        p_data: { imported: summary.imported, rowsTotal, manual },
      });
    } else if (summary.errors) {
      await admin.rpc("kh_notify", { p_kind: "ERROR", p_title: "Mailbox scan finished with errors",
        p_body: summary.failed.slice(0, 5).join("\n"), p_data: { manual } });
    }
    const authHdr = req.headers.get("Authorization") || "";
    if (needChain && (hdrSecret || authHdr) && Number(reqBody?.chain || 0) < 12) {
      // continue the next slice of a large report in a fresh invocation (own CPU budget), with the caller's own credentials
      const h: Record<string, string> = { "Content-Type": "application/json" };
      if (hdrSecret) h["x-cron-secret"] = hdrSecret;
      if (authHdr) { h["Authorization"] = authHdr; h["apikey"] = req.headers.get("apikey") || anon; }
      const p = fetch(url + "/functions/v1/gmail-intake", {
        method: "POST", headers: h, body: JSON.stringify({ chain: Number(reqBody?.chain || 0) + 1, scheduled: false }),
      }).catch(() => {});
      (globalThis as any).EdgeRuntime?.waitUntil?.(p);
    }
    return json(summary);
  } catch (e) {
    return json({ error: String((e as Error)?.message ?? e) }, 500);
  }
});
