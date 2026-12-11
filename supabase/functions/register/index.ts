import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2.49.4";

// Inscription d'un tandem : 2 personnes, sans code d'invitation, en couple ou en duo (deux amis, chacun chez soi).
// Crée le tandem et les deux membres, puis envoie à chacun un lien de connexion par e-mail.
// Garde-fous anti-abus : champ piège, plafond global de créations par heure, adresses déjà inscrites refusées.

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });

const EMAIL_RE = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,24}$/;
const MAX_TANDEMS_PER_HOUR = 10;
const ALLOWED_REDIRECT = /^https:\/\/tandem-forme(-[a-z0-9-]+)?\.vercel\.app(\/.*)?$/;
type Person = { first_name: string; last_name?: string; email: string };

function cleanPerson(p: unknown): Person | null {
  if (!p || typeof p !== "object") return null;
  const o = p as Record<string, unknown>;
  const first = String(o.first_name ?? "").trim().slice(0, 40);
  const last = String(o.last_name ?? "").trim().slice(0, 60);
  const email = String(o.email ?? "").trim().toLowerCase();
  if (!first || !EMAIL_RE.test(email)) return null;
  return { first_name: first, last_name: last || undefined, email };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ error: "Méthode non autorisée" }, 405);

  let body: Record<string, unknown>;
  try { body = await req.json(); } catch { return json({ error: "Requête illisible" }, 400); }

  // Champ piège invisible : un humain le laisse vide.
  if (String(body.website ?? "").trim()) return json({ ok: true, sent: {} });

  const me = cleanPerson(body.me);
  const partner = cleanPerson(body.partner);
  const mode = body.mode === "duo" ? "duo" : "couple";
  const redirect = typeof body.redirect === "string" && ALLOWED_REDIRECT.test(body.redirect) ? body.redirect : undefined;
  if (!me || !partner) return json({ error: "Prénom et e-mail valides requis pour les deux personnes" }, 400);
  if (me.email === partner.email) return json({ error: "Les deux adresses doivent être différentes" }, 400);

  const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const since = new Date(Date.now() - 3600_000).toISOString();
  const { count } = await admin.from("tandems").select("id", { count: "exact", head: true }).gte("created_at", since);
  if ((count ?? 0) >= MAX_TANDEMS_PER_HOUR) {
    return json({ error: "Trop d'inscriptions en ce moment. Réessaie dans une heure." }, 429);
  }

  const { data: existing } = await admin.from("members").select("email").in("email", [me.email, partner.email]);
  if (existing && existing.length) {
    return json({ error: "Une de ces adresses a déjà un compte Tandem Forme. Connecte-toi plutôt, ou utilise « Mot de passe oublié »." }, 409);
  }

  const { data: tandem, error: tErr } = await admin
    .from("tandems")
    .insert({ name: `${me.first_name} & ${partner.first_name}`, mode })
    .select("id")
    .single();
  if (tErr || !tandem) return json({ error: "Création du tandem impossible" }, 500);

  const { data: members, error: mErr } = await admin
    .from("members")
    .insert([
      { tandem_id: tandem.id, ...me, color: "ocean" },
      { tandem_id: tandem.id, ...partner, color: "corail" },
    ])
    .select("id, email");
  if (mErr || !members) {
    await admin.from("tandems").delete().eq("id", tandem.id);
    return json({ error: "Création des profils impossible" }, 500);
  }
  const captain = members.find((m) => m.email === me.email)!;
  await admin.from("tandems").update({ captain_member_id: captain.id }).eq("id", tandem.id);

  const sent: Record<string, string> = {};
  for (const p of [me, partner]) {
    const { error: cuErr } = await admin.auth.admin.createUser({ email: p.email, email_confirm: true });
    if (cuErr && !/already/i.test(cuErr.message)) { sent[p.email] = "erreur_compte"; continue; }
    const { error: otpErr } = await admin.auth.signInWithOtp({
      email: p.email,
      options: { shouldCreateUser: false, emailRedirectTo: redirect },
    });
    if (otpErr) console.error("envoi", p.email, otpErr.message);
    sent[p.email] = otpErr ? "erreur_envoi" : "envoye";
  }

  return json({ ok: true, tandem_id: tandem.id, mode, sent });
});
