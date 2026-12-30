// Domeinlogica: oefeningen, standen per gym, vorige keer, records, statistieken.
import { S, persist } from './store.js';
import { weekStart, addDays, normName, sortKey, compact, fmtNum, fmtDurShort } from './util.js';
import { LIB, libId } from './library.js';

let exMap = null;
export const invalidateEx = () => { exMap = null; };
function exIndex() {
  if (!exMap) exMap = new Map(S.exercises.map((e) => [e.id, e]));
  return exMap;
}
export const exById = (id) => exIndex().get(id);
// Naam zoals je hem ziet. Cardio uit de bibliotheek heeft ook een Nederlandse naam; hernoem je hem, dan telt die van jou.
const CARDIO_LIB = new Map(LIB.filter((x) => x[4]).map((x) => [libId(x[0]), x]));
export function nameOf(e) {
  if (!e) return '—';
  const l = CARDIO_LIB.get(e.id);
  return l && l[0] === e.name && S.settings.lang !== 'en' ? l[4] : e.name;
}
export const exName = (id) => nameOf(exById(id));
// Zoeken op naam; cardio ook op andere namen (q is al met normName bewerkt)
export function nameHas(e, q) {
  const l = CARDIO_LIB.get(e.id);
  return [e.name, nameOf(e), ...(l ? [l[4], ...l[3]] : [])].some((n) => normName(n).includes(q));
}

export const gymById = (id) => S.gyms.find((g) => g.id === id);
export const gymName = (id) => (gymById(id) ? gymById(id).name : '');
export const curGym = () => gymById(S.settings.gymId) || S.gyms[0] || null;
export const gymColor = (id) => `var(--gym-${Math.max(0, S.gyms.findIndex((g) => g.id === id)) % 3})`;

export function ensureLibrary() {
  const have = new Set(S.exercises.map((e) => e.id));
  const del = new Set(S.deletedLib || []);
  let added = false;
  for (const [name, muscle, equip] of LIB) {
    const id = libId(name);
    if (!have.has(id) && !del.has(id)) { S.exercises.push({ id, name, muscle, equip, lib: true }); added = true; }
  }
  if (added) { invalidateEx(); persist('exercises'); }
}

// ---------- Materiaal (variant) per oefening ----------
// Een oefening in een workout kan met ander materiaal gedaan worden (bijv. Rear Delt Fly met kabel
// in plaats van machine). Zonder keuze geldt het standaardmateriaal van de oefening, dus oude
// workouts tellen als "standaard". Vorige keer, standen, notitie en records gaan per materiaal.
export const defEquip = (ex) => (exById(ex) && exById(ex).equip) || 'other';
export const eqOf = (ex, item) => (item && item.equip) || defEquip(ex);
const eqPart = (ex, equip) => (equip && equip !== defEquip(ex) ? equip : '');
// Zelfde oefening, zelfde materiaal (en bij kabels eventueel hetzelfde station)?
export const matchItem = (i, ex, station, equip) => i.exerciseId === ex
  && (!station || i.station === station)
  && (equip == null || eqOf(ex, i) === equip);
export const itemCable = (it) => eqOf(it.exerciseId, it) === 'cable';
// Laatst gekozen materiaal voor deze oefening in deze gym (null = standaard)
export function lastEquip(ex, gym) {
  for (const s of S.sessions) {
    if (s.gymId !== gym) continue;
    const it = s.items.find((i) => i.exerciseId === ex);
    if (it) return it.equip || null;
  }
  return null;
}

