// Liste de courses de la semaine : additionne les ingrédients des recettes choisies,
// ajustés au nombre de portions, et les range par rayon.

const norm = (s) => s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/œ/g, 'oe').replace(/’/g, "'").replace(/\s+/g, ' ').trim();

export const RAYONS = [
  ['frais', '🥕 Fruits et légumes'],
  ['viande', '🍗 Viandes et poissons'],
  ['cremerie', '🧀 Crèmerie, œufs, traiteur'],
  ['feculents', '🍞 Pain, féculents, légumes secs'],
  ['epicerie', '🥫 Épicerie'],
  ['placard', '🧂 Placard : vérifie qu\'il en reste'],
];
const RAYON_OF = {
  frais: ['legumes', 'agrumes_fruits', 'pommes_de_terre', 'celeri'],
  viande: ['boeuf', 'dinde', 'jambon', 'porc', 'poulet', 'veau', 'crevettes', 'moules', 'poisson_blanc', 'poisson_gras', 'saumon'],
  cremerie: ['beurre', 'chevre', 'creme', 'emmental', 'feta', 'fromage', 'lait', 'mozzarella', 'oeufs', 'parmesan', 'yaourt', 'yaourt_soja', 'tofu', 'houmous', 'pate_brisee', 'pate_pizza'],
  feculents: ['avoine', 'boulgour', 'galette_sarrasin', 'pain_complet', 'pates_completes', 'quinoa', 'riz', 'semoule', 'wraps', 'polenta', 'lentilles', 'pois_chiches', 'haricots_rouges', 'legumineuses'],
  placard: ['herbes_epices', 'huile', 'vinaigre', 'sel'],
};
export function rayonOf(ingredientId, name = '') {
  const n = norm(name);
  if (/bouillon|fond de/.test(n)) return 'epicerie';
  if (/^(sel|poivre)\b/.test(n)) return 'placard';
  for (const [k, ids] of Object.entries(RAYON_OF)) if (ids.includes(ingredientId)) return k;
  return 'epicerie';
}

