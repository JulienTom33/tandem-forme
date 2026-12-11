import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2.49.4";

// Suppression définitive du compte de l'utilisateur connecté.
// Exige une connexion récente (code e-mail saisi il y a moins de 10 minutes).

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });

function jwtPayload(token: string): Record<string, unknown> | null {
  try {
    const part = token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
    return JSON.parse(atob(part.padEnd(part.length + ((4 - (part.length % 4)) % 4), "=")));
  } catch { return null; }
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ error: "Méthode non autorisée" }, 405);

  const token = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
  const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: { user }, error } = await admin.auth.getUser(token);
  if (error || !user) return json({ error: "Non connecté" }, 401);

  const claims = jwtPayload(token);
  const amr = Array.isArray(claims?.amr) ? (claims!.amr as { method: string; timestamp: number }[]) : [];
  const lastAuth = Math.max(0, ...amr.map((a) => a.timestamp ?? 0));
  if (!lastAuth || Date.now() / 1000 - lastAuth > 600) {
    return json({ error: "Confirme d'abord avec le code reçu par e-mail", code: "reauth_required" }, 403);
  }

  const { data: me } = await admin.from("members").select("id, tandem_id").eq("user_id", user.id).maybeSingle();
  if (me) {
    const { data: tandem } = await admin.from("tandems").select("captain_member_id").eq("id", me.tandem_id).single();
    const { data: others } = await admin.from("members").select("id").eq("tandem_id", me.tandem_id).neq("id", me.id);
    if (others && others.length) {
      if (tandem?.captain_member_id === me.id) {
        await admin.from("tandems").update({ captain_member_id: others[0].id }).eq("id", me.tandem_id);
      }
      const { error: delErr } = await admin.from("members").delete().eq("id", me.id);
      if (delErr) return json({ error: "Suppression impossible, réessaie" }, 500);
    } else {
      const { error: delErr } = await admin.from("tandems").delete().eq("id", me.tandem_id);
      if (delErr) return json({ error: "Suppression impossible, réessaie" }, 500);
    }
  }
  await admin.from("admins").delete().eq("user_id", user.id);
  const { error: authErr } = await admin.auth.admin.deleteUser(user.id);
  if (authErr) return json({ error: "Données effacées, mais le compte de connexion n'a pas pu être supprimé" }, 500);
  return json({ ok: true });
});
