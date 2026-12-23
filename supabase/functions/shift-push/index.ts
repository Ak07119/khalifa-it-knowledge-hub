// Edge Function: shift-push
// Sends phone/PC notifications (Web Push) for the IT shift schedule to every device that turned them on,
// even when the shift page is closed. Called by the database (new notice, cancelled notice, new month imported)
// and by a signed-in user for "Send a test to this device".
// Secrets (set by the admin): VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, VAPID_SUBJECT. DB calls use the cron secret.
// deno-lint-ignore-file no-explicit-any
import { createClient } from "jsr:@supabase/supabase-js@2";
import { encryptPayload, vapidAuth } from "./webpush.ts";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-cron-secret",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

const ICON: Record<string, string> = { Sick: "🤒", Emergency: "⚠️", Personal: "🏠", Other: "📝" };
function cairoDate(d = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Cairo", year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
}
function addDays(d: string, n: number): string {
  const t = new Date(d + "T12:00:00Z"); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10);
}
function when(day: string): string {
  const t = cairoDate();
  if (day === t) return "today";
  if (day === addDays(t, 1)) return "tomorrow";
  return new Date(day + "T12:00:00Z").toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
}
// "08:00 am - 4:00 pm smart" -> "8 AM – 4 PM · Smart"; empty -> "Off"
function label(t: string): string {
  const v = String(t || "").trim();
  const m = v.match(/^(\d{1,2})(?::(\d{2}))?\s*(am|pm)\s*(?:-|–|to)\s*(\d{1,2})(?::(\d{2}))?\s*(am|pm)\s*(.*)$/i);
  if (!m) return v || "Off";
  const part = (h: string, mi: string | undefined, ap: string) => String(+h) + (mi && mi !== "00" ? ":" + mi : "") + " " + ap.toUpperCase();
  const loc = String(m[7] || "").replace(/^[-–·,\s]+/, "").trim();
  return part(m[1], m[2], m[3]) + " – " + part(m[4], m[5], m[6]) + (loc ? " · " + loc.charAt(0).toUpperCase() + loc.slice(1).toLowerCase() : "");
}
function monthLabel(m: string): string {
  return new Date(m + "-01T12:00:00Z").toLocaleDateString("en-GB", { month: "long", year: "numeric", timeZone: "UTC" });
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  try {
    const body: any = await req.json().catch(() => ({}));
    const pub = Deno.env.get("VAPID_PUBLIC_KEY") || "", priv = Deno.env.get("VAPID_PRIVATE_KEY") || "";
    const subject = Deno.env.get("VAPID_SUBJECT") || "mailto:admin@example.com";
    if (body.action === "key") return json({ key: pub }); // the public key is not secret
    if (!pub || !priv) return json({ error: "Push keys are not configured." }, 500);

    const url = Deno.env.get("SUPABASE_URL")!;
    const admin = createClient(url, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });

    // who is calling: the database (cron secret) or a signed-in ADMIN / SHIFT user (test only)
    const hdrSecret = req.headers.get("x-cron-secret") || "";
    let fromDb = false;
    if (hdrSecret) { const { data } = await admin.rpc("kh_cron_ok", { p: hdrSecret }); fromDb = data === true; }
    if (!fromDb) {
      if (body.action !== "test") return json({ error: "Unauthorized" }, 401);
      const uc = createClient(url, Deno.env.get("SUPABASE_ANON_KEY")!, { global: { headers: { Authorization: req.headers.get("Authorization") ?? "" } } });
      const { data: { user } } = await uc.auth.getUser();
      if (!user) return json({ error: "Unauthorized" }, 401);
      const { data: p } = await admin.from("profiles").select("role,active,mustChangePassword").eq("id", user.id).maybeSingle();
      if (!p || !p.active || p.mustChangePassword || !["ADMIN", "SHIFT"].includes(p.role)) return json({ error: "Insufficient permissions." }, 403);
    }

    // build the message
    let msg: { title: string; body: string; tag: string; url: string; icon?: string } | null = null;
    let excludeDevice = "", onlyDevice = "", audience: "shift" | "admin" | "any" = "shift", hubKind = "";
    if (body.action === "test") {
      onlyDevice = String(body.deviceId || "");
      if (!onlyDevice) return json({ error: "Missing device." }, 400);
      audience = body.hub ? "admin" : "shift";
      msg = body.hub
        ? { title: "🔔 Test notification", body: "Hub notifications work on this device.", tag: "hub-test", url: "./index.html", icon: "icons/icon-192.png" }
        : { title: "🔔 Test notification", body: "Shift notifications work on this device.", tag: "shift-test", url: "./shifts.html" };
    } else if (body.noticeId) {
      const { data: n } = await admin.from("shift_notices").select("*").eq("id", Number(body.noticeId)).maybeSingle();
      if (!n) return json({ error: "Notice not found." }, 404);
      excludeDevice = n.deviceId || "";
      const tag = "shift-n-" + n.id;
      if (n.cancelled) {
        const what = n.kind === "ABSENT" ? " is coming " + when(n.day)
          : n.kind === "CHANGE" ? " shift change · " + when(n.day)
          : n.kind === "SWAP" ? " ⇄ " + n.swapWith + " swap · " + when(n.day) : " update";
        const why = n.kind === "ABSENT" ? "The earlier \"not coming\" notice was cancelled."
          : n.kind === "CHANGE" ? "Back to " + label(n.oldShift)
          : n.kind === "SWAP" ? "Both are back to their own shifts." : String(n.note || "");
        msg = { title: `↩️ Cancelled: ${n.person}${what}`, body: why, tag, url: "./shifts.html" };
      } else if (n.kind === "ABSENT") {
        msg = { title: `${ICON[n.reason] || "🚫"} ${n.person} is not coming ${when(n.day)}`,
          body: [n.reason, n.note].filter(Boolean).join(" · ") || "Open the shift schedule", tag, url: "./shifts.html" };
      } else if (n.kind === "CHANGE") {
        msg = { title: `🔄 ${n.person} · ${when(n.day)}: ${label(n.newShift)}`,
          body: ["was " + label(n.oldShift), n.note].filter(Boolean).join(" · "), tag, url: "./shifts.html" };
      } else if (n.kind === "SWAP") {
        msg = { title: `🔁 ${n.person} ⇄ ${n.swapWith} swap shifts ${when(n.day)}`,
          body: [`${n.person}: ${label(n.newShift)}`, `${n.swapWith}: ${label(n.oldShift)}`, n.note].filter(Boolean).join(" · "), tag, url: "./shifts.html" };
      } else {
        msg = { title: `📢 ${n.person}${n.day !== cairoDate() ? " · " + when(n.day) : ""}`, body: String(n.note || ""), tag, url: "./shifts.html" };
      }
    } else if (body.notificationId) {
      // a Hub notification for the admin's phones (security alerts, errors, backups, shift notices…)
      const { data: h } = await admin.from("notifications").select("id,kind,title,body,data").eq("id", Number(body.notificationId)).maybeSingle();
      if (!h) return json({ error: "Notification not found." }, 404);
      audience = "admin"; hubKind = String(h.kind || "");
      if (hubKind === "SHIFT" && h.data?.noticeId) {
        // the phone that sent a shift notice does not need it back
        const { data: sn } = await admin.from("shift_notices").select("deviceId").eq("id", Number(h.data.noticeId)).maybeSingle();
        excludeDevice = String(sn?.deviceId || "");
      }
      const icon = ({ ERROR: "⚠️", ACTIVITY_ALERT: "🛡️", BACKUP: "💾", BACKUP_STALE: "💾", SHIFT: "🗓️", IMPORT: "📥" } as Record<string, string>)[hubKind] || "🔔";
      msg = { title: `${icon} ${String(h.title || "Khalifa Hub")}`.slice(0, 120), body: String(h.body || "").split("\n").slice(0, 3).join(" · ").slice(0, 220), tag: "hub-n-" + h.id, url: "./index.html", icon: "icons/icon-192.png" };
    } else if (body.scheduleMonth) {
      const m = String(body.scheduleMonth).slice(0, 7);
      msg = { title: `🗓️ ${monthLabel(m)} schedule ${body.updated ? "was updated" : "is ready"}`, body: "Open the IT Shift Schedule to see your shifts.", tag: "shift-m-" + m, url: "./shifts.html" };
    }
    if (!msg) return json({ error: "Nothing to send." }, 400);

    let q = admin.from("push_subscriptions").select("id,endpoint,p256dh,auth,deviceId,failCount,wantShift,wantAdmin");
    if (onlyDevice) q = q.eq("deviceId", onlyDevice);
    const { data: subs, error } = await q.limit(1000);
    if (error) throw new Error(error.message);
    // a phone can follow the shift page and the Hub with two subscriptions (one per app): never notify it twice
    const shiftDevices = new Set((subs || []).filter((s: any) => s.wantShift !== false && s.deviceId).map((s: any) => s.deviceId));
    const targets = (subs || []).filter((s: any) => {
      if (excludeDevice && s.deviceId === excludeDevice) return false;
      if (audience === "shift") return s.wantShift !== false;
      if (audience === "admin") return !!s.wantAdmin && !(hubKind === "SHIFT" && (s.wantShift !== false || (s.deviceId && shiftDevices.has(s.deviceId))));
      return true;
    });
    if (onlyDevice && !targets.length) return json({ error: "This device is not registered for notifications yet." }, 400);

    const payload = new TextEncoder().encode(JSON.stringify(msg));
    const authCache = new Map<string, string>();
    let sent = 0, removed = 0, failed = 0;
    const one = async (s: any) => {
      try {
        const origin = new URL(s.endpoint).origin;
        if (!authCache.has(origin)) authCache.set(origin, await vapidAuth(s.endpoint, pub, priv, subject));
        const res = await fetch(s.endpoint, {
          method: "POST",
          headers: { Authorization: authCache.get(origin)!, "Content-Encoding": "aes128gcm", "Content-Type": "application/octet-stream", TTL: "86400", Urgency: "high" },
          body: await encryptPayload(payload, b64(s.p256dh), b64(s.auth)),
        });
        await res.body?.cancel();
        if (res.status === 404 || res.status === 410) { await admin.from("push_subscriptions").delete().eq("id", s.id); removed++; return; }
        if (res.ok) { sent++; await admin.from("push_subscriptions").update({ lastOkAt: new Date().toISOString(), failCount: 0 }).eq("id", s.id); return; }
        failed++;
        const fc = Number(s.failCount || 0) + 1;
        if (fc >= 10) await admin.from("push_subscriptions").delete().eq("id", s.id);
        else await admin.from("push_subscriptions").update({ failCount: fc }).eq("id", s.id);
        console.error("push failed", res.status, origin);
      } catch (e) { failed++; console.error("push error", String((e as Error)?.message ?? e)); }
    };
    for (let i = 0; i < targets.length; i += 20) await Promise.all(targets.slice(i, i + 20).map(one));
    return json({ ok: true, devices: targets.length, sent, removed, failed });
  } catch (e) {
    return json({ error: String((e as Error)?.message ?? e) }, 500);
  }
});

function b64(s: string): Uint8Array {
  const t = String(s || "").replace(/-/g, "+").replace(/_/g, "/");
  const bin = atob(t + "=".repeat((4 - (t.length % 4)) % 4));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
