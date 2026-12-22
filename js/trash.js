// Verwijderde workouts (1.30.0): wat je verwijdert blijft 30 dagen bewaard en kun je terugzetten.
// S.trash is een lijst met:
// - { id, k: 'tpl' | 'ses', at, data, i, gym, ex }: een verwijderde workout of training uit de historie. Elke keer
//   verwijderen krijgt een eigen id, zodat twee toestellen elkaar niet in de weg zitten. `gym` en `ex` (eigen
//   oefeningen) gaan mee, voor als die intussen ook zijn verwijderd.
// - { id: 'g_<workout>', k: 'gone', ref, at }: definitief weg. Alleen nodig zolang er nog trainingen met die workout zijn,
//   anders zou hij opnieuw bij "Terug te bouwen" komen te staan.
import { S, persist, putSession, deleteSession } from './store.js';
import { uid, clone, normName, DAY } from './util.js';
import { exById, gymById, invalidateEx, ensureLibrary } from './logic.js';
import { isCardio } from './plan.js';
import { ignoreGarmin, unignoreGarmin } from './garmin.js';
import { onSynced } from './cloud.js';

export const KEEP_DAYS = 30;
const KEEP = KEEP_DAYS * DAY;

const all = () => S.trash || [];
const liveTpl = (id) => S.templates.some((x) => x.id === id);
const isLive = (e) => (e.k === 'tpl' ? liveTpl(e.data.id) : S.sessions.some((x) => x.id === e.data.id));
const expired = (e) => e.at + KEEP <= Date.now();
const same = (a, b) => a.k === b.k && a.data && b.data && a.data.id === b.data.id;
const gone = (ref) => ({ id: 'g_' + ref, k: 'gone', ref, at: Date.now() });
// Staat deze workout nog in een training (ook in een verwijderde, want die kan terugkomen)?
const logged = (ref, list) => S.sessions.some((s) => s.templateId === ref)
  || list.some((e) => e.k === 'ses' && e.data.templateId === ref);
const withGone = (list, ref) => (list.some((e) => e.k === 'gone' && e.ref === ref) || !logged(ref, list) ? list : [...list, gone(ref)]);

export const daysLeft = (e) => Math.max(1, Math.min(KEEP_DAYS, Math.ceil((e.at + KEEP - Date.now()) / DAY)));

function entry(k, data) {
  const ids = new Set((data.items || []).flatMap((it) => [it.exerciseId, ...Object.values(it.alts || {})]));
  const g = data.gymId ? gymById(data.gymId) : null;
  return {
    id: 'x' + uid(),
    k,
    at: Date.now(),
    data: clone(data),
    gym: g ? { id: g.id, name: g.name } : null,
    ex: S.exercises.filter((x) => !x.lib && ids.has(x.id)).map(clone),
  };
}

// ---------- Verwijderen ----------
// Een lege workout (net aangemaakt, niets ingevuld) hoeft niet bewaard te worden: dan komt er null terug.
export function trashTpl(tpl) {
  const keep = tpl.items.length || tpl.note;
  const e = keep ? { ...entry('tpl', tpl), i: S.templates.indexOf(tpl) } : null;
  if (e) S.trash = [e, ...all()];
  S.templates = S.templates.filter((x) => x.id !== tpl.id);
  persist('trash', 'templates');
  return e;
}

export async function trashSession(s) {
  const e = entry('ses', s);
  S.trash = [e, ...all()];
  await persist('trash'); // eerst bewaren, dan pas weghalen
  await deleteSession(s.id);
  if (s.garminId) await ignoreGarmin(s.garminId); // niet opnieuw ophalen uit Garmin
  return e;
}

// ---------- Wat er in het mapje staat ----------
// Nieuwste eerst; wat op een ander toestel al is teruggezet of dubbel in de lijst staat, laten we weg.
export function trashItems() {
  const out = [];
  [...all()].sort((a, b) => b.at - a.at).forEach((e) => {
    if (e.k === 'gone' || !e.data || expired(e) || isLive(e) || out.some((x) => same(x, e))) return;
    out.push(e);
  });
  return out;
}

// Workouts die weg zijn (ook van vóór 1.30.0) maar nog wel in je trainingen staan
export function lostTpls() {
  const skip = new Set(S.templates.map((x) => x.id));
  all().forEach((e) => {
    if (e.k === 'gone') skip.add(e.ref);
    else if (e.k === 'tpl' && !expired(e)) skip.add(e.data.id);
  });
  const m = new Map();
  for (const s of S.sessions) { // nieuwste eerst
    if (!s.templateId || skip.has(s.templateId) || isCardio(s) || !s.items.length) continue;
    const x = m.get(s.templateId);
    if (x) x.n++; else m.set(s.templateId, { ref: s.templateId, s, n: 1 });
  }
  return [...m.values()];
}

export const trashCount = () => trashItems().length + lostTpls().length;