// ---------- Standen + notitie per apparaat per gym (en per materiaal, en per kabelstation) ----------
// Foto's gebruiken metaKey(ex, gym) zonder materiaal.
// Sleutel: oefening|gym, bij ander materiaal |materiaal erachter, op een kabelstation nog |st:<station>.
// Op een kabelstation horen de standen (velden, extra gewicht, stap) bij dat station;
// de notitie blijft bij de oefening (sleutel zonder station).
export const metaKey = (ex, gym, equip, station) => {
  let k = ex + '|' + (gym || '-');
  const e = equip ? eqPart(ex, equip) : '';
  if (e) k += '|' + e;
  return station ? k + '|st:' + station : k;
};
// Station telt alleen bij kabels
export const metaSt = (ex, equip, station) => (station && (equip || defEquip(ex)) === 'cable' ? station : null);
export function getMeta(ex, gym, equip, station) {
  const m = S.meta[metaKey(ex, gym, equip, metaSt(ex, equip, station))];
  return { fields: [], note: '', plusKg: null, step: null, ...(m || {}) };
}
export function setMeta(ex, gym, m, equip, station) {
  S.meta[metaKey(ex, gym, equip, metaSt(ex, equip, station))] = m;
  persist('meta');
}
// Eenmalig (1.13.0): standen die al bestonden voor een kabeloefening gaan naar het station dat je
// daar het laatst gebruikte. Andere stations beginnen leeg; de notitie blijft bij de oefening.
export function migrateStationMeta() {
  if (S.settings.metaSt) return;
  let moved = 0;
  for (const k of Object.keys(S.meta)) {
    const parts = k.split('|');
    if (parts.length > 3 || parts.some((p) => p.startsWith('st:'))) continue;
    const [ex, g, eqp] = parts;
    const gym = g === '-' ? null : g;
    const eq = eqp || defEquip(ex);
    const m = S.meta[k];
    if (eq !== 'cable' || !gym || !m || !((m.fields && m.fields.length) || m.plusKg || m.step)) continue;
    const st = lastStation(ex, gym);
    if (!st) continue;
    const sk = metaKey(ex, gym, eqp || null, st);
    if (S.meta[sk]) continue;
    S.meta[sk] = { fields: m.fields || [], plusKg: m.plusKg || null, step: m.step || null };
    S.meta[k] = { ...m, fields: [], plusKg: null, step: null };
    moved++;
  }
  S.settings.metaSt = 1;
  return moved ? persist('meta', 'settings') : persist('settings');
}
// Standen als momentopname in de workout (de notitie gaat apart mee als item.note)
export function snapshotMeta(ex, gym, equip, station) {
  const m = getMeta(ex, gym, equip, station);
  const fields = m.fields.filter((f) => f.label || f.value);
  return fields.length ? { fields: JSON.parse(JSON.stringify(fields)), note: '' } : null;
}
// Vaste notitie bij deze oefening in deze gym. Nog nooit ingesteld? Dan de laatste notitie
// die je hier in een workout schreef (zo blijven notities uit eerdere workouts staan).
export function exNote(ex, gym, equip) {
  const m = getMeta(ex, gym, equip);
  if (m.note || m.noteSet) return m.note || '';
  for (const s of S.sessions) {
    if ((s.gymId || null) !== (gym || null)) continue;
    const it = s.items.find((i) => matchItem(i, ex, null, equip || defEquip(ex)) && (i.note || (i.meta && i.meta.note)));
    if (it) return it.note || it.meta.note;
  }
  return '';
}
export function setExNote(ex, gym, equip, note) {
  const m = getMeta(ex, gym, equip);
  setMeta(ex, gym, { ...m, note, noteSet: true }, equip);
}
export const restFor = (ex) => (exById(ex) && exById(ex).rest) || S.settings.rest;
export const stepFor = (ex, gym, equip, station) => getMeta(ex, gym, equip, station).step || S.settings.step;

// ---------- Sets ----------
export const isWork = (s) => s.type !== 'w' && s.type !== 'c';
export function effKg(s, ex, gym, equip, station) {
  if (s.kg == null) return null;
  const p = s.plus ? s.plus * (getMeta(ex, gym, equip, station).plusKg || 0) : 0;
  return s.kg + p;
}
export const e1rm = (kg, reps) => (!kg || !reps ? 0 : reps === 1 ? kg : kg * (1 + reps / 30));

