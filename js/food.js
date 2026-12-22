// Voeding: producten, dagboek, doelen, Open Food Facts en de NEVO-tabel (RIVM).
// Voedingswaarden staan per 100 g (of 100 ml) in food.n: kcal, p (eiwit), c (koolhydraten), sug (suikers),
// f (vet), sat (verzadigd vet), fib (vezels), salt (zout). Dagboekregels bewaren een momentopname van de waarden.
import { S, persist, photoKeys, deletePhoto } from './store.js';
import { uid, normName, pad, dateStrToTs, addDays } from './util.js';
import { planFor } from './plan.js';

export const NUTR = ['kcal', 'p', 'c', 'sug', 'f', 'sat', 'fib', 'salt'];
export const MEALS = ['b', 'l', 'd', 's'];

const r1 = (v) => Math.round(v * 10) / 10;
const r2 = (v) => Math.round(v * 100) / 100;
const num = (v) => (v == null || v === '' || !isFinite(+v) ? null : +v);

// ---------- Dagen ----------
export const dayKey = (ts) => { const d = new Date(ts); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
export const keyTs = (key) => dateStrToTs(key);
export const shiftKey = (key, n) => dayKey(addDays(keyTs(key), n));
export const todayKey = () => dayKey(Date.now());

export const getDay = (key) => S.foodDays[key] || { id: key, items: [] };
export function saveDay(day) {
  if (day.items.length) S.foodDays[day.id] = day; else delete S.foodDays[day.id];
  return persist('foodDays');
}

// Maaltijd die past bij het tijdstip
export function mealNow() {
  const h = new Date().getHours() + new Date().getMinutes() / 60;
  if (h >= 5 && h < 10.5) return 'b';
  if (h >= 11.5 && h < 14.5) return 'l';
  if (h >= 17 && h < 21) return 'd';
  return 's';
}

// ---------- Eetmomenten ----------
// De vaste momenten (b/l/d/s) plus eigen momenten zoals "Brunch", op een plek naar keuze.
// Staat in S.settings.food.moments als [{ id }, { id, name }, …] (volgorde = volgorde op het scherm)
// en gaat mee met de voorkeuren naar je account. Zonder lijst: alleen de vaste vier.
const MOMENT_ID = /^m[a-z0-9]{4,24}$/;
export function moments() {
  const raw = S.settings.food && Array.isArray(S.settings.food.moments) ? S.settings.food.moments : null;
  if (!raw) return MEALS.map((id) => ({ id }));
  const out = [];
  const seen = new Set();
  for (const m of raw) {
    if (!m || typeof m.id !== 'string' || seen.has(m.id)) continue;
    if (MEALS.includes(m.id)) out.push({ id: m.id });
    else if (MOMENT_ID.test(m.id) && typeof m.name === 'string' && m.name.trim()) out.push({ id: m.id, name: m.name.trim().slice(0, 30) });
    else continue;
    seen.add(m.id);
  }
  // De vaste momenten raken nooit kwijt
  MEALS.forEach((id) => { if (!seen.has(id)) out.push({ id }); });
  return out;
}
export const mealIds = () => moments().map((m) => m.id);
export const isCustomMeal = (id) => !MEALS.includes(id);
export const momentName = (id) => { const m = moments().find((x) => x.id === id); return m && m.name ? m.name : null; };
// Regels van een moment; regels van een moment dat niet meer bestaat vallen onder Tussendoor
export function mealItems(items, m, ids = mealIds()) {
  return items.filter((e) => e.meal === m || (m === 's' && !ids.includes(e.meal)));
}
function saveMoments(list) {
  S.settings.food = { ...(S.settings.food || {}), moments: list.map((m) => (m.name ? { id: m.id, name: m.name } : { id: m.id })) };
  persist('settings');
}
// afterId null = bovenaan
export function addMoment(name, afterId) {
  const list = moments();
  const m = { id: 'm' + uid(), name: name.trim().slice(0, 30) };
  list.splice(afterId ? list.findIndex((x) => x.id === afterId) + 1 : 0, 0, m);
  saveMoments(list);
  return m;
}
export function renameMoment(id, name) {
  const list = moments();
  const m = list.find((x) => x.id === id);
  if (!m || !m.name) return;
  m.name = name.trim().slice(0, 30);
  saveMoments(list);
}
export function moveMoment(id, afterId) {
  const list = moments();
  const i = list.findIndex((x) => x.id === id);
  if (i < 0 || id === afterId) return;
  const [m] = list.splice(i, 1);
  list.splice(afterId ? list.findIndex((x) => x.id === afterId) + 1 : 0, 0, m);
  saveMoments(list);
}
export const momentCount = (id) => Object.values(S.foodDays).reduce((n, d) => n + d.items.filter((e) => e.meal === id).length, 0);
// Eigen moment weg: wat erop gelogd stond gaat naar Tussendoor
export function deleteMoment(id) {
  if (!isCustomMeal(id)) return;
  let moved = false;
  Object.values(S.foodDays).forEach((d) => d.items.forEach((e) => { if (e.meal === id) { e.meal = 's'; moved = true; } }));
  if (moved) persist('foodDays');
  saveMoments(moments().filter((x) => x.id !== id));
}

// ---------- Rekenen ----------
export function scale(n, grams) {
  const o = {};
  for (const k of NUTR) o[k] = n && n[k] != null ? r1((n[k] * grams) / 100) : null;
  if (o.salt != null && n && n.salt != null) o.salt = r2((n.salt * grams) / 100);
  return o;
}
export function sumItems(items) {
  const o = {};
  NUTR.forEach((k) => { o[k] = 0; });
  for (const it of items) for (const k of NUTR) o[k] += (it.n && it.n[k]) || 0;
  return o;
}
export const sumDay = (key) => sumItems(getDay(key).items);

// ---------- Producten ----------
export const foodById = (id) => S.foods.find((f) => f.id === id);
export const foodByCode = (code) => S.foods.find((f) => f.code && f.code === code);
export function upsertFood(f) {
  const i = S.foods.findIndex((x) => x.id === f.id);
  if (i >= 0) S.foods[i] = f; else S.foods.push(f);
  persist('foods');
  return f;
}
export function deleteFood(id) {
  S.foods = S.foods.filter((f) => f.id !== id);
  persist('foods');
  if (photoKeys.has(photoKey(id))) deletePhoto(photoKey(id));
}
// Eigen foto van een product (synchroniseert mee zoals de foto's van apparaten)
export const photoKey = (id) => 'food|' + id;
export const hasOwnPhoto = (id) => !!id && photoKeys.has(photoKey(id));
export const foodName = (f) => (f ? (S.settings.lang === 'en' && f.nameEn ? f.nameEn : f.name) || '?' : '?');
export const recentFoods = () => S.foods.filter((f) => f.used).sort((a, b) => b.used - a.used);
export const favFoods = () => S.foods.filter((f) => f.fav).sort((a, b) => foodName(a).localeCompare(foodName(b)));
export const ownFoods = () => S.foods.filter((f) => f.src === 'own').sort((a, b) => foodName(a).localeCompare(foodName(b)));

// Dagboekregel voor een hoeveelheid: amt gram/ml, of amt porties (por)
export function makeEntry(food, { amt, por, meal }) {
  const g = por ? amt * por.g : amt;
  return {
    id: uid(),
    food: food.id,
    name: food.name,
    ...(food.nameEn ? { nameEn: food.nameEn } : {}),
    brand: food.brand || '',
    src: food.src,
    unit: food.unit || 'g',
    meal,
    amt,
    por: por ? { name: por.name, g: por.g } : null,
    g: r1(g),
    n: scale(food.n, g),
    t: Date.now(),
  };
}
// Snel toevoegen: kcal (en eventueel macro's) voor 1 portie, keer het aantal porties (count).
// por = naam van de portie ("1 bord", "250 g"), per = waarden voor 1 portie. Regels van vóór 1.23.0: amt 0, geen per.
export function quickEntry({ name, kcal, p, c, f, meal, por, count }) {
  const k = count > 0 ? count : 1;
  const v = (x) => (x == null ? null : r1(x));
  const per = { kcal: r1(kcal || 0), p: v(p), c: v(c), f: v(f) };
  const tot = (x) => (x == null ? null : r1(x * k));
  return {
    id: uid(), food: null, name: name || '', brand: '', src: 'quick', unit: 'g', meal, amt: k, por: por ? { name: por, g: 0 } : null, g: 0,
    per,
    n: { kcal: tot(per.kcal), p: tot(per.p), c: tot(per.c), sug: null, f: tot(per.f), sat: null, fib: null, salt: null },
    t: Date.now(),
  };
}
// Waarden voor 1 portie van een snelle regel (oude regels: de hele regel is 1 portie)
export const quickPer = (e) => e.per || { kcal: e.n.kcal, p: e.n.p, c: e.n.c, f: e.n.f };
export const quickCount = (e) => (e.per && e.amt > 0 ? e.amt : 1);
export const entryName = (e) => (S.settings.lang === 'en' && e.nameEn ? e.nameEn : e.name);

// ---------- Maaltijden (recepten met porties) ----------
// S.meals: { id, name, serves, items, used?, last? }. items = dagboekregels van de ingrediënten (makeEntry of
// quickEntry) voor het hele recept; serves = hoeveel porties dat is (standaard 1, ook voor maaltijden van vóór 1.23.0).
// In het dagboek wordt een maaltijd één regel: src 'meal', amt = aantal porties, parts = de ingrediënten voor die porties.
export const mealServes = (ml) => (ml && ml.serves > 0 ? ml.serves : 1);
function roundN(n) {
  const o = {};
  for (const k of NUTR) o[k] = n[k] == null ? null : k === 'salt' ? r2(n[k]) : r1(n[k]);
  return o;
}
// Regel (of ingrediënt) keer factor k: grammen, aantal en voedingswaarden
export function scaleEntry(e, k) {
  const n = {};
  for (const key of NUTR) n[key] = e.n && e.n[key] != null ? e.n[key] * k : null;
  return { ...e, amt: r2((e.amt || 0) * k), g: r1((e.g || 0) * k), n: roundN(n) };
}
// Ingrediënt in een dagboekregel: zonder id, eetmoment en tijd
const partOf = (e) => {
  const { id, meal, t, ...rest } = e; // eslint-disable-line no-unused-vars
  return rest;
};
function totalsOf(parts) {
  const n = {};
  for (const k of NUTR) {
    const vals = parts.map((x) => x.n && x.n[k]).filter((x) => x != null);
    n[k] = vals.length ? vals.reduce((a, b) => a + b, 0) : null;
  }
  if (n.kcal == null) n.kcal = 0;
  return roundN(n);
}
// Ingrediënten voor een aantal porties: uit een maaltijd (ml) of uit een bestaande dagboekregel (entry)
export function mealParts(src, portions) {
  if (src.src === 'meal') return (src.parts || []).map((p) => scaleEntry(p, src.amt > 0 ? portions / src.amt : 1));
  return (src.items || []).map((e) => scaleEntry(partOf(e), portions / mealServes(src)));
}
export function mealTotals(src, portions) { return totalsOf(mealParts(src, portions)); }
export function mealEntry(src, portions, meal) {
  const parts = mealParts(src, portions);
  return {
    id: uid(), food: null, mealId: src.src === 'meal' ? src.mealId : src.id, name: src.name, brand: '', src: 'meal', unit: 'g', meal,
    amt: portions, por: null, g: r1(parts.reduce((a, p) => a + (p.g || 0), 0)), n: totalsOf(parts), parts, t: Date.now(),
  };
}
// Een maaltijd in het dagboek terug naar losse ingrediënten (bijv. om een eetmoment als maaltijd op te slaan)
export const flattenEntries = (items) => items.flatMap((e) => (e.src === 'meal' && Array.isArray(e.parts)
  ? e.parts.map((p) => ({ ...p, id: uid(), meal: e.meal, t: e.t }))
  : [e]));
export const mealById = (id) => S.meals.find((m) => m.id === id);
export function saveMeal(ml) {
  const i = S.meals.findIndex((x) => x.id === ml.id);
  if (i >= 0) S.meals[i] = ml; else S.meals.push(ml);
  persist('meals');
  return ml;
}
export function deleteMeal(id) {
  S.meals = S.meals.filter((m) => m.id !== id);
  persist('meals');
  if (hasMealPhoto(id)) deletePhoto(mealPhotoKey(id));
}
// Eigen foto van een maaltijd (1.28.0), synchroniseert mee zoals de andere foto's
export const mealPhotoKey = (id) => 'meal|' + id;
export const hasMealPhoto = (id) => !!id && photoKeys.has(mealPhotoKey(id));

// Onthouden wat je het laatst at (voor "recent" en als standaardhoeveelheid)
export function markUsed(food, amt, por) {
  food.used = Date.now();
  food.last = { amt, por: por ? por.name : null };
  upsertFood(food);
}

// ---------- Doelen ----------
export const DEFAULT_GOALS = { kcal: 2400, p: 150, c: 260, f: 75, train: 0 };
export const goals = () => ({ ...DEFAULT_GOALS, ...((S.settings.food && S.settings.food.goals) || {}) });
export function setGoals(g) {
  S.settings.food = { ...(S.settings.food || {}), goals: g };
  persist('settings');
}
export const calcProfile = () => (S.settings.food && S.settings.food.calc) || null;
export function setCalcProfile(c) {
  S.settings.food = { ...(S.settings.food || {}), calc: c };
  persist('settings');
}

export function dayWorkouts(key) {
  const a = keyTs(key);
  const b = addDays(a, 1);
  return S.sessions.filter((s) => s.start >= a && s.start < b);
}
// Geplande training op een dag in de toekomst (uit je routine of een aangepaste dag).
// Optioneel ("of rust") telt niet mee: misschien wordt het rust.
export const dayPlanned = (key) => (key > todayKey() ? planFor(keyTs(key)).items.filter((it) => !it.opt) : []);
export const isTrainDay = (key) => dayWorkouts(key).length > 0
  || !!(S.active && S.active.start >= keyTs(key) && S.active.start < addDays(keyTs(key), 1))
  || dayPlanned(key).length > 0;

// Doel voor een dag: op trainingsdagen komt de extra energie bij de koolhydraten
export function dayGoals(key) {
  const g = goals();
  const train = isTrainDay(key) && g.train > 0;
  return { ...g, kcal: g.kcal + (train ? g.train : 0), c: g.c + (train ? Math.round(g.train / 4) : 0), extra: train ? g.train : 0 };
}

// Mifflin-St Jeor; aim = kcal per dag erbij of eraf (afvallen −500, aankomen +300)
export function calcGoals({ sex, age, cm, kg, act, aim }) {
  const bmr = 10 * kg + 6.25 * cm - 5 * age + (sex === 'f' ? -161 : 5);
  const tdee = bmr * act;
  const kcal = Math.round((tdee + aim) / 10) * 10;
  const p = Math.round(kg * (aim < 0 ? 2 : 1.8));
  const f = Math.round((kcal * 0.25) / 9);
  const c = Math.max(0, Math.round((kcal - p * 4 - f * 9) / 4));
  return { kcal, p, c, f, bmr: Math.round(bmr), tdee: Math.round(tdee) };
}

// ---------- NEVO (Nederlands Voedingsstoffenbestand) ----------
export const NEVO_REF = 'NEVO online, version 2025/9.0. RIVM, Bilthoven';
let nevo = null;
let nevoGroups = [];
let nevoP = null;
export function loadNevo() {
  if (nevo) return Promise.resolve(nevo);
  if (!nevoP) {
    nevoP = fetch(new URL('../data/nevo.json', import.meta.url).href)
      .then((r) => { if (!r.ok) throw new Error('nevo ' + r.status); return r.json(); })
      .then((j) => {
        nevoGroups = j.groups;
        nevo = j.rows.map((r) => ({
          code: r[0], nl: r[1], en: r[2], group: r[3], unit: r[4],
          n: { kcal: r[5], p: r[6], c: r[7], sug: r[8], f: r[9], sat: r[10], fib: r[11], salt: r[12] == null ? null : r2((r[12] * 2.5) / 1000) },
          syn: r[13] || '',
          key: normName(r[1] + ' ' + (r[13] || '')),
          keyEn: normName(r[2]),
        }));
        return nevo;
      })
      .catch((e) => { nevoP = null; throw e; });
  }
  return nevoP;
}
export const nevoGroup = (i) => { const g = nevoGroups[i]; return g ? g[S.settings.lang === 'en' ? 1 : 0] : ''; };
export const nevoFood = (r) => ({ id: 'nevo-' + r.code, src: 'nevo', nevo: r.code, group: r.group, name: r.nl, nameEn: r.en, brand: '', unit: r.unit, n: { ...r.n }, portions: [] });
// Productgroep van een NEVO-product (ook voor producten die vóór 1.11.0 zijn opgeslagen, zonder group)
export function groupOf(f) {
  if (!f || f.src !== 'nevo') return null;
  if (f.group != null) return f.group;
  const r = nevo && nevo.find((x) => x.code === f.nevo);
  return r ? r.group : null;
}

// ---------- Zoeken (eigen + gebruikte producten en NEVO; online apart) ----------
function score(key, words) {
  let s = 0;
  for (const w of words) {
    const i = key.indexOf(w);
    if (i < 0) return -1;
    s += i === 0 ? 0 : key[i - 1] === ' ' ? 1 : 3;
  }
  return s + key.length / 60;
}
export async function searchLocal(q) {
  const words = normName(q).split(' ').filter(Boolean);
  if (!words.length) return [];
  const out = [];
  for (const f of S.foods) {
    const s = score(normName(`${f.name} ${f.nameEn || ''} ${f.brand || ''}`), words);
    if (s >= 0) out.push({ food: f, s: s - (f.used ? 2 : 0) - (f.fav ? 1 : 0) });
  }
  let rows = [];
  try { rows = await loadNevo(); } catch (e) { /* offline en nog niet geladen */ }
  const en = S.settings.lang === 'en';
  for (const r of rows) {
    if (S.foods.some((f) => f.nevo === r.code)) continue;
    const s = score(en ? r.keyEn + ' ' + r.key : r.key, words);
    if (s >= 0) out.push({ nevo: r, s: s + 0.5 });
  }
  out.sort((a, b) => a.s - b.s);
  return out.slice(0, 60);
}

// ---------- Open Food Facts ----------
const OFF_FIELDS = 'code,product_name,product_name_nl,product_name_en,generic_name_nl,brands,nutriments,serving_size,serving_quantity,quantity,image_front_small_url';
// Zoeken geeft niet altijd image_front_small_url; met "images" kunnen we de fotolink zelf maken
const SEARCH_FIELDS = OFF_FIELDS + ',images';
const IMG_BASE = 'https://images.openfoodfacts.org/images/products/';

// Foto van de voorkant (200 px), gemaakt door gebruikers van Open Food Facts (CC BY-SA)
function offImg(p, code) {
  const u = p.image_front_small_url;
  if (typeof u === 'string' && u.startsWith(IMG_BASE)) return u;
  const sel = p.images && p.images.selected && p.images.selected.front;
  if (!sel || typeof sel !== 'object') return null;
  const lang = sel.nl ? 'nl' : sel.en ? 'en' : Object.keys(sel)[0];
  const rev = lang && sel[lang] && sel[lang].rev;
  if (!/^[a-z]{2}$/.test(lang || '') || !/^\d+$/.test(String(rev || ''))) return null;
  const folder = code.length > 8 ? code.replace(/^(\d{3})(\d{3})(\d{3})(\d+)$/, '$1/$2/$3/$4') : code;
  return `${IMG_BASE}${folder}/front_${lang}.${rev}.200.jpg`;
}

function brandOf(b) {
  if (!b) return '';
  if (Array.isArray(b)) {
    const s = String(b[0] || '').replace(/^[a-z]{2}:/, '').replace(/-/g, ' ').trim();
    return s.replace(/(^|\s)\S/g, (c) => c.toUpperCase());
  }
  return String(b).split(',')[0].trim();
}

export function offToFood(p, code) {
  const nm = p.nutriments || {};
  let kcal = num(nm['energy-kcal_100g']);
  if (kcal == null && num(nm['energy-kj_100g']) != null) kcal = num(nm['energy-kj_100g']) / 4.184;
  if (kcal == null && num(nm.energy_100g) != null) kcal = num(nm.energy_100g) / 4.184;
  let salt = num(nm.salt_100g);
  if (salt == null && num(nm.sodium_100g) != null) salt = num(nm.sodium_100g) * 2.5;
  const g1 = (v) => (num(v) == null ? null : r1(num(v)));
  const n = {
    kcal: kcal == null ? null : Math.round(kcal),
    p: g1(nm.proteins_100g), c: g1(nm.carbohydrates_100g), sug: g1(nm.sugars_100g),
    f: g1(nm.fat_100g), sat: g1(nm['saturated-fat_100g']), fib: g1(nm.fiber_100g),
    salt: salt == null ? null : r2(salt),
  };
  const name = String(p.product_name_nl || p.product_name || p.product_name_en || p.generic_name_nl || '').trim();
  const q = String(p.quantity || '');
  const unit = /\d\s*(ml|cl|dl|l)\b/i.test(q) && !/\d\s*(k?g)\b/i.test(q) ? 'ml' : 'g';
  const portions = [];
  const sq = num(p.serving_quantity);
  if (sq && sq > 0 && sq < 5000) portions.push({ name: String(p.serving_size || '').trim().slice(0, 40) || '1×', g: r1(sq) });
  const c = String(code || p.code || '');
  const img = /^\d{8,14}$/.test(c) ? offImg(p, c) : null;
  return { id: 'off-' + c, src: 'off', code: c, name, brand: brandOf(p.brands), unit, n, portions, ...(img ? { img } : {}) };
}

// Product opzoeken op barcode (null = niet gevonden)
export async function offLookup(code) {
  const r = await fetch(`https://world.openfoodfacts.org/api/v2/product/${encodeURIComponent(code)}?fields=${OFF_FIELDS}`);
  if (r.status === 404) return null;
  if (!r.ok) throw new Error('off ' + r.status);
  const j = await r.json();
  if (!j || j.status !== 1 || !j.product) return null;
  return offToFood(j.product, code);
}

// Zoeken op naam. Open Food Facts vraagt om zuinig te zoeken: de app zoekt pas na een pauze in het typen
// (zie views/food.js) en onthoudt resultaten per zoekterm. signal = AbortSignal om een oude zoekopdracht af te breken.
export async function offSearch(q, signal) {
  const clean = String(q).replace(/[:"()[\]{}^~*?\\/!+\-|&]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!clean) return [];
  const run = async (qq) => {
    const r = await fetch('https://search.openfoodfacts.org/search?langs=nl,en&page_size=25&fields=' + SEARCH_FIELDS + '&q=' + encodeURIComponent(qq), { signal });
    if (!r.ok) throw new Error('search ' + r.status);
    return (await r.json()).hits || [];
  };
  // Eerst alleen producten die in Nederland verkocht worden; niets gevonden, dan wereldwijd
  let hits = await run(`${clean} countries:"en:netherlands"`).catch((e) => { if (e.name === 'AbortError') throw e; return []; });
  if (!hits.length) hits = await run(clean);
  const seen = new Set();
  return hits
    .map((h) => offToFood(h, h.code))
    .filter((f) => f.code && f.name && f.n.kcal != null && !seen.has(f.code) && seen.add(f.code));
}

// ---------- Foto's aanvullen voor producten van vóór 1.11.0 ----------
const RETRY = 30 * 864e5;
export const needsImg = (f) => !!f && f.src === 'off' && !f.img && /^\d{8,14}$/.test(f.code || '') && !(f.imgTried > Date.now() - RETRY);

// Haalt de foto van één opgeslagen product op; true als er een foto bij kwam
export async function fillImg(id) {
  const f0 = foodById(id);
  if (!needsImg(f0)) return false;
  const p = await offLookup(f0.code);
  const f = foodById(id);
  if (!f) return false;
  if (p && p.img) f.img = p.img; else f.imgTried = Date.now();
  upsertFood(f);
  return !!f.img;
}

// Op de achtergrond, een paar per keer; geeft het aantal nieuwe foto's terug
let filling = false;
export async function backfill(max = 12) {
  if (filling || !navigator.onLine) return 0;
  filling = true;
  let n = 0;
  try {
    // Productgroep bij NEVO-producten (voor het icoontje)
    if (S.foods.some((f) => f.src === 'nevo' && f.group == null)) {
      const rows = await loadNevo().catch(() => null);
      if (rows) {
        let changed = 0;
        for (const f of S.foods) {
          if (f.src !== 'nevo' || f.group != null) continue;
          const r = rows.find((x) => x.code === f.nevo);
          if (r) { f.group = r.group; changed++; }
        }
        if (changed) { persist('foods'); n += changed; }
      }
    }
    const todo = S.foods.filter(needsImg).slice(0, max).map((f) => f.id);
    for (const id of todo) {
      try { if (await fillImg(id)) n++; } catch (e) { break; }
    }
  } finally {
    filling = false;
  }
  return n;
}
