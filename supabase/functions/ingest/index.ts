import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2.49.4";

// Réception des données Apple Santé (Apple Watch) : app « Health Auto Export » (format data.metrics / data.workouts)
// ou raccourci iOS (champs simples). Jeton personnel dans l'en-tête x-tandem-token ou le paramètre ?token=.
// Seule l'empreinte SHA-256 du jeton est stockée en base.

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-tandem-token",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });

function nums(v: unknown): number[] {
  if (v == null) return [];
  const parts = Array.isArray(v) ? v : String(v).split(/[\n;]+/);
  return parts
    .map((x) => (typeof x === "number" ? x : parseFloat(String(x).replace(/\s/g, "").replace(",", ".").replace(/[^0-9.\-]/g, ""))))
    .filter((n) => Number.isFinite(n));
}
const sum = (v: unknown) => { const a = nums(v); return a.length ? a.reduce((x, y) => x + y, 0) : null; };
const avg = (v: unknown) => { const a = nums(v); return a.length ? a.reduce((x, y) => x + y, 0) / a.length : null; };
const last = (v: unknown) => { const a = nums(v); return a.length ? a[a.length - 1] : null; };
const clampInt = (n: number | null | undefined, lo: number, hi: number) =>
  n == null || !Number.isFinite(n) ? null : Math.min(hi, Math.max(lo, Math.round(n)));
const qty = (o: unknown) => (o && typeof o === "object" ? Number((o as Record<string, unknown>).qty) : Number(o));

function parisDay(d = new Date()) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Paris", year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
}
function normDay(v: unknown): string {
  const s = String(v ?? "").trim();
  let m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/);
  if (m) return `${m[3]}-${m[2].padStart(2, "0")}-${m[1].padStart(2, "0")}`;
  return parisDay();
}
// "2024-02-06 14:30:00 -0800" -> Date
function haeDate(s: unknown): Date | null {
  const m = String(s ?? "").match(/^(\d{4}-\d\d-\d\d)[ T](\d\d:\d\d(?::\d\d)?)\s*([+-]\d\d):?(\d\d)?/);
  const d = m ? new Date(`${m[1]}T${m[2]}${m[3]}:${m[4] ?? "00"}`) : new Date(String(s ?? ""));
  return isNaN(d.getTime()) ? null : d;
}
async function sha256hex(t: string) {
  const b = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(t));
  return [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");
}
const kmOf = (o: unknown) => {
  if (!o || typeof o !== "object") return null;
  const r = o as Record<string, unknown>; const q = Number(r.qty); if (!Number.isFinite(q) || q <= 0) return null;
  const u = String(r.units ?? "km").toLowerCase();
  return Math.round((u === "mi" ? q * 1.609344 : u === "m" ? q / 1000 : q) * 100) / 100;
};