// Mots qui servent d'unité de comptage (« 2 boîtes de tomates »).
const COUNT_UNITS = ['boite', 'gousse', 'tranche', 'branche', 'sachet', 'pot', 'brique', 'botte', 'poignee', 'pincee', 'feuille', 'brin'];
const LEAD_NUM = /^\s*\d+(?:[.,]\d+)?(?:\s*\/\s*\d+)?\s*/;
const MEASURE = /^(kg|g|cl|ml|l|c\. à s\.|c\. à c\.)\s+/i;
const DE = /^(de |d'|d’|des )/i;
const singular = (w) => (w.length > 3 && /[sx]$/.test(w) && !/(ss|is|us|os|as)$/.test(w) ? w.slice(0, -1) : w);
const keyName = (name) => norm(name).replace(/\([^)]*\)/g, '').split(/[\s']+/).filter(Boolean).map(singular).join(' ');

// Découpe une ligne d'ingrédient : { name, unit, qty } avec unités de base (g, cl, c. à s., c. à c., ou un mot de comptage).
export function parseLine(l) {
  let rest = String(l.label || '').trim();
  const hasNum = LEAD_NUM.test(rest) && /^\s*\d/.test(rest);
  if (hasNum) rest = rest.replace(LEAD_NUM, '');
  let unit = l.unit || null; let qty = l.qty == null || l.qty === '' ? null : Number(l.qty);
  const m = rest.match(MEASURE);
  if (m) { rest = rest.slice(m[0].length); unit = unit || m[1].toLowerCase(); }
  else if (hasNum) {
    const w = rest.split(/\s+/)[0] || '';
    if (COUNT_UNITS.includes(singular(norm(w)))) { unit = singular(norm(w)); rest = rest.slice(w.length).trim(); }
  }
  rest = rest.replace(DE, '').trim();
  if (qty != null && Number.isNaN(qty)) qty = null;
  if (unit === 'kg' && qty != null) { unit = 'g'; qty *= 1000; }
  if (unit === 'l' && qty != null) { unit = 'cl'; qty *= 100; }
  if (unit === 'ml' && qty != null) { unit = 'cl'; qty /= 10; }
  if (qty == null) unit = null;
  return { name: rest || String(l.label || ''), unit, qty };
}

const frac = (v) => {
  const s = (Math.round(v * 4) / 4).toString().replace('.', ',');
  return s.replace(/^0,5$/, '½').replace(/^0,25$/, '¼').replace(/^0,75$/, '¾').replace(/,5$/, ' ½').replace(/,25$/, ' ¼').replace(/,75$/, ' ¾');
};
// Élision devant voyelle ou h muet (huile, herbes), pas devant h aspiré (haricots, hachis).
const elide = (name) => (/^([aeiouyéèêâîôœ]|h(uile|erbe|uître|abitude))/i.test(name) ? `d'${name}` : `de ${name}`);
const plural = (w) => (/[sxz]$/.test(w) ? w : /(eau|au|eu)$/.test(w) ? `${w}x` : `${w}s`);
const UNIT_LABEL = { boite: 'boîte', gousse: 'gousse', tranche: 'tranche', branche: 'branche', sachet: 'sachet', pot: 'pot', brique: 'brique', botte: 'botte', poignee: 'poignée', pincee: 'pincée', feuille: 'feuille', brin: 'brin' };

// Texte d'une ligne de la liste, quantité arrondie vers le haut pour ne pas manquer.
export function formatItem(it) {
  if (it.qty == null) return it.name;
  const v = it.qty;
  if (it.unit === 'g') {
    if (v >= 1000) return `${String(Math.ceil(v / 100) / 10).replace('.', ',')} kg ${elide(it.name)}`;
    return `${v >= 100 ? Math.ceil(v / 10) * 10 : Math.ceil(v / 5) * 5} g ${elide(it.name)}`;
  }
  if (it.unit === 'cl') {
    if (v >= 100) return `${String(Math.ceil(v / 10) / 10).replace('.', ',')} l ${elide(it.name)}`;
    return `${Math.ceil(v)} cl ${elide(it.name)}`;
  }
  if (it.unit === 'c. à s.' || it.unit === 'c. à c.') return `${frac(Math.ceil(v * 2) / 2)} ${it.unit} ${elide(it.name)}`;
  // On n'achète pas une demi-tomate : les pièces sont arrondies à l'unité supérieure.
  const n = Math.max(1, Math.ceil(v - 0.05));
  if (it.unit) { const u = UNIT_LABEL[it.unit] || it.unit; return `${frac(n)} ${n > 1 ? plural(u) : u} ${elide(it.name)}`; }
  const words = it.name.split(' ');
  if (n > 1 && it.plural) return `${frac(n)} ${it.plural}`;
  words[0] = n > 1 ? plural(words[0]) : singular(words[0]);
  return `${frac(n)} ${words.join(' ')}`;
}

// meals : [{ recipe, portions }] ; ingredientsByRecipe : { recipe_id: [{ label, qty, unit, ingredient_id }] }
export function buildShoppingList(meals, ingredientsByRecipe) {
  const items = new Map();
  for (const { recipe, portions } of meals) {
    const factor = (portions || 2) / (recipe.servings || 4);
    for (const l of ingredientsByRecipe[recipe.id] || []) {
      if (l.ingredient_id === 'eau' || /restant|^sel(,| et|$)|^poivre$/i.test(l.label || '')) continue;
      const p = parseLine(l);
      if (/^eau\b/i.test(p.name)) continue;
      const kn = keyName(p.name);
      const key = `${kn}|${p.unit || (p.qty == null ? '-' : '#')}`;
      let it = items.get(key);
      if (!it) { it = { key, name: p.name, unit: p.unit, qty: p.qty == null ? null : 0, rayon: rayonOf(l.ingredient_id, p.name), from: [] }; items.set(key, it); }
      if (p.qty != null) {
        it.qty += p.qty * factor;
        if (!p.unit && p.qty > 1 && !it.plural) it.plural = p.name;
        if (!p.unit && p.qty <= 1) it.name = p.name;
      }
      if (!it.from.includes(recipe.name)) it.from.push(recipe.name);
    }
  }
  // Une ligne « parmesan » sans quantité est inutile si « 40 g de parmesan » est déjà listé.
  const withQty = new Set([...items.values()].filter((i) => i.qty != null).map((i) => i.key.split('|')[0]));
  const out = [...items.values()].filter((i) => i.qty != null || !withQty.has(i.key.split('|')[0]));
  for (const it of out) { it.text = formatItem(it); if (it.qty == null) it.rayon = it.rayon === 'frais' || it.rayon === 'cremerie' ? it.rayon : 'placard'; }
  return RAYONS.map(([k, label]) => ({ key: k, label, items: out.filter((i) => i.rayon === k).sort((a, b) => keyName(a.name).localeCompare(keyName(b.name))) })).filter((g) => g.items.length);
}

// Texte pour Notes (iPhone) ou Keep (Android) : une ligne par article, sans puce, pour que
// « liste à cocher » (Notes) ou « Afficher les cases » (Keep) transforme chaque ligne en case.
export function shoppingText(groups, title) {
  return [title, ...groups.flatMap((g) => ['', g.label, ...g.items.map((i) => i.text)])].join('\n');
}
