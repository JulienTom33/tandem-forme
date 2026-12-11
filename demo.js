// Mode démo : remplace le client Supabase par une fausse base gardée dans le navigateur.
// Une utilisatrice (Camille) et un faux conjoint (Alex), un programme en cours, des recettes réelles.
// Rien n'est envoyé au serveur. Lancement : ?demo=1 (ou ?demo=dimanche pour simuler dimanche 19 h).
import { generatePlan, iso, addDays, mondayOf } from './program.js';

const KEY = 'tf_demo_db';
const ME = 'demo-camille'; const PARTNER = 'demo-alex'; const TANDEM = 'demo-tandem';
let DB = null;

const save = () => { try { localStorage.setItem(KEY, JSON.stringify(DB)); } catch {} };
const uid = () => (crypto.randomUUID ? crypto.randomUUID() : `id-${Date.now()}-${Math.random().toString(16).slice(2)}`);

async function seed() {
  const [rec, details] = await Promise.all([
    fetch('/data/demo-recettes.json').then((r) => r.json()),
    fetch('/data/recipes_details.json').then((r) => r.json()).catch(() => []),
  ]);
  const det = Object.fromEntries((details || []).map((d) => [d.id, d]));
  const recipes = rec.r.map(([id, name, minutes, servings, protein, dish_type, season, is_treat, lunchbox, kcal_portion, course]) => ({
    id, name, minutes, servings, protein, dish_type, season, is_treat, lunchbox, kcal_portion, course,
    steps: det[id]?.steps || ['Recette détaillée disponible dans l\'appli réelle.'], prep_min: det[id]?.prep_min ?? null, cook_min: det[id]?.cook_min ?? null,
    tip: det[id]?.tip || null, variant: det[id]?.variant || null, storage: det[id]?.storage || null, nutrition: det[id]?.nutrition || null,
  }));
  const pos = {};
  const recipe_ingredients = rec.i.map(([recipe_id, label, qty, unit, ingredient_id]) => ({ recipe_id, position: (pos[recipe_id] = (pos[recipe_id] || 0) + 1), label, qty, unit, ingredient_id }));
  const recipe_allergens = recipes.map((r) => ({ recipe_id: r.id, allergens: rec.a[r.id]?.[0] || [], diets_excluded: rec.a[r.id]?.[1] || [] }));

  const now = new Date().toISOString();
  const today = iso(new Date());
  const common = { tandem_id: TANDEM, onboarded_at: now, health: { zones: [] }, nutrition: { allergens: [], diets: [], dislikes: '' }, notif_prefs: null };
  const members = [
    { ...common, id: ME, user_id: 'demo-user', first_name: 'Camille', color: 'corail', email: 'camille@demo.local', fitness: { level: 2, run: 1, assessed_at: now, dismissed_at: now }, availability: { days: [0, 2, 4, 5], sessions: 3, minutes: 30 } },
    { ...common, id: PARTNER, user_id: 'demo-partner', first_name: 'Alex', color: 'ocean', email: 'alex@demo.local', fitness: { level: 2, run: 2, assessed_at: now, dismissed_at: now }, availability: { days: [0, 2, 4, 6], sessions: 3, minutes: 30 } },
  ];
  const settings = { equipment: ['tapis', 'halteres', 'marche', 'course'], weeks: 6, run_from_week: 1 };
  const start = addDays(mondayOf(today), -14);
  const plan = { id: 'demo-plan', tandem_id: TANDEM, start_date: start, weeks: 6, active: true, created_at: now, data: generatePlan({ ...settings, mode: 'couple', start_date: start, weeks: 6 }, members) };
  // Séances cochées sur la semaine passée et la semaine en cours, pour que le point hebdo ait du contenu.
  const checks = [];
  for (const [day, d] of Object.entries(plan.data.days)) {
    if (day >= today) continue;
    for (const s of d.sessions) {
      if (s.optional) continue;
      for (const m of s.for || []) if ((day.charCodeAt(9) + m.length) % 4 !== 0) checks.push({ member_id: m, tandem_id: TANDEM, day, session_key: s.key, source: 'manuel', done_at: now, feeling: 3 });
    }
  }
  return {
    members, tandems: [{ id: TANDEM, captain_member_id: ME, mode: 'couple', settings, created_at: now }],
    plans: [plan], checks, recipes, recipe_ingredients, recipe_allergens,
    meals: [], weekly_reviews: [], plan_requests: [], activities: [], daily_metrics: [], weights: [], journal: [], suggestions: [],
    connections: [], push_subscriptions: [], feedback: [], ingredients: [],
  };
}

const CONFLICT = { checks: ['member_id', 'day', 'session_key'], weekly_reviews: ['member_id', 'week_start'], daily_metrics: ['member_id', 'day'], journal: ['member_id', 'day'], push_subscriptions: ['endpoint'] };