// ---------- Cardio in een workout (1.35.0) ----------
// Loopband, fiets en andere cardio-apparaten: oefeningen uit de groep 'cardio'. Een set heet daar een blok:
// { type: 'c', sec, kmh, inc } (loopband: tijd, snelheid, helling) of { type: 'c', sec, lvl } (tijd en stand).
// Blokken tellen niet mee als sets, kg, spiergroep of record. Het horloge kent ze niet: ze staan alleen op de telefoon.
export const isCardioEx = (id) => !!(exById(id) && exById(id).muscle === 'cardio');
// Een oefening in een workout. De blokken zelf tellen, ook als de groep van de oefening later verandert.
export const cardioItem = (it) => (it.sets && it.sets.length ? it.sets[0].type === 'c' : isCardioEx(it.exerciseId));
const RUNS = /loopband|treadmill|hardlo|wandel|\bwalk|\brun/i;
// Wat je per blok invult
export const blockKeys = (exId) => (RUNS.test(exName(exId)) || exId === 'lib-treadmill' ? ['sec', 'kmh', 'inc'] : ['sec', 'lvl']);
// Sets van een schema (of van de vorige oefening) passend maken bij deze oefening
export function fitSets(exId, sets) {
  const list = sets || [];
  if (isCardioEx(exId)) return list.length && list.every((s) => s.type === 'c') ? list : [{ type: 'c' }];
  return list.some((s) => s.type === 'c') ? [{ type: 'n' }, { type: 'n' }] : list;
}
// Totaal van een oefening of een lijst oefeningen. De afstand volgt uit tijd en snelheid.
export function cardioSum(items) {
  const r = { sec: 0, km: 0 };
  for (const it of [].concat(items || [])) for (const s of it.sets || []) {
    if (s.type !== 'c' || !s.sec) continue;
    r.sec += s.sec;
    r.km += ((s.kmh || 0) * s.sec) / 3600;
  }
  return r;
}
export function cardioTxt(r) {
  const km = Math.round(r.km * 10) / 10;
  return r.sec ? fmtDurShort(r.sec * 1000) + (km ? ` · ${fmtNum(km)} km` : '') : '';
}

export const SET_TYPES = ['n', 'w', 't', 'b', 'd', 'f'];
export function setLabel(sets, i) {
  const s = sets[i];
  const map = { w: 'W', t: 'T', b: 'B', d: 'D', f: 'F' };
  const plain = (x) => !x.type || x.type === 'n' || x.type === 'c';
  if (!plain(s)) return map[s.type] || '?';
  let n = 0;
  for (let j = 0; j <= i; j++) if (plain(sets[j])) n++;
  return String(n);
}

// ---------- Kabelstations (per gym, met eigen namen) ----------
export const isCable = (exId) => !!(exById(exId) && exById(exId).equip === 'cable');
export const stationsOf = (gymId) => ((gymById(gymId) && gymById(gymId).stations) || []);
export function stationName(gymId, stId, gymsMap) {
  if (!stId) return '';
  const g = gymsMap ? gymsMap.get(gymId) : gymById(gymId);
  const st = g && (g.stations || []).find((x) => x.id === stId);
  return st ? st.name : '?';
}
// Stationsnaam van een gelogd item: actuele naam, anders de momentopname uit de workout
export function itemStation(gymId, item, gymsMap) {
  if (!item || !item.station) return '';
  const g = gymsMap ? gymsMap.get(gymId) : gymById(gymId);
  const st = g && (g.stations || []).find((x) => x.id === item.station);
  return st ? st.name : item.stationName || '';
}
// Laatst gebruikte station voor deze oefening in deze gym
export function lastStation(ex, gym) {
  for (const s of S.sessions) {
    if (s.gymId !== gym) continue;
    const it = s.items.find((i) => i.exerciseId === ex && i.station);
    if (it && stationsOf(gym).some((x) => x.id === it.station)) return it.station;
  }
  return null;
}

// ---------- Vorige keer ----------
// station: alleen meetellen als het item op hetzelfde kabelstation is gedaan
// equip: alleen hetzelfde materiaal (undefined = maakt niet uit)
export function lastFor(ex, gym, byGym, excludeId, station, equip) {
  for (const s of S.sessions) {
    if (s.id === excludeId) continue;
    if (byGym && s.gymId !== gym) continue;
    const item = s.items.find((i) => i.sets.length && matchItem(i, ex, station, equip));
    if (item) return { session: s, item };
  }
  return null;
}