// ---------- Terugzetten ----------
// Verwijst de workout naar een gym of eigen oefening die intussen weg is? Dan komt die ook terug,
// of we gebruiken die met dezelfde naam.
function revive(e) {
  const d = clone(e.data);
  const touched = new Set();
  if (d.gymId && !gymById(d.gymId)) {
    const old = d.gymId;
    const twin = e.gym && S.gyms.find((g) => normName(g.name) === normName(e.gym.name));
    if (twin) {
      d.gymId = twin.id;
      (d.items || []).forEach((it) => ['alts', 'equips'].forEach((k) => {
        if (it[k] && old in it[k]) { it[k] = { ...it[k], [twin.id]: it[k][old] }; delete it[k][old]; }
      }));
    } else if (e.gym) {
      S.gyms.push({ ...e.gym });
      touched.add('gyms');
    } else d.gymId = null;
  }
  const map = {};
  let lib = false;
  new Set((d.items || []).flatMap((it) => [it.exerciseId, ...Object.values(it.alts || {})])).forEach((id) => {
    if (exById(id)) return;
    const own = (e.ex || []).find((x) => x.id === id);
    const twin = own && S.exercises.find((x) => normName(x.name) === normName(own.name));
    if (twin) map[id] = twin.id;
    else if (own) { S.exercises.push(clone(own)); touched.add('exercises'); } else if ((S.deletedLib || []).includes(id)) {
      S.deletedLib = S.deletedLib.filter((x) => x !== id);
      touched.add('deletedLib');
      lib = true;
    }
  });
  (d.items || []).forEach((it) => {
    if (map[it.exerciseId]) it.exerciseId = map[it.exerciseId];
    Object.keys(it.alts || {}).forEach((g) => { if (map[it.alts[g]]) it.alts[g] = map[it.alts[g]]; });
  });
  invalidateEx();
  if (lib) ensureLibrary();
  return { d, touched };
}

export async function restoreTrash(id) {
  const e = all().find((x) => x.id === id);
  if (!e || !e.data) return null;
  const rest = () => all().filter((x) => !same(x, e) && !(e.k === 'tpl' && x.k === 'gone' && x.ref === e.data.id));
  if (isLive(e)) { S.trash = rest(); await persist('trash'); return e.data; }
  const { d, touched } = revive(e);
  if (e.k === 'tpl') {
    S.templates.splice(e.i >= 0 ? Math.min(e.i, S.templates.length) : S.templates.length, 0, d);
    S.trash = rest();
    await persist('trash', 'templates', ...touched);
  } else {
    if (touched.size) await persist(...touched);
    await putSession(d);
    if (d.garminId) await unignoreGarmin(d.garminId);
    S.trash = rest();
    await persist('trash');
  }
  return d;
}

// Een workout maken van een gelogde training (ook gebruikt door "Opslaan als workout" in Historie)
export function tplFromSession(s, id = uid()) {
  const gk = s.gymId || '-';
  return {
    id,
    name: s.name,
    gymId: s.gymId || null,
    note: '',
    items: s.items.map((it) => ({
      id: uid(), exerciseId: it.exerciseId, alts: {}, equips: { [gk]: it.equip || null }, supersetId: it.supersetId || null, sets: it.sets.map((x) => ({ type: x.type })),
    })),
  };
}

// Met hetzelfde nummer, zodat "laatst gedaan" en je planning er weer bij horen
export async function rebuildTpl(ref) {
  const x = lostTpls().find((l) => l.ref === ref);
  if (!x) return null;
  const tpl = tplFromSession(x.s, ref);
  S.templates.push(tpl);
  await persist('templates');
  return tpl;
}

// ---------- Definitief weg ----------
export function dropTrash(id) {
  const e = all().find((x) => x.id === id);
  if (!e || !e.data) return Promise.resolve();
  const next = all().filter((x) => !same(x, e));
  S.trash = e.k === 'tpl' ? withGone(next, e.data.id) : next;
  return persist('trash');
}
export function dropLost(ref) {
  S.trash = withGone(all(), ref);
  return persist('trash');
}
export function emptyTrash() {
  const refs = [...trashItems().filter((e) => e.k === 'tpl').map((e) => e.data.id), ...lostTpls().map((x) => x.ref)];
  S.trash = refs.reduce(withGone, all().filter((e) => e.k === 'gone'));
  return persist('trash');
}

// Na 30 dagen vanzelf opruimen
export function purgeTrash() {
  const old = all();
  const out = old.filter((e) => e.k !== 'gone' && expired(e));
  let next = old.filter((e) => !out.includes(e));
  out.forEach((e) => {
    if (e.k === 'tpl' && !liveTpl(e.data.id) && !next.some((x) => same(x, e))) next = withGone(next, e.data.id);
  });
  next = next.filter((e) => e.k !== 'gone' || (!liveTpl(e.ref) && logged(e.ref, next)));
  if (next.length === old.length && next.every((e, i) => e === old[i])) return;
  S.trash = next;
  persist('trash');
}

export function initTrash() {
  purgeTrash();
  onSynced(purgeTrash);
}
