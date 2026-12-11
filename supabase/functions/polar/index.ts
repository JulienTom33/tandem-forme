import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2.49.4";

// Polar AccessLink (OAuth 2). POST { action: start | sync | disconnect } avec le jeton de session de l'appli.
// GET ?code=...&state=... : retour de Polar après autorisation, puis redirection vers l'appli.
// Le jeton Polar est chiffré (AES-GCM) en base et n'est jamais renvoyé au navigateur.

const APP = "https://tandem-forme.vercel.app";
const API = "https://www.polaraccesslink.com/v3";
const SELF = `${Deno.env.get("SUPABASE_URL")}/functions/v1/polar`;
const CLIENT_ID = Deno.env.get("POLAR_CLIENT_ID") ?? "";
const CLIENT_SECRET = Deno.env.get("POLAR_CLIENT_SECRET") ?? "";
const SERVICE = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });
const back = (q: string) => new Response(null, { status: 302, headers: { Location: `${APP}/?${q}` } });

const enc = new TextEncoder();
async function aesKey() {
  const raw = await crypto.subtle.digest("SHA-256", enc.encode(`tandem-polar:${SERVICE}`));
  return crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
}
const b64 = (u: Uint8Array) => btoa(String.fromCharCode(...u));
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
async function encrypt(text: string) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await aesKey(), enc.encode(text)));
  return `v1:${b64(iv)}:${b64(ct)}`;
}
async function decrypt(blob: string) {
  const [, iv, ct] = blob.split(":");
  return new TextDecoder().decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64(iv) }, await aesKey(), unb64(ct)));
}
async function sign(text: string) {
  const k = await crypto.subtle.importKey("raw", enc.encode(`tandem-polar-state:${SERVICE}`), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return b64(new Uint8Array(await crypto.subtle.sign("HMAC", k, enc.encode(text)))).replace(/[+/=]/g, (c) => ({ "+": "-", "/": "_", "=": "" }[c]!));
}

const admin = createClient(Deno.env.get("SUPABASE_URL")!, SERVICE, { auth: { persistSession: false, autoRefreshToken: false } });
const iso = (d: Date) => d.toISOString().slice(0, 10);
const clamp = (n: number | null | undefined, lo: number, hi: number) => (n == null || !Number.isFinite(n) ? null : Math.min(hi, Math.max(lo, Math.round(n))));
function isoDur(s: unknown): number | null { // PT1H2M3S -> secondes
  const m = String(s ?? "").match(/^P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:([\d.]+)S)?$/);
  if (!m) return null;
  return (+(m[1] || 0)) * 86400 + (+(m[2] || 0)) * 3600 + (+(m[3] || 0)) * 60 + (+(m[4] || 0));
}
const SPORTS: Record<string, string> = {
  RUNNING: "Course", WALKING: "Marche", HIKING: "Randonnée", CYCLING: "Vélo", INDOOR_CYCLING: "Vélo d'appartement",
  ROAD_BIKING: "Vélo de route", MOUNTAIN_BIKING: "VTT", STRENGTH_TRAINING: "Renfo", CIRCUIT_TRAINING: "Renfo", YOGA: "Yoga",
  PILATES: "Pilates", SWIMMING: "Natation", POOL_SWIMMING: "Natation", TREADMILL_RUNNING: "Course sur tapis", OTHER_INDOOR: "Activité", OTHER_OUTDOOR: "Activité",
};

async function pget(token: string, path: string): Promise<unknown | null> {
  const r = await fetch(`${API}${path}`, { headers: { Authorization: `Bearer ${token}`, Accept: "application/json" } });
  if (r.status === 204) return null;
  if (!r.ok) { console.log("polar", path.split("?")[0], r.status); if (r.status === 401) throw new Error("unauthorized"); return null; }
  return r.json();
}

