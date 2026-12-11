import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2.49.4";

// Garmin Connect Personal API : chaque personne colle sa propre clé personnelle (chiffrée en base).
// Actions : connect (vérifie la clé et importe 30 jours), sync (7 derniers jours), disconnect.

const BASE = "https://personal.connectapi.garmin.com";
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });

const SERVICE = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
async function aesKey() {
  const raw = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`tandem-garmin:${SERVICE}`));
  return crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
}
const b64 = (u: Uint8Array) => btoa(String.fromCharCode(...u));
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
async function encrypt(text: string) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await aesKey(), new TextEncoder().encode(text)));
  return `v1:${b64(iv)}:${b64(ct)}`;
}
async function decrypt(blob: string) {
  const [, iv, ct] = blob.split(":");
  const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64(iv) }, await aesKey(), unb64(ct));
  return new TextDecoder().decode(pt);
}

async function garminToken(apiKey: string): Promise<{ token?: string; status: number }> {
  const r = await fetch(`${BASE}/personalapitoken-service/personal-api/personal-api-key/token`, {
    method: "POST", headers: { Authorization: `ApiKey ${apiKey}`, Accept: "*/*" },
  });
  if (!r.ok) return { status: r.status };
  const text = (await r.text()).trim();
  try {
    const j = JSON.parse(text);
    if (typeof j === "string") return { token: j, status: 200 };
    return { token: j.access_token ?? j.accessToken ?? j.token, status: 200 };
  } catch {
    return { token: text.replace(/^"|"$/g, ""), status: 200 };
  }
}

async function gget(token: string, path: string): Promise<unknown | null> {
  try {
    const r = await fetch(`${BASE}${path}`, { headers: { Authorization: `Bearer ${token}`, Accept: "application/json" } });
    if (!r.ok) { console.log("garmin", path.split("?")[0], r.status); return null; }
    const t = await r.text();
    return t ? JSON.parse(t) : null;
  } catch (e) { console.log("garmin err", path.split("?")[0], String(e)); return null; }
}

// Lecture tolérante : les noms de champs varient selon les versions de l'API.
function findKey(o: unknown, keys: string[], depth = 0): unknown {
  if (!o || typeof o !== "object" || depth > 4) return undefined;
  const rec = o as Record<string, unknown>;
  for (const k of keys) {
    const v = rec[k];
    if (v == null) continue;
    if (typeof v !== "object") return v;
    if (!Array.isArray(v)) { const inner = v as Record<string, unknown>; for (const ik of ["value", "total", "count", "sum", "avg", "average"]) if (inner[ik] != null && typeof inner[ik] !== "object") return inner[ik]; }
  }
  for (const v of Object.values(rec)) {
    if (v && typeof v === "object" && !Array.isArray(v)) { const f = findKey(v, keys, depth + 1); if (f !== undefined) return f; }
  }
  return undefined;
}
const numOf = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v)) ? Number(v) : null);
const pick = (o: unknown, keys: string[]) => numOf(findKey(o, keys));
const pickIn = (o: unknown, section: string, keys: string[]) => {
  const sec = o && typeof o === "object" ? (o as Record<string, unknown>)[section] : undefined;
  return (sec !== undefined ? pick(sec, keys) : null) ?? pick(o, keys);
};
// Structure (noms de champs et types, sans les valeurs) pour le diagnostic.
function shape(o: unknown, depth = 0): string {
  if (Array.isArray(o)) return `[${o.length ? shape(o[0], depth + 1) : ""}]`;
  if (!o || typeof o !== "object") return typeof o;
  if (depth > 3) return "{…}";
  return `{${Object.entries(o as Record<string, unknown>).slice(0, 25).map(([k, v]) => `${k}:${shape(v, depth + 1)}`).join(",")}}`;
}
function records(x: unknown): Record<string, unknown>[] {
  if (Array.isArray(x)) return x as Record<string, unknown>[];
  if (x && typeof x === "object") {
    for (const v of Object.values(x as Record<string, unknown>)) if (Array.isArray(v) && v.length && typeof v[0] === "object") return v as Record<string, unknown>[];
    return [x as Record<string, unknown>];
  }
  return [];
}
const dayOf = (o: unknown) => { const d = findKey(o, ["calendarDate", "date", "summaryDate"]); return typeof d === "string" ? d.slice(0, 10) : null; };
const iso = (d: Date) => d.toISOString().slice(0, 10);
const clamp = (n: number | null, lo: number, hi: number) => (n == null ? null : Math.min(hi, Math.max(lo, Math.round(n))));