function query(table) {
  const st = { f: [], op: 'select', payload: null, opts: null, order: [], limit: null, one: null };
  const api = {
    select() { return api; },
    eq(c, v) { st.f.push((r) => r[c] === v); return api; },
    neq(c, v) { st.f.push((r) => r[c] !== v); return api; },
    gt(c, v) { st.f.push((r) => r[c] > v); return api; },
    gte(c, v) { st.f.push((r) => r[c] >= v); return api; },
    lt(c, v) { st.f.push((r) => r[c] < v); return api; },
    lte(c, v) { st.f.push((r) => r[c] <= v); return api; },
    in(c, v) { st.f.push((r) => v.includes(r[c])); return api; },
    is(c, v) { st.f.push((r) => (v === null ? r[c] == null : r[c] === v)); return api; },
    not(c, op, v) { st.f.push((r) => (op === 'is' && v === null ? r[c] != null : r[c] !== v)); return api; },
    or(expr) {
      const parts = String(expr).split(',').map((p) => p.split('.'));
      st.f.push((r) => parts.some(([c, op, v]) => (op === 'is' ? r[c] == null : op === 'eq' ? String(r[c]) === v : true)));
      return api;
    },
    match(o) { Object.entries(o).forEach(([k, v]) => st.f.push((r) => r[k] === v)); return api; },
    order(c, o = {}) { st.order.push([c, o.ascending !== false]); return api; },
    limit(n) { st.limit = n; return api; },
    range(a, b) { st.limit = b + 1; return api; },
    single() { st.one = 'single'; return api; },
    maybeSingle() { st.one = 'maybe'; return api; },
    insert(p) { st.op = 'insert'; st.payload = p; return api; },
    update(p) { st.op = 'update'; st.payload = p; return api; },
    upsert(p, o) { st.op = 'upsert'; st.payload = p; st.opts = o; return api; },
    delete() { st.op = 'delete'; return api; },
    then(res, rej) { return Promise.resolve().then(run).then(res, rej); },
  };
  function run() {
    DB[table] = DB[table] || [];
    const rows = DB[table];
    const ok = (r) => st.f.every((f) => f(r));
    const stamp = (p) => ({ id: uid(), created_at: new Date().toISOString(), ...p });
    let out = [];
    if (st.op === 'insert') { out = [].concat(st.payload).map(stamp); rows.push(...out); save(); }
    else if (st.op === 'upsert') {
      const keys = st.opts?.onConflict ? st.opts.onConflict.split(',').map((s) => s.trim()) : CONFLICT[table] || ['id'];
      for (const p of [].concat(st.payload)) {
        const hit = rows.find((r) => keys.every((k) => r[k] === p[k]));
        if (hit) { Object.assign(hit, p); out.push(hit); } else { const n = stamp(p); rows.push(n); out.push(n); }
      }
      save();
    } else if (st.op === 'update') { out = rows.filter(ok); out.forEach((r) => Object.assign(r, st.payload)); save(); }
    else if (st.op === 'delete') { out = rows.filter(ok); DB[table] = rows.filter((r) => !ok(r)); save(); }
    else out = rows.filter(ok);
    out = out.map((r) => JSON.parse(JSON.stringify(r)));
    for (const [c, asc] of [...st.order].reverse()) out.sort((a, b) => (a[c] === b[c] ? 0 : (a[c] > b[c] ? 1 : -1) * (asc ? 1 : -1)));
    if (st.limit != null) out = out.slice(0, st.limit);
    if (st.one) {
      if (st.one === 'single' && out.length !== 1 && st.op === 'select') return { data: null, error: { message: 'Aucune ligne (démo)', code: 'PGRST116' } };
      return { data: out[0] || null, error: null };
    }
    return { data: st.op === 'select' ? out : out, error: null, count: out.length };
  }
  return api;
}

async function rpc(name, args = {}) {
  if (name === 'plan_create') {
    DB.plans.forEach((p) => { p.active = false; });
    const p = { id: uid(), tandem_id: TANDEM, start_date: args.p_data?.start_date, weeks: args.p_data?.weeks || 6, data: args.p_data, active: true, created_at: new Date().toISOString() };
    DB.plans.push(p); save(); return { data: p.id, error: null };
  }
  if (name === 'plan_update_data') { const p = DB.plans.find((x) => x.active); if (p) { p.data = args.p_data || args.data || p.data; save(); } return { data: null, error: null }; }
  if (name === 'claim_member') return { data: null, error: null };
  return { data: null, error: null };
}

export function exitDemo(reset = false) {
  try { sessionStorage.removeItem('tf_demo'); sessionStorage.removeItem('tf_demo_day'); if (reset) localStorage.removeItem(KEY); } catch {}
}

export async function createClient() {
  try { DB = JSON.parse(localStorage.getItem(KEY) || 'null'); } catch { DB = null; }
  if (!DB || !DB.members) { DB = await seed(); save(); }
  const session = { user: { id: 'demo-user', email: 'camille@demo.local', user_metadata: { password_set: true, tour_done: true } } };
  const off = async () => ({ data: null, error: { message: 'Indisponible en mode démo' } });
  return {
    from: query, rpc,
    auth: {
      getSession: async () => ({ data: { session } }),
      getUser: async () => ({ data: { user: session.user } }),
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
      updateUser: async (p) => { Object.assign(session.user.user_metadata, p?.data || {}); return { data: { user: session.user }, error: null }; },
      signOut: async () => { exitDemo(); location.href = location.pathname; return { error: null }; },
      signInWithOtp: off, signInWithPassword: off, verifyOtp: off, resetPasswordForEmail: off,
    },
    functions: { invoke: off },
  };
}