const WORKOUTS: Record<string, string> = {
  "Running": "Course", "Outdoor Run": "Course", "Indoor Run": "Course sur tapis", "Walking": "Marche", "Outdoor Walk": "Marche", "Indoor Walk": "Marche",
  "Hiking": "Randonnée", "Cycling": "Vélo", "Outdoor Cycling": "Vélo", "Indoor Cycling": "Vélo d'appartement",
  "Traditional Strength Training": "Renfo", "Functional Strength Training": "Renfo", "High Intensity Interval Training": "HIIT",
  "Yoga": "Yoga", "Pilates": "Pilates", "Swimming": "Natation", "Pool Swim": "Natation", "Elliptical": "Elliptique", "Rowing": "Rameur",
  "Mind and Body": "Respiration", "Cooldown": "Étirements", "Flexibility": "Étirements", "Core Training": "Gainage",
};

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ error: "Méthode non autorisée" }, 405);

  const token = (req.headers.get("x-tandem-token") ?? new URL(req.url).searchParams.get("token") ?? "").trim();
  if (!/^tf_[0-9a-f]{48}$/.test(token)) return json({ error: "Jeton manquant ou invalide" }, 401);

  let body: Record<string, unknown>;
  try { body = await req.json(); } catch { return json({ error: "Données illisibles" }, 400); }

  const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: sec } = await admin.from("connection_secrets").select("member_id, provider").eq("secret", await sha256hex(token)).maybeSingle();
  if (!sec) return json({ error: "Jeton inconnu. Génère une nouvelle clé dans l'appli." }, 401);
  const { data: member } = await admin.from("members").select("id, tandem_id").eq("id", sec.member_id).single();
  if (!member) return json({ error: "Compte introuvable" }, 404);

  const rows = new Map<string, Record<string, number | null>>();
  const set = (d: string, k: string, v: number | null) => { if (v == null) return; if (!rows.has(d)) rows.set(d, {}); rows.get(d)![k] = v; };
  const add = (d: string, k: string, v: number | null) => { if (v == null || !Number.isFinite(v)) return; if (!rows.has(d)) rows.set(d, {}); const r = rows.get(d)!; r[k] = (r[k] ?? 0) + v; };
  const workouts: Record<string, unknown>[] = [];

  const data = body.data as Record<string, unknown> | undefined;
  if (data && (Array.isArray(data.metrics) || Array.isArray(data.workouts))) {
    // Format Health Auto Export
    const hrAvg = new Map<string, number[]>(), hrMax = new Map<string, number>(), hrvs = new Map<string, number[]>(), rhrs = new Map<string, number>();
    for (const m of (data.metrics as Record<string, unknown>[]) ?? []) {
      const name = String(m.name ?? "");
      for (const p of (m.data as Record<string, unknown>[]) ?? []) {
        const dt = haeDate(p.date ?? p.sleepEnd ?? p.sleepStart); if (!dt) continue;
        const d = parisDay(dt);
        if (name === "step_count") add(d, "steps", Number(p.qty));
        else if (name === "flights_climbed") add(d, "floors", Number(p.qty));
        else if (name === "apple_exercise_time") add(d, "active_min", Number(p.qty));
        else if (name === "resting_heart_rate") rhrs.set(d, Number(p.qty));
        else if (name === "heart_rate_variability") { const a = hrvs.get(d) ?? []; a.push(Number(p.qty)); hrvs.set(d, a); }
        else if (name === "heart_rate") {
          const a = hrAvg.get(d) ?? []; if (Number.isFinite(Number(p.Avg))) a.push(Number(p.Avg)); hrAvg.set(d, a);
          if (Number.isFinite(Number(p.Max))) hrMax.set(d, Math.max(hrMax.get(d) ?? 0, Number(p.Max)));
        } else if (name === "sleep_analysis") {
          const end = haeDate(p.sleepEnd ?? p.date) ?? dt; const sd = parisDay(end);
          const tot = Number(p.totalSleep ?? p.asleep);
          const unitsMin = String(m.units ?? "hr").toLowerCase().startsWith("min");
          const f = unitsMin ? 1 : 60;
          if (Number.isFinite(tot)) add(sd, "sleep_min", tot * f);
          if (Number.isFinite(Number(p.deep))) add(sd, "sleep_deep_min", Number(p.deep) * f);
          if (Number.isFinite(Number(p.rem))) add(sd, "sleep_rem_min", Number(p.rem) * f);
        }
      }
    }
    for (const [d, v] of rhrs) set(d, "rhr", v);
    for (const [d, a] of hrvs) set(d, "hrv", a.reduce((x, y) => x + y, 0) / a.length);
    for (const [d, a] of hrAvg) if (a.length) set(d, "hr_avg", a.reduce((x, y) => x + y, 0) / a.length);
    for (const [d, v] of hrMax) if (v) set(d, "hr_max", v);
    for (const w of (data.workouts as Record<string, unknown>[]) ?? []) {
      const st = haeDate(w.start); if (!st) continue;
      const en = haeDate(w.end);
      const durS = Number(w.duration) || (en ? (en.getTime() - st.getTime()) / 1000 : NaN);
      const hr = (w.heartRate as Record<string, unknown>) || {};
      const name = String(w.name ?? "Activité");
      workouts.push({
        external_id: String(w.id ?? `${st.toISOString()}|${name}`).slice(0, 120), start_at: st.toISOString(),
        type: (WORKOUTS[name] ?? name).slice(0, 60),
        duration_min: clampInt(durS / 60, 0, 1440), distance_km: kmOf(w.distance),
        kcal: clampInt(qty(w.activeEnergyBurned ?? w.activeEnergy), 0, 10000),
        hr_avg: clampInt(qty(w.avgHeartRate ?? hr.avg), 20, 240), hr_max: clampInt(qty(w.maxHeartRate ?? hr.max), 20, 250),
      });
    }
  } else {
    // Format raccourci iOS
    const d = normDay(body.date);
    set(d, "steps", sum(body.steps)); set(d, "floors", sum(body.floors));
    set(d, "rhr", last(body.resting_hr)); set(d, "hr_avg", avg(body.hr_avg)); set(d, "hrv", avg(body.hrv));
    set(d, "active_min", sum(body.active_minutes));
    if (body.sleep_minutes != null) set(d, "sleep_min", sum(body.sleep_minutes));
    else if (body.sleep_hours != null) { const h = sum(body.sleep_hours); set(d, "sleep_min", h == null ? null : h * 60); }
    if (Array.isArray(body.workouts)) for (const w of body.workouts.slice(0, 20) as Record<string, unknown>[]) {
      const st = new Date(String(w.start ?? "")); if (isNaN(st.getTime())) continue;
      workouts.push({ external_id: `${st.toISOString()}|${String(w.type ?? "").slice(0, 40)}`, start_at: st.toISOString(), type: String(w.type ?? "Activité").slice(0, 60),
        duration_min: clampInt(sum(w.duration_min), 0, 1440), distance_km: sum(w.distance_km), kcal: clampInt(sum(w.kcal), 0, 10000), hr_avg: clampInt(avg(w.hr_avg), 20, 240) });
    }
  }

  const LIM: Record<string, [number, number]> = { steps: [0, 200000], floors: [0, 2000], rhr: [20, 220], hr_avg: [20, 240], hr_max: [20, 250], hrv: [1, 400], active_min: [0, 1440], sleep_min: [0, 1440], sleep_deep_min: [0, 1440], sleep_rem_min: [0, 1440] };
  let daysSaved = 0;
  if (rows.size) {
    const ds = [...rows.keys()];
    const { data: existing } = await admin.from("daily_metrics").select("*").eq("member_id", member.id).eq("source", sec.provider).in("day", ds);
    const payload = ds.slice(0, 400).map((d) => {
      const v = rows.get(d)!; const old = (existing || []).find((x) => x.day === d) || {};
      const out: Record<string, unknown> = { member_id: member.id, tandem_id: member.tandem_id, day: d, source: sec.provider, updated_at: new Date().toISOString() };
      for (const [k, [lo, hi]] of Object.entries(LIM)) out[k] = clampInt(v[k], lo, hi) ?? (old as Record<string, unknown>)[k] ?? null;
      return out;
    });
    const { error } = await admin.from("daily_metrics").upsert(payload, { onConflict: "member_id,day,source" });
    if (error) { console.error(error.message); return json({ error: "Enregistrement impossible" }, 500); }
    daysSaved = payload.length;
  }
  let added = 0;
  for (const w of workouts.slice(0, 100)) {
    const { error } = await admin.from("activities").insert({ member_id: member.id, tandem_id: member.tandem_id, source: sec.provider, ...w });
    if (!error) added++;
  }
  await admin.from("connections").update({ status: "actif", last_sync: new Date().toISOString() }).eq("member_id", member.id).eq("provider", sec.provider);
  return json({ ok: true, days: daysSaved, workouts_added: added });
});