const TYPES: Record<string, string> = {
  running: "Course", trail_running: "Trail", treadmill_running: "Course sur tapis", walking: "Marche", hiking: "Randonnée",
  cycling: "Vélo", indoor_cycling: "Vélo d'appartement", virtual_ride: "Vélo d'appartement", road_biking: "Vélo de route",
  mountain_biking: "VTT", strength_training: "Renfo", cardio: "Cardio", hiit: "HIIT", yoga: "Yoga", pilates: "Pilates",
  breathwork: "Respiration", lap_swimming: "Natation", open_water_swimming: "Natation", elliptical: "Elliptique",
  indoor_rowing: "Rameur", stair_climbing: "Escaliers", other: "Autre",
};

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ error: "Méthode non autorisée" }, 405);

  const jwt = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
  const admin = createClient(Deno.env.get("SUPABASE_URL")!, SERVICE, { auth: { persistSession: false, autoRefreshToken: false } });
  const { data: { user } } = await admin.auth.getUser(jwt);
  if (!user) return json({ error: "Non connecté" }, 401);
  const { data: me } = await admin.from("members").select("id, tandem_id").eq("user_id", user.id).maybeSingle();
  if (!me) return json({ error: "Compte introuvable" }, 404);

  let body: Record<string, unknown> = {};
  try { body = await req.json(); } catch { /* vide */ }
  const action = String(body.action ?? "sync");

  if (action === "disconnect") {
    await admin.from("connection_secrets").delete().eq("member_id", me.id).eq("provider", "garmin");
    await admin.from("connections").delete().eq("member_id", me.id).eq("provider", "garmin");
    return json({ ok: true });
  }

  let apiKey = "";
  if (action === "connect") {
    apiKey = String(body.api_key ?? "").trim();
    if (apiKey.length < 16 || apiKey.length > 512 || /\s/.test(apiKey)) return json({ error: "Clé Garmin invalide : copie-la en entier, sans espace." }, 400);
  } else {
    const { data: sec } = await admin.from("connection_secrets").select("secret").eq("member_id", me.id).eq("provider", "garmin").maybeSingle();
    if (!sec) return json({ error: "Garmin n'est pas connecté", code: "not_connected" }, 400);
    try { apiKey = await decrypt(sec.secret); } catch { return json({ error: "Clé Garmin illisible, reconnecte Garmin.", code: "reconnect" }, 400); }
  }

  const { token, status } = await garminToken(apiKey);
  if (!token) {
    if (action !== "connect") await admin.from("connections").update({ status: "erreur" }).eq("member_id", me.id).eq("provider", "garmin");
    const msg = status === 401 || status === 403
      ? "Garmin refuse cette clé : elle est peut-être expirée ou supprimée. Crée une nouvelle clé sur Garmin Connect."
      : `Garmin ne répond pas (erreur ${status}). Réessaie plus tard.`;
    return json({ error: msg, code: "reconnect" }, 400);
  }
  if (action === "connect") {
    await admin.from("connection_secrets").upsert({ member_id: me.id, provider: "garmin", secret: await encrypt(apiKey) });
    await admin.from("connections").upsert({ member_id: me.id, provider: "garmin", status: "actif" });
  }

  const days = action === "connect" || body.full ? 30 : 7;
  const end = new Date(); const start = new Date(Date.now() - (days - 1) * 86400000);
  const s = iso(start), e = iso(end);

  // 1. Activités
  let added = 0;
  const list = await gget(token, `/activitylist-service/activities/search/activities?start=0&limit=${days === 30 ? 60 : 20}`);
  for (const a of records(list)) {
    const id = a.activityId ?? a.activityUUID;
    const startRaw = (a.startTimeGMT as string) ?? (a.startTimeLocal as string);
    if (!id || !startRaw) continue;
    const st = new Date(String(startRaw).replace(" ", "T") + (a.startTimeGMT && !/Z|[+-]\d\d:?\d\d$/.test(String(startRaw)) ? "Z" : ""));
    if (isNaN(st.getTime())) continue;
    const typeKey = String((a.activityType as Record<string, unknown>)?.typeKey ?? "other");
    const { error } = await admin.from("activities").insert({
      member_id: me.id, tandem_id: me.tandem_id, source: "garmin", external_id: String(id),
      start_at: st.toISOString(),
      type: (String(a.activityName ?? "").trim() || TYPES[typeKey] || typeKey).slice(0, 60),
      duration_min: numOf(a.duration) != null ? Math.round((a.duration as number) / 60) : null,
      distance_km: numOf(a.distance) && (a.distance as number) > 0 ? Math.round((a.distance as number) / 10) / 100 : null,
      kcal: clamp(numOf(a.calories), 0, 10000),
      hr_avg: clamp(numOf(a.averageHR), 20, 240),
      hr_max: clamp(numOf(a.maxHR), 20, 250),
    });
    if (!error) added++;
    else if (error.code !== "23505") console.log("insert activité", error.message);
  }

  // 2. Données de la journée, fusionnées par date
  const rows = new Map<string, Record<string, number | null>>();
  const row = (d: string) => { if (!rows.has(d)) rows.set(d, {}); return rows.get(d)!; };
  const setIf = (d: string, k: string, v: number | null) => { if (v != null) row(d)[k] = v; };

  let summaries = records(await gget(token, `/usersummary-service/v2/dailysummaries?startDate=${s}&endDate=${e}`));
  if (!summaries.length || !dayOf(summaries[0])) {
    summaries = [];
    for (let i = 0; i < Math.min(days, 7); i++) {
      const d = iso(new Date(Date.now() - i * 86400000));
      const one = await gget(token, `/usersummary-service/usersummary/daily?calendarDate=${d}`);
      if (one) summaries.push({ ...(one as Record<string, unknown>), calendarDate: dayOf(one) ?? d });
    }
  }
  if (summaries.length) console.log("forme résumé", ["movement", "heartRate", "intensityMinutes", "stress", "bodyBattery"].map((k) => `${k}=${shape((summaries[summaries.length - 1] as Record<string, unknown>)[k])}`).join(" | ").slice(0, 3500));
  for (const o of summaries) {
    const d = dayOf(o); if (!d) continue;
    setIf(d, "steps", clamp(pickIn(o, "movement", ["totalSteps", "steps", "stepCount", "totalStepCount", "dailySteps"]), 0, 200000));
    setIf(d, "floors", clamp(pickIn(o, "movement", ["floorsAscended", "floorsClimbed", "floors", "ascended", "floorsUp"]), 0, 2000));
    setIf(d, "rhr", clamp(pickIn(o, "heartRate", ["restingHeartRate", "restingHeartRateInBeatsPerMinute", "resting", "restingValue", "rhr"]), 20, 220));
    setIf(d, "hr_avg", clamp(pickIn(o, "heartRate", ["averageHeartRate", "averageHeartRateInBeatsPerMinute", "average", "avg"]), 20, 240));
    setIf(d, "hr_max", clamp(pickIn(o, "heartRate", ["maxHeartRate", "maxHeartRateInBeatsPerMinute", "max", "maximum", "highest"]), 20, 250));
    setIf(d, "stress", clamp(pickIn(o, "stress", ["averageStressLevel", "stressLevelAverage", "averageLevel", "average", "avg", "overall"]), 0, 100));
    setIf(d, "body_battery", clamp(pickIn(o, "bodyBattery", ["bodyBatteryMostRecentValue", "mostRecent", "mostRecentValue", "latest", "endOfDay", "highest", "bodyBatteryHighestValue"]), 0, 100));
    const mod = pickIn(o, "intensityMinutes", ["moderateIntensityMinutes", "moderate", "moderateMinutes"]) ?? ((pick(o, ["moderateIntensityDurationInSeconds"]) ?? 0) / 60);
    const vig = pickIn(o, "intensityMinutes", ["vigorousIntensityMinutes", "vigorous", "vigorousMinutes"]) ?? ((pick(o, ["vigorousIntensityDurationInSeconds"]) ?? 0) / 60);
    if (mod || vig) setIf(d, "active_min", clamp((mod || 0) + (vig || 0), 0, 1440));
  }

  let nights = records(await gget(token, `/sleep-service/sleep/dailySleepSummariesByDate?startDate=${s}&endDate=${e}`));
  if (!nights.length || !dayOf(nights[0])) {
    nights = [];
    for (let i = 0; i < Math.min(days, 7); i++) {
      const d = iso(new Date(Date.now() - i * 86400000));
      const one = await gget(token, `/sleep-service/sleep/dailySleep?date=${d}`);
      if (one) nights.push({ ...(one as Record<string, unknown>), calendarDate: dayOf(one) ?? d });
    }
  }
  for (const o of nights) {
    const d = dayOf(o); if (!d) continue;
    const tot = pick(o, ["sleepTimeSeconds", "durationInSeconds", "totalSleepSeconds", "sleepDurationInSeconds"]);
    const deep = pick(o, ["deepSleepSeconds", "deepSleepDurationInSeconds"]);
    const rem = pick(o, ["remSleepSeconds", "remSleepInSeconds", "remSleepDurationInSeconds"]);
    const light = pick(o, ["lightSleepSeconds", "lightSleepDurationInSeconds"]);
    const total = tot ?? (deep != null || light != null || rem != null ? (deep || 0) + (light || 0) + (rem || 0) : null);
    setIf(d, "sleep_min", clamp(total != null ? total / 60 : null, 0, 1440));
    setIf(d, "sleep_deep_min", clamp(deep != null ? deep / 60 : null, 0, 1440));
    setIf(d, "sleep_rem_min", clamp(rem != null ? rem / 60 : null, 0, 1440));
    const sc = (o as Record<string, unknown>).sleepScores as Record<string, unknown> | undefined;
    setIf(d, "sleep_score", clamp(pick(sc?.overall ?? sc, ["value"]), 0, 100));
    if (!row(d).rhr) setIf(d, "hr_avg_sleep", null);
  }

  const hrv = records(await gget(token, `/hrv-service/hrv/daily/${s}/${e}`));
  for (const o of hrv) {
    const d = dayOf(o); if (!d) continue;
    setIf(d, "hrv", clamp(pick(o, ["lastNightAvg", "weeklyAvg", "hrvValue"]), 1, 400));
  }

  // FC au repos de secours (par jour) si le résumé ne la donne pas
  for (let i = 0; i < Math.min(days, 7); i++) {
    const d = iso(new Date(Date.now() - i * 86400000));
    if (rows.get(d)?.rhr != null) continue;
    const hr = await gget(token, `/wellness-service/wellness/dailyHeartRate?date=${d}`);
    if (hr) {
      setIf(d, "rhr", clamp(pick(hr, ["restingHeartRate", "restingHeartRateValue"]), 20, 220));
      setIf(d, "hr_max", clamp(pick(hr, ["maxHeartRate"]), 20, 250));
    }
  }

  let days_saved = 0;
  if (rows.size) {
    const { data: existing } = await admin.from("daily_metrics").select("*").eq("member_id", me.id).eq("source", "garmin").gte("day", s).lte("day", e);
    const COLS = ["steps", "floors", "rhr", "hr_avg", "hr_max", "stress", "body_battery", "hrv", "sleep_min", "sleep_deep_min", "sleep_rem_min", "sleep_score", "active_min"];
    const payload = [...rows.entries()].map(([d, v]) => {
      const old = (existing || []).find((x) => x.day === d) || {};
      const out: Record<string, unknown> = { member_id: me.id, tandem_id: me.tandem_id, day: d, source: "garmin", updated_at: new Date().toISOString() };
      for (const c of COLS) out[c] = v[c] ?? (old as Record<string, unknown>)[c] ?? null;
      return out;
    });
    const { error } = await admin.from("daily_metrics").upsert(payload, { onConflict: "member_id,day,source" });
    if (error) console.log("upsert journées", error.message); else days_saved = payload.length;
  }

  await admin.from("connections").update({ status: "actif", last_sync: new Date().toISOString() }).eq("member_id", me.id).eq("provider", "garmin");
  return json({ ok: true, added, days: days_saved });
});
