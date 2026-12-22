// Edge Function: admin-users
// Lets an ADMIN create, edit (name / role / password reset) and delete portal users. Needs the service-role key (auto-injected by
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
    const ROLES = ["ADMIN", "CONTRIBUTOR", "VIEWER", "IT_TEAM", "ODIGEO", "SHIFT"];
    const FIXED_PW = ["IT_TEAM", "ODIGEO", "SHIFT"]; // shared accounts: the password is set only by an admin
    if (body.action === "update" || body.action === "delete") {
      const target = String(body.email || "").trim().toLowerCase();
      const { data: t } = await admin.from("profiles").select("id,email,role,active").eq("email", target).maybeSingle();
      if (!t) return json({ error: "User not found." }, 404);
      const otherAdmins = async () => {
        const { count } = await admin.from("profiles").select("id", { count: "exact", head: true })
          .eq("role", "ADMIN").eq("active", true).neq("id", t.id);
        return count ?? 0;
      };
      if (body.action === "delete") {
        if (t.id === user.id) return json({ error: "You cannot delete your own account." }, 400);
        if (t.role === "ADMIN" && t.active && (await otherAdmins()) < 1) return json({ error: "Cannot delete the last active admin." }, 400);
        const { error } = await admin.auth.admin.deleteUser(t.id); // profiles row is removed by ON DELETE CASCADE
        if (error) return json({ error: error.message }, 400);
        return json({ ok: true });
      }
      const name = String(body.name || "").trim().slice(0, 200);
      const role = String(body.role || t.role);
      const password = String(body.password || "");
      if (!ROLES.includes(role)) return json({ error: "Invalid role" }, 400);
      if (t.id === user.id && role !== t.role) return json({ error: "You cannot change your own role." }, 400);
      if (t.role === "ADMIN" && role !== "ADMIN" && t.active && (await otherAdmins()) < 1) return json({ error: "Cannot demote the last active admin." }, 400);
      if (password && password.length < 14) return json({ error: "Password must be at least 14 characters." }, 400);
      const upd: Record<string, unknown> = { app_metadata: { kh_role: role } };
      if (name) upd.user_metadata = { displayName: name };
      if (password) upd.password = password;
      const { error } = await admin.auth.admin.updateUserById(t.id, upd);
      if (error) return json({ error: error.message }, 400);
      const row: Record<string, unknown> = { role };
      if (name) row.displayName = name;
      if (password) row.mustChangePassword = !FIXED_PW.includes(role); // reset passwords are temporary, except fixed-password roles
      const { error: e2 } = await admin.from("profiles").update(row).eq("id", t.id);
      if (e2) return json({ error: e2.message }, 400);
      return json({ ok: true });
    }
    if (body.action !== "create") return json({ error: "Unsupported action." }, 400);

    const email = String(body.email || "").trim().toLowerCase();
    const name = String(body.name || email).trim().slice(0, 200);
    const role = String(body.role || "");
    const password = String(body.password || "");
    if (!email || !/^[^@\s]+@[^@\s]+$/.test(email)) return json({ error: "Valid email is required." }, 400);
    if (!ROLES.includes(role)) return json({ error: "Invalid role" }, 400);
    if (password.length < 14) return json({ error: "Password must be at least 14 characters." }, 400);

    const { error } = await admin.auth.admin.createUser({
      email,
      password,
      email_confirm: true,
      user_metadata: { displayName: name },
      // app_metadata can only be written with the service key; the DB trigger reads it
      // IT_TEAM / ODIGEO / SHIFT have a fixed password that only an admin sets or resets (no self-service change).
      app_metadata: { kh_role: role, kh_active: "true", kh_must_change: FIXED_PW.includes(role) ? "false" : "true" },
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