// Hetzelfde, maar alleen workouts vóór een bepaalde workout (voor het overzicht achteraf)
export function prevItemBefore(sess, item) {
  const eq = eqOf(item.exerciseId, item);
  const st = item.station && eq === 'cable' ? item.station : null;
  for (const s of S.sessions) {
    if (s.id === sess.id || s.start >= sess.start || s.gymId !== sess.gymId) continue;
    const it = s.items.find((i) => i.sets.length && matchItem(i, item.exerciseId, st, eq));
    if (it) return { session: s, item: it };
  }
  return null;
}

export function lastByExercise() {
  const m = new Map();
  for (const s of S.sessions) for (const it of s.items) if (!m.has(it.exerciseId) && it.sets.length) m.set(it.exerciseId, { session: s, item: it });
  return m;
}

export function exSessions(ex, gym, station, equip) {
  const out = [];
  for (const s of S.sessions) {
    if (gym && s.gymId !== gym) continue;
    s.items.forEach((item) => { if (item.sets.length && matchItem(item, ex, station, equip)) out.push({ session: s, item }); });
  }
  return out;
}

// Volume van één workout-item: kg × reps over de werksets (onlyDone: alleen afgevinkte sets)
export function itemVol(it, gym, onlyDone) {
  let v = 0;
  for (const st of it.sets) {
    if (!isWork(st) || !st.reps || (onlyDone && !st.done)) continue;
    v += (effKg(st, it.exerciseId, gym, it.equip, it.station) || 0) * st.reps;
  }
  return v;
}
// Meeste volume ooit in één workout voor deze oefening (+ materiaal, + kabelstation)
export function bestSessionVol(ex, gym, excludeId, station, equip) {
  let best = 0;
  for (const s of S.sessions) {
    if (s.id === excludeId || (gym && s.gymId !== gym)) continue;
    let v = 0;
    for (const it of s.items) if (matchItem(it, ex, station, equip)) v += itemVol(it, s.gymId);
    if (v > best) best = v;
  }
  return best;
}

export function records(ex, gym, excludeId, station, equip) {
  const r = { maxKg: null, maxE1rm: null, maxVol: null, reps: {}, count: 0, all: [] };
  for (const s of S.sessions) {
    if (s.id === excludeId) continue;
    if (gym && s.gymId !== gym) continue;
    let seen = false;
    for (const it of s.items) {
      if (!matchItem(it, ex, station, equip)) continue;
      for (const st of it.sets) {
        if (!isWork(st) || !st.reps) continue;
        seen = true;
        const kg = effKg(st, ex, s.gymId, it.equip, it.station) || 0;
        r.all.push({ kg, reps: st.reps });
        if (!r.maxKg || kg > r.maxKg.kg || (kg === r.maxKg.kg && st.reps > r.maxKg.reps)) r.maxKg = { kg, reps: st.reps, t: s.start, set: st };
        const e = e1rm(kg, st.reps);
        if (!r.maxE1rm || e > r.maxE1rm.v) r.maxE1rm = { v: e, kg, reps: st.reps, t: s.start, set: st };
        const vol = kg * st.reps;
        if (!r.maxVol || vol > r.maxVol.v) r.maxVol = { v: vol, kg, reps: st.reps, t: s.start, set: st };
        if (st.reps <= 15) {
          const b = r.reps[st.reps];
          if (!b || kg > b.kg) r.reps[st.reps] = { kg, t: s.start };
        }
      }
    }
    if (seen) r.count++;
  }
  return r;
}

// ---------- Sessies & statistiek ----------
export function sessionStats(s) {
  let sets = 0; let vol = 0; let prs = 0;
  for (const it of s.items) {
    if (it.volPr) prs++;
    for (const st of it.sets) {
      if (st.pr) prs++;
      if (!isWork(st)) continue;
      sets++;
      vol += (effKg(st, it.exerciseId, s.gymId, it.equip, it.station) || 0) * (st.reps || 0);
    }
  }
  return { sets, vol, prs, dur: s.end ? s.end - s.start : 0 };
}
// Aantal records in een (ook andermans) workout: per set + volume-records per oefening
export const prCount = (s) => (s.items || []).reduce((n, it) => n + (it.volPr ? 1 : 0) + (it.sets || []).filter((x) => x.pr).length, 0);