async function syncMember(member: { id: string; tandem_id: string }, token: string, days: number) {
  const from = iso(new Date(Date.now() - (days - 1) * 86400000)); const to = iso(new Date());
  const rows = new Map<string, Record<string, number | null>>();
  const set = (d: string, k: string, v: number | null) => { if (v == null) return; if (!rows.has(d)) rows.set(d, {}); rows.get(d)![k] = v; };

  const acts = await pget(token, `/users/activities?from=${from}&to=${to}`);
  for (const a of (Array.isArray(acts) ? acts : (acts as Record<string, unknown>)?.activities as unknown[] ?? []) as Record<string, unknown>[]) {
    const d = String(a.start_time ?? a.date ?? "").slice(0, 10); if (!/^\d{4}-\d\d-\d\d$/.test(d)) continue;
    set(d, "steps", clamp(Number(a.steps), 0, 200000));
    const act = isoDur(a.active_duration); set(d, "active_min", clamp(act != null ? act / 60 : null, 0, 1440));
  }
  const sleep = await pget(token, `/users/sleep`);
  for (const n of (((sleep as Record<string, unknown>)?.nights as unknown[]) ?? []) as Record<string, unknown>[]) {
    const d = String(n.date ?? "").slice(0, 10); if (!d || d < from) continue;
    const light = Number(n.light_sleep) || 0, deep = Number(n.deep_sleep) || 0, rem = Number(n.rem_sleep) || 0;
    if (light + deep + rem) set(d, "sleep_min", clamp((light + deep + rem) / 60, 0, 1440));
    if (n.deep_sleep != null) set(d, "sleep_deep_min", clamp(deep / 60, 0, 1440));
    if (n.rem_sleep != null) set(d, "sleep_rem_min", clamp(rem / 60, 0, 1440));
    set(d, "sleep_score", clamp(Number(n.sleep_score), 0, 100));
  }
  const rech = await pget(token, `/users/nightly-recharge`);
  for (const n of (((rech as Record<string, unknown>)?.recharges as unknown[]) ?? []) as Record<string, unknown>[]) {
    const d = String(n.date ?? "").slice(0, 10); if (!d || d < from) continue;
    set(d, "rhr", clamp(Number(n.heart_rate_avg), 20, 220));
    set(d, "hrv", clamp(Number(n.heart_rate_variability_avg), 1, 400));
  }
  let daysSaved = 0;
  if (rows.size) {
    const { data: existing } = await admin.from("daily_metrics").select("*").eq("member_id", member.id).eq("source", "polar").gte("day", from);
    const COLS = ["steps", "active_min", "sleep_min", "sleep_deep_min", "sleep_rem_min", "sleep_score", "rhr", "hrv"];
    const payload = [...rows.entries()].map(([d, v]) => {
      const old = (existing || []).find((x) => x.day === d) || {};
      const out: Record<string, unknown> = { member_id: member.id, tandem_id: member.tandem_id, day: d, source: "polar", updated_at: new Date().toISOString() };
      for (const c of COLS) out[c] = v[c] ?? (old as Record<string, unknown>)[c] ?? null;
      return out;
    });
    const { error } = await admin.from("daily_metrics").upsert(payload, { onConflict: "member_id,day,source" });
    if (error) console.log("upsert", error.message); else daysSaved = payload.length;
  }
  let added = 0;
  const ex = await pget(token, `/exercises`);
  for (const x of (Array.isArray(ex) ? ex : []) as Record<string, unknown>[]) {
    if (!x.id || !x.start_time) continue;
    const off = Number(x.start_time_utc_offset || 0);
    const st = new Date(new Date(`${String(x.start_time).replace(/Z$/, "")}Z`).getTime() - off * 60000);
    const dur = isoDur(x.duration);
    const hr = (x.heart_rate as Record<string, unknown>) || {};
    const sport = String(x.sport ?? x.detailed_sport_info ?? "OTHER").toUpperCase();
    const { error } = await admin.from("activities").insert({
      member_id: member.id, tandem_id: member.tandem_id, source: "polar", external_id: String(x.id),
      start_at: st.toISOString(), type: (SPORTS[sport] ?? sport.charAt(0) + sport.slice(1).toLowerCase().replace(/_/g, " ")).slice(0, 60),
      duration_min: dur != null ? Math.round(dur / 60) : null,
      distance_km: Number(x.distance) > 0 ? Math.round(Number(x.distance) / 10) / 100 : null,
      kcal: clamp(Number(x.calories), 0, 10000), hr_avg: clamp(Number(hr.average), 20, 240), hr_max: clamp(Number(hr.maximum), 20, 250),
    });
    if (!error) added++; else if (error.code !== "23505") console.log("exercice", error.message);
  }
  await admin.from("connections").update({ status: "actif", last_sync: new Date().toISOString() }).eq("member_id", member.id).eq("provider", "polar");
  return { added, days: daysSaved };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  const url = new URL(req.url);

  // Retour de Polar après autorisation
  if (req.method === "GET") {
    const code = url.searchParams.get("code"); const state = url.searchParams.get("state") ?? "";
    if (url.searchParams.get("error")) return back("polar=refus");
    const [mid, exp, sig] = state.split(".");
    if (!code || !mid || !exp || !sig || Number(exp) < Date.now() || sig !== await sign(`${mid}.${exp}`)) return back("polar=lien_expire");
    const tr = await fetch("https://polarremote.com/v2/oauth2/token", {
      method: "POST",
      headers: { Authorization: `Basic ${btoa(`${CLIENT_ID}:${CLIENT_SECRET}`)}`, "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
      body: new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: SELF }),
    });
    if (!tr.ok) { console.log("token", tr.status, (await tr.text()).slice(0, 200)); return back("polar=erreur"); }
    const tok = await tr.json();
    const reg = await fetch(`${API}/users`, {
      method: "POST", headers: { Authorization: `Bearer ${tok.access_token}`, "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ "member-id": mid }),
    });
    if (!reg.ok && reg.status !== 409) { console.log("register", reg.status); return back(reg.status === 403 ? "polar=consentement" : "polar=erreur"); }
    const { data: member } = await admin.from("members").select("id, tandem_id").eq("id", mid).maybeSingle();
    if (!member) return back("polar=erreur");
    await admin.from("connection_secrets").upsert({ member_id: mid, provider: "polar", secret: await encrypt(JSON.stringify({ t: tok.access_token, u: tok.x_user_id })) });
    await admin.from("connections").upsert({ member_id: mid, provider: "polar", status: "actif" });
    try { await syncMember(member, tok.access_token, 28); } catch (e) { console.log("sync initiale", String(e)); }
    return back("polar=ok");
  }

  if (req.method !== "POST") return json({ error: "Méthode non autorisée" }, 405);
  const jwt = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
  const { data: { user } } = await admin.auth.getUser(jwt);
  if (!user) return json({ error: "Non connecté" }, 401);
  const { data: me } = await admin.from("members").select("id, tandem_id").eq("user_id", user.id).maybeSingle();
  if (!me) return json({ error: "Compte introuvable" }, 404);
  let body: Record<string, unknown> = {};
  try { body = await req.json(); } catch { /* vide */ }
  const action = String(body.action ?? "sync");

  if (action === "start") {
    if (!CLIENT_ID || !CLIENT_SECRET) return json({ error: "La connexion Polar n'est pas encore configurée sur le serveur." }, 503);
    const exp = String(Date.now() + 15 * 60000);
    const state = `${me.id}.${exp}.${await sign(`${me.id}.${exp}`)}`;
    const auth = `https://flow.polar.com/oauth2/authorization?${new URLSearchParams({ response_type: "code", client_id: CLIENT_ID, redirect_uri: SELF, scope: "accesslink.read_all", state })}`;
    return json({ url: auth });
  }

  const { data: sec } = await admin.from("connection_secrets").select("secret").eq("member_id", me.id).eq("provider", "polar").maybeSingle();
  if (action === "disconnect") {
    if (sec) {
      try { const { t, u } = JSON.parse(await decrypt(sec.secret)); await fetch(`${API}/users/${u}`, { method: "DELETE", headers: { Authorization: `Bearer ${t}` } }); } catch { /* déjà révoqué */ }
    }
    await admin.from("connection_secrets").delete().eq("member_id", me.id).eq("provider", "polar");
    await admin.from("connections").delete().eq("member_id", me.id).eq("provider", "polar");
    return json({ ok: true });
  }
  if (!sec) return json({ error: "Polar n'est pas connecté", code: "not_connected" }, 400);
  try {
    const { t } = JSON.parse(await decrypt(sec.secret));
    return json({ ok: true, ...(await syncMember(me, t, body.full ? 28 : 7)) });
  } catch (e) {
    if (String(e).includes("unauthorized")) {
      await admin.from("connections").update({ status: "erreur" }).eq("member_id", me.id).eq("provider", "polar");
      return json({ error: "Polar a retiré l'autorisation : reconnecte ton compte Polar.", code: "reconnect" }, 400);
    }
    console.log("sync", String(e));
    return json({ error: "Synchronisation Polar impossible pour le moment." }, 502);
  }
});
