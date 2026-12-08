// Edge Function: admin-users
// Lets an ADMIN create portal users. Needs the service-role key (auto-injected by
// Supabase), which must never be shipped to the browser.
import { createClient } from "jsr:@supabase/supabase-js@2";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  try {
    const url = Deno.env.get("SUPABASE_URL")!;
    const anon = Deno.env.get("SUPABASE_ANON_KEY")!;
    const service = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;

    // 1) who is calling?
    const userClient = createClient(url, anon, {
      global: { headers: { Authorization: req.headers.get("Authorization") ?? "" } },
    });
    const { data: { user }, error: userErr } = await userClient.auth.getUser();
    if (userErr || !user) return json({ error: "Unauthorized" }, 401);

    // 2) must be an active ADMIN who already changed the temporary password
    const admin = createClient(url, service, { auth: { persistSession: false } });
    const { data: prof } = await admin.from("profiles")
      .select("role,active,mustChangePassword").eq("id", user.id).maybeSingle();
    if (!prof || !prof.active || prof.mustChangePassword || prof.role !== "ADMIN") {
      return json({ error: "Insufficient permissions." }, 403);
    }

    const body = await req.json().catch(() => ({}));
    if (body.action !== "create") return json({ error: "Unsupported action." }, 400);

    const email = String(body.email || "").trim().toLowerCase();
    const name = String(body.name || email).trim().slice(0, 200);
    const role = String(body.role || "");
    const password = String(body.password || "");
    if (!email || !/^[^@\s]+@[^@\s]+$/.test(email)) return json({ error: "Valid email is required." }, 400);
    if (!["ADMIN", "CONTRIBUTOR", "VIEWER", "IT_TEAM", "ODIGEO"].includes(role)) return json({ error: "Invalid role" }, 400);
    if (password.length < 14) return json({ error: "Password must be at least 14 characters." }, 400);

    const { error } = await admin.auth.admin.createUser({
      email,
      password,
      email_confirm: true,
      user_metadata: { displayName: name },
      // app_metadata can only be written with the service key; the DB trigger reads it
      // ODIGEO (personal account for the Odigeo owner) must set its own password at first sign-in.
      app_metadata: { kh_role: role, kh_active: "true", kh_must_change: role === "IT_TEAM" ? "false" : "true" },
    });
    if (error) {
      const msg = /already|registered|exists/i.test(error.message) ? "User already exists." : error.message;
      return json({ error: msg }, 400);
    }
    return json({ ok: true });
  } catch (e) {
    return json({ error: String((e as Error)?.message ?? e) }, 500);
  }
});