export const realSessions = () => S.sessions.filter((s) => !s.imported);

// Streak met freezes (1.32.0). Alles volgt uit de historie, dus er wordt niets opgeslagen en elk toestel komt
// op hetzelfde uit. Elke 3 weken waarin je traint geven een freeze, met hoogstens 2 op voorraad. Mis je een hele
// week, dan gaat er een in: de streak blijft staan en die week telt niet mee.
export const FREEZE_EVERY = 3;
export const FREEZE_MAX = 2;
// weeks: aantal workouts per week, oud → nieuw; de laatste is deze week (nog niet getraind = nog niets gemist)
export function runStreak(weeks) {
  let streak = 0; let have = 0; let prog = 0;
  const frozen = [];
  weeks.forEach((n, i) => {
    if (n) {
      streak++;
      if (have < FREEZE_MAX && ++prog === FREEZE_EVERY) { prog = 0; have++; }
    } else if (i === weeks.length - 1) return;
    else if (have) { have--; frozen.push(i); } else { streak = 0; prog = 0; }
  });
  return { streak, freezes: have, toNext: have < FREEZE_MAX ? FREEZE_EVERY - prog : 0, frozen };
}
// frozen: begin van elke bevroren week (oud → nieuw). skip = een workout die even niet meetelt.
export function streakInfo(skip) {
  const count = new Map();
  let first = Infinity;
  for (const s of realSessions()) {
    if (s.id === skip) continue;
    const w = weekStart(s.start);
    count.set(w, (count.get(w) || 0) + 1);
    if (w < first) first = w;
  }
  const ws = [];
  for (let w = weekStart(Date.now()); w >= first; w = weekStart(addDays(w, -3))) ws.unshift(w);
  const r = runStreak(ws.map((w) => count.get(w) || 0));
  const frozen = r.frozen.map((i) => ws[i]);
  return { ...r, frozen, lastFrozen: r.streak > 0 && frozen.length > 0 && frozen[frozen.length - 1] === ws[ws.length - 2] };
}
// Leverde deze workout net een freeze op?
export const earnedFreeze = (id) => streakInfo().freezes > streakInfo(id).freezes;

export function weekSeries(nWeeks, metric) {
  const out = [];
  let w = weekStart(Date.now());
  for (let i = 0; i < nWeeks; i++) { out.unshift({ ws: w, value: 0 }); w = weekStart(addDays(w, -3)); }
  const idx = new Map(out.map((o, i) => [o.ws, i]));
  for (const s of realSessions()) {
    const i = idx.get(weekStart(s.start));
    if (i == null) continue;
    const st = sessionStats(s);
    out[i].value += metric === 'kg' ? st.vol : st.sets;
  }
  return out;
}

export function muscleSets(ws) {
  const we = weekStart(addDays(ws, 8));
  const m = {};
  for (const s of realSessions()) {
    if (s.start < ws || s.start >= we) continue;
    for (const it of s.items) {
      const ex = exById(it.exerciseId);
      const mg = (ex && ex.muscle) || 'other';
      const n = it.sets.filter(isWork).length;
      if (n) m[mg] = (m[mg] || 0) + n;
    }
  }
  return Object.entries(m).map(([muscle, sets]) => ({ muscle, sets })).sort((a, b) => b.sets - a.sets);
}

export function tplLastDone(tplId) {
  const s = S.sessions.find((x) => x.templateId === tplId && !x.imported);
  return s ? s.start : null;
}

export const resolveEx = (tpl, ti, gymId) => (!tpl.gymId && ti.alts && ti.alts[gymId]) || ti.exerciseId;

