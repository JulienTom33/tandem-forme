import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2.49.4";

// Gestion des codes d'invitation bêta, réservée aux administrateurs.
// POST {action:"list"} ou {action:"create", count, note, days}

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });

const ALPHA = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
function newCode() {
  const b = crypto.getRandomValues(new Uint8Array(8));
  const s = Array.from(b, (x) => ALPHA[x % ALPHA.length]).join("");
  return `TF-${s.slice(0, 4)}-${s.slice(4)}`;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  const token = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
  const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: { user } } = await admin.auth.getUser(token);
  if (!user) return json({ error: "Non connecté" }, 401);
  const { data: isAdmin } = await admin.from("admins").select("user_id").eq("user_id", user.id).maybeSingle();
  if (!isAdmin) return json({ error: "Réservé aux administrateurs" }, 403);

  let body: Record<string, unknown> = {};
  try { body = await req.json(); } catch { /* vide */ }

  if (body.action === "create") {
    const count = Math.min(20, Math.max(1, Number(body.count) || 1));
    const days = Math.min(365, Math.max(1, Number(body.days) || 30));
    const note = String(body.note ?? "").slice(0, 80) || null;
    const expires = new Date(Date.now() + days * 864e5).toISOString();
    const rows = Array.from({ length: count }, () => ({ code: newCode(), note, expires_at: expires }));
    const { error } = await admin.from("invitations").insert(rows);
    if (error) return json({ error: "Création impossible" }, 500);
    return json({ ok: true, codes: rows });
  }
  const { data } = await admin.from("invitations")
    .select("code, note, used_at, expires_at, created_at").order("created_at", { ascending: false }).limit(200);
  return json({ ok: true, invitations: data ?? [] });
});