// ---------- Volgorde van workouts (1.27.0) ----------
// Elke workout kan `pos` hebben (synct mee met de workout). Zonder pos: onderaan, in de oude volgorde.
// Gelijke pos (bijv. een kopie via Dupliceren) blijft in de volgorde van de lijst, dus direct onder het origineel.
export function byPos(list) {
  const num = (x) => (typeof x.pos === 'number' && isFinite(x.pos) ? x.pos : Infinity);
  return list.map((x, i) => [x, i])
    .sort((a, b) => { const pa = num(a[0]); const pb = num(b[0]); return pa === pb ? a[1] - b[1] : pa - pb; })
    .map((p) => p[0]);
}
export const sortedTpls = () => byPos(S.templates);

// Nieuwe volgorde voor een deel van de workouts (die van één gym). `moved` = de workouts die je zelf
// verplaatste: alleen die schuiven; de rest (ook "Alle gyms"-workouts, die bij elke gym staan) houdt zijn
// plek, zodat de volgorde bij je andere gyms niet onverwacht verandert. Daarna krijgt alles een nieuw volgnummer.
export function setTplOrder(ids, moved) {
  const all = sortedTpls();
  const byId = new Map(all.map((x) => [x.id, x]));
  if (!ids.length || ids.some((id) => !byId.has(id))) return false;
  const old = new Map(all.map((x, i) => [x.id, i]));
  const mv = new Set([...(moved || [])].filter((id) => ids.includes(id)));
  const stay = ids.filter((id) => !mv.has(id));
  const tidy = stay.length && stay.every((id, i) => !i || old.get(stay[i - 1]) < old.get(id));
  let out;
  if (tidy) {
    out = all.map((x) => x.id).filter((id) => !mv.has(id));
    ids.forEach((id, p) => {
      if (!mv.has(id)) return;
      const pred = p > 0 ? ids[p - 1] : null; // staat al in `out` (vaste rij of eerder geplaatst)
      let succ = null;
      for (let q = p + 1; q < ids.length; q++) if (!mv.has(ids[q])) { succ = ids[q]; break; }
      // Omhoog geschoven: vlak vóór de volgende; omlaag: vlak na de vorige (zo min mogelijk verschuiven)
      const at = succ && (pred === null || old.get(id) > old.get(succ)) ? out.indexOf(succ) : out.indexOf(pred) + 1;
      out.splice(at, 0, id);
    });
  } else {
    // Onbekend wat er verschoof: de getoonde workouts ruilen onderling van plek, de rest blijft staan
    const pick = new Set(ids);
    const slots = [];
    all.forEach((x, i) => { if (pick.has(x.id)) slots.push(i); });
    out = all.map((x) => x.id);
    slots.forEach((slot, k) => { out[slot] = ids[k]; });
  }
  const list = out.map((id) => byId.get(id));
  list.forEach((x, i) => { x.pos = i; });
  S.templates = list;
  persist('templates');
  return true;
}

// ---------- Herkennen bij import ----------
export function matchExercise(name) {
  const n = normName(name);
  const k = sortKey(name);
  if (!n) return null;
  const list = [...S.exercises].sort((a, b) => (a.lib ? 1 : 0) - (b.lib ? 1 : 0));
  let hit = list.find((e) => normName(e.name) === n);
  if (!hit) hit = list.find((e) => sortKey(e.name) === k);
  if (!hit) hit = list.find((e) => { const l = CARDIO_LIB.get(e.id); return l && [l[4], ...l[3]].some((a) => normName(a) === n); });
  return hit ? hit.id : null;
}

export function matchGym(name) {
  const n = compact(name);
  if (!n) return null;
  const g = S.gyms.find((x) => {
    const c = compact(x.name);
    return c === n || c.startsWith(n) || n.startsWith(c) || c.includes(n);
  });
  return g ? g.id : null;
}

const GUESS = [
  [/loopband|treadmill|crosstrainer|cross trainer|elliptical|hometrainer|spinning|exercise bike|stationary bike|rowing machine|roeimachine|roeier|stair ?(climb|master)|traplope|cardio/, 'cardio'],
  [/rear delt|reverse fly|face pull|upright row/, 'shoulders'],
  [/pulldown|pull down|\brow\b|pull ?up|\bchin|\blat\b|pullover|\bjpg\b/, 'back'],
  [/calf|calve|kuit/, 'calves'],
  [/adduct/, 'adductors'],
  [/abduct/, 'abductors'],
  [/crunch|\bab\b|\babs\b|leg raise|plank|sit ?up|buik/, 'abs'],
  [/leg curl|hamstring|\brdl\b|romanian|stiff|nordic|good morning/, 'hamstrings'],
  [/leg press|leg ext|squat|lunge|\bstep|\bhack|quad/, 'quads'],
  [/hip thrust|glute|kickback|bridge|\bbil/, 'glutes'],
  [/tricep|pushdown|push down|skull|jm press|\bdip/, 'triceps'],
  [/curl|bicep/, 'biceps'],
  [/lateral|side raise|lying raise|standing raise|shoulder|overhead|military|arnold|front raise|upright|schouder/, 'shoulders'],
  [/shrug/, 'traps'],
  [/deadlift|back ext|hyperext/, 'lowerback'],
  [/bench|chest|fly|pec|incline|flat|decline|push ?up|press|borst/, 'chest'],
];
const EQ = [
  [/smith/, 'smith'],
  [/plate/, 'plate'],
  [/cable|kabel|cuff|rope/, 'cable'],
  [/dumb|\bdb\b|dumbell/, 'dumbbell'],
  [/barbell|\bbb\b|ez bar|bench press/, 'barbell'],
  [/kettlebell/, 'kettlebell'],
  [/machine|press|curl|extension|pulldown|row|raise|fly|crunch/, 'machine'],
];

// ---------- Meewerkende spieren (voor de spierkaart) ----------
export const SEC_DEFAULT = {
  chest: ['shoulders', 'triceps'],
  back: ['biceps', 'shoulders'],
  shoulders: ['triceps', 'traps'],
  biceps: ['forearms'],
  triceps: [],
  forearms: [],
  abs: [],
  quads: ['glutes', 'adductors'],
  hamstrings: ['glutes', 'lowerback'],
  glutes: ['hamstrings'],
  calves: [],
  adductors: [],
  abductors: ['glutes'],
  traps: ['shoulders'],
  lowerback: ['glutes', 'hamstrings'],
  cardio: [],
  other: [],
};
const SEC_RULES = [
  [/lateral|side raise|lying raise|standing raise/, ['traps']],
  [/rear delt|reverse fly|reverse pec|face pull/, ['traps', 'back']],
  [/\bfly\b|pec dec|pec deck|butterfly|crossover/, ['shoulders']],
  [/leg ext/, []],
  [/leg curl|hamstring curl|nordic/, ['calves']],
  [/hammer|reverse curl/, ['forearms']],
  [/deadlift|rack pull/, ['hamstrings', 'glutes', 'traps', 'forearms']],
  [/pullover|straight arm/, ['triceps']],
  [/shrug/, ['forearms']],
  [/calf|crunch|plank|leg raise/, []],
];
export function guessSec(ex) {
  if (!ex || ex.muscle === 'cardio') return [];
  const low = ' ' + String(ex.name).toLowerCase() + ' ';
  const rule = SEC_RULES.find(([re]) => re.test(low));
  const list = rule ? rule[1] : SEC_DEFAULT[ex.muscle] || [];
  return list.filter((m) => m !== ex.muscle);
}
export function musclesOf(ex) {
  if (!ex) return { primary: 'other', sec: [] };
  return { primary: ex.muscle || 'other', sec: Array.isArray(ex.sec) ? ex.sec : guessSec(ex) };
}

export function guessMuscle(name) {
  const n = normName(name);
  const k = sortKey(name);
  for (const [nm, muscle, equip, aliases] of LIB) {
    const all = [nm, ...(aliases || [])];
    if (all.some((a) => normName(a) === n || sortKey(a) === k)) return { muscle, equip };
  }
  const low = ' ' + String(name).toLowerCase() + ' ';
  const m = GUESS.find(([re]) => re.test(low));
  const e = EQ.find(([re]) => re.test(low));
  return { muscle: m ? m[1] : 'other', equip: e ? e[1] : 'other' };
}
