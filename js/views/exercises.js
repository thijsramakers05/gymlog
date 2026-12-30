// Oefeningen: lijst en detail (historie, grafiek, records, standen per gym).
import { S, persist } from '../store.js';
import { A, IN, registerView, render, go, back } from '../core.js';
import { t } from '../i18n.js';
import { esc, icon, fmtSet, fmtNum, fmtDate, relDay, normName, fmtRest } from '../util.js';
import {
  exById, gymName, gymColor, exSessions, records, lastByExercise, effKg, e1rm, isWork, setLabel,
  getMeta, invalidateEx, restFor, stationsOf, stationName, itemStation, eqOf, defEquip,
  nameOf, nameHas, isCardioEx, cardioItem, blockKeys, cardioSum, cardioTxt,
} from '../logic.js';
import { MUSCLES } from '../library.js';
import { navBar, notFound, muscleLabel, equipLabel, metaChips, openExerciseForm, openMetaEditor, pickRest, stationChip, equipChip } from './shared.js';
import { prShort } from './summary.js';
import { lineChart } from '../charts.js';
import { actionSheet, confirmDialog, toast } from '../ui.js';
import { exThumb, muscleMapPair, photoImg, photoInput, hasPhoto } from '../visual.js';
import { metaKey } from '../logic.js';

function visualCard(ex) {
  const tiles = S.gyms.map((g) => {
    const name = `<span class="ptile-name">${esc(g.name)}</span>`;
    if (hasPhoto(ex.id, g.id)) return `<button class="ptile" data-a="exVisual" data-id="${ex.id}" data-gym="${g.id}" data-details="0">${photoImg(metaKey(ex.id, g.id))}${name}</button>`;
    return `<label class="ptile add">${icon('camera')}<span class="ptile-add">${t('addPhoto')}</span>${name}${photoInput(ex.id, g.id)}</label>`;
  }).join('');
  return `<div class="card ex-visual">${isCardioEx(ex.id) ? '' : muscleMapPair(ex)}<div class="ptile-row">${tiles}</div></div>`;
}

// ---------- Lijst ----------
let q = '';
let muscle = null;
let scope = null;

function listHTML() {
  const last = lastByExercise();
  const nq = normName(q);
  let sc = scope;
  if (!sc) sc = S.exercises.some((e) => e.custom || last.has(e.id)) ? 'mine' : 'all';
  let list = S.exercises.filter((e) => (sc === 'all' || e.custom || last.has(e.id)) && (!muscle || e.muscle === muscle) && (!nq || nameHas(e, nq)));
  list.sort((a, b) => nameOf(a).localeCompare(nameOf(b)));
  if (!list.length) return `<p class="muted center pad">${t('noExFound')}</p>`;
  return list.map((e) => {
    const l = last.get(e.id);
    let right = '';
    if (l) {
      const work = l.item.sets.filter(isWork);
      const top = (work.length ? work : l.item.sets).reduce((a, b) => ((b.kg || 0) > (a.kg || 0) ? b : a));
      right = `<div class="lr-val"><div>${esc((cardioItem(l.item) && cardioTxt(cardioSum(l.item))) || fmtSet(top))}</div><div class="muted small">${esc(relDay(l.session.start))}</div></div>`;
    }
    return `<button class="list-row" data-a="openEx" data-id="${e.id}">${exThumb(e.id, S.settings.gymId, 'sm')}<div class="lr-main"><div class="lr-title">${esc(nameOf(e))}</div><div class="muted small">${muscleLabel(e.muscle)} · ${equipLabel(e.equip)}</div></div>${right}${icon('chevR', 'sm muted')}</button>`;
  }).join('');
}

registerView('exercises', () => {
  const last = lastByExercise();
  const sc = scope || (S.exercises.some((e) => e.custom || last.has(e.id)) ? 'mine' : 'all');
  return `${navBar({ title: t('tabExercises'), right: `<button class="icon-btn accent" data-a="exNew" aria-label="${t('newExercise')}">${icon('plus')}</button>` })}
    <div class="search"><span>${icon('search')}</span><input data-in="exSearch" value="${esc(q)}" placeholder="${t('searchEx')}" autocomplete="off" autocorrect="off" spellcheck="false"></div>
    <div class="seg"><button class="${sc === 'mine' ? 'on' : ''}" data-a="exScope" data-s="mine">${t('myExercises')}</button><button class="${sc === 'all' ? 'on' : ''}" data-a="exScope" data-s="all">${t('allExercises')}</button></div>
    <div class="chips-scroll">${['all', ...MUSCLES].map((m) => `<button class="fchip ${(m === 'all' && !muscle) || m === muscle ? 'on' : ''}" data-a="exMuscle" data-m="${m}">${m === 'all' ? t('all') : muscleLabel(m)}</button>`).join('')}</div>
    <div class="list-card" id="ex-list">${listHTML()}</div>`;
}, { tab: 'home' });

IN.exSearch = (el) => { q = el.value; const l = document.getElementById('ex-list'); if (l) l.innerHTML = listHTML(); };
A.exScope = (el) => { scope = el.dataset.s; render(); };
A.exMuscle = (el) => { muscle = el.dataset.m === 'all' ? null : el.dataset.m; render(); };
A.exNew = () => openExerciseForm({ name: q, onSave: (ex) => go('ex/' + ex.id) });
A.openEx = (el) => go('ex/' + el.dataset.id);

// ---------- Detail ----------
let d = { id: null, gym: 'all', tab: 'history', metric: 'e1rm', st: null, eq: null };
const gymScope = () => (d.gym === 'all' ? null : d.gym);

// Materiaal-filter: alleen als de oefening met meer dan één materiaal is gedaan
function usedEquips(id, gym) {
  const set = new Set(exSessions(id, gym).map((x) => eqOf(id, x.item)));
  const def = defEquip(id);
  return [...set].sort((a, b) => (a === def ? -1 : b === def ? 1 : 0));
}
const curEq = () => (d.eq && usedEquips(d.id, gymScope()).includes(d.eq) ? d.eq : null);
function equipFilter(id) {
  const list = usedEquips(id, gymScope());
  if (list.length < 2) return '';
  const cur = curEq();
  return `<div class="chips-scroll">${[['', t('allEquips')], ...list.map((e) => [e, equipLabel(e)])].map(([e, name]) => `<button class="fchip ${(cur || '') === e ? 'on' : ''}" data-a="exdEq" data-eq="${e}">${e ? icon('dumbbell', 'xs') + ' ' : ''}${esc(name)}</button>`).join('')}</div>`;
}

// Kabelstation-filter: binnen één gym, als daar stations zijn gebruikt (bij het gekozen materiaal)
const curSt = () => (d.st && d.gym !== 'all' && stationsOf(d.gym).some((x) => x.id === d.st) ? d.st : null);
function stationFilter(id) {
  if (d.gym === 'all') return '';
  const used = new Set(exSessions(id, d.gym, null, curEq()).map((x) => x.item.station).filter(Boolean));
  const list = stationsOf(d.gym).filter((st) => used.has(st.id));
  if (!list.length) return '';
  const cur = curSt();
  return `<div class="chips-scroll">${[['', t('allStations')], ...list.map((st) => [st.id, st.name])].map(([sid, name]) => `<button class="fchip ${(cur || '') === sid ? 'on' : ''}" data-a="exdSt" data-st="${sid}">${sid ? icon('cable', 'xs') + ' ' : ''}${esc(name)}</button>`).join('')}</div>`;
}

function sessionPoint(s, it, metric) {
  const work = it.sets.filter((x) => isWork(x) && x.reps);
  if (!work.length) return null;
  let best = null; let val = 0;
  for (const x of work) {
    const kg = effKg(x, it.exerciseId, s.gymId, it.equip, it.station) || 0;
    const v = metric === 'e1rm' ? e1rm(kg, x.reps) : metric === 'kg' ? kg : kg * x.reps;
    if (metric === 'vol') val += v;
    else if (v > val) { val = v; best = x; }
  }
  if (!best) best = work.reduce((a, b) => ((b.kg || 0) > (a.kg || 0) ? b : a));
  return { val, best };
}

// Cardio: tijd en afstand per workout, en de hoogste snelheid of stand
const CARDIO_METRICS = {
  min: { label: 'metricMin', val: (it) => cardioSum(it).sec / 60, txt: (v) => `${fmtNum(Math.round(v))} min` },
  km: { label: 'metricKm', val: (it) => cardioSum(it).km, txt: (v) => `${fmtNum(Math.round(v * 10) / 10)} km` },
  kmh: { label: 'metricKmh', val: (it) => topOf(it, 'kmh'), txt: (v) => `${fmtNum(v)} ${t('kmh')}` },
  lvl: { label: 'metricLvl', val: (it) => topOf(it, 'lvl'), txt: (v) => t('lvlN', { n: fmtNum(v) }) },
};
const topOf = (it, k) => Math.max(0, ...it.sets.map((x) => (x.type === 'c' && x[k]) || 0));

function cardioChart(id) {
  const keys = blockKeys(id).includes('kmh') ? ['min', 'km', 'kmh'] : ['min', 'lvl'];
  const cur = keys.includes(d.metric) ? d.metric : 'min';
  const m = CARDIO_METRICS[cur];
  const gyms = d.gym === 'all' ? [...S.gyms.map((g) => g.id), ...(exSessions(id).some((x) => !gymName(x.session.gymId)) ? [null] : [])] : [d.gym];
  const series = gyms.map((gid) => {
    const points = exSessions(id, gid).filter((x) => x.session.gymId === gid || (!gid && !gymName(x.session.gymId))).map(({ session: s, item }) => {
      const y = m.val(item);
      return y ? { x: s.start, y, tip: `<b>${esc(m.txt(y))}</b><span>${esc(fmtDate(s.start, true))} · ${esc(gymName(gid) || t('noGym'))}</span><span>${esc(cardioTxt(cardioSum(item)))}</span>` } : null;
    }).filter(Boolean);
    return { name: gymName(gid) || t('noGym'), color: gymColor(gid), points };
  }).filter((s) => s.points.length);
  return `<div class="card">
    <div class="seg small">${keys.map((k) => `<button class="${cur === k ? 'on' : ''}" data-a="exdMetric" data-m="${k}">${t(CARDIO_METRICS[k].label)}</button>`).join('')}</div>
    <p class="chart-title">${t(m.label)}</p>
    ${lineChart({ series, xFmt: (x) => fmtDate(x), emptyText: t('noDataGym') })}
    <p class="hint">${t('chartHintC')}</p></div>`;
}

function cardioRecords(id) {
  const list = exSessions(id, gymScope()).filter((x) => cardioSum(x.item).sec);
  if (!list.length) return `<p class="muted center pad">${t('noRecords')}</p>`;
  const best = (val, txt, label) => {
    const top = list.map((x) => ({ x, v: val(x.item) })).reduce((a, b) => (b.v > a.v ? b : a));
    return top.v ? `<div class="rec"><div class="rec-l">${t(label)}</div><div class="rec-v">${esc(txt(top.v))}</div><div class="muted small">${esc(fmtDate(top.x.session.start, true))}</div></div>` : '';
  };
  const M = CARDIO_METRICS;
  return `<div class="rec-grid">
      ${best(M.min.val, M.min.txt, 'recLong')}
      ${best(M.km.val, M.km.txt, 'recFar')}
      ${best(M.kmh.val, M.kmh.txt, 'recFast')}
      ${best((it) => topOf(it, 'inc'), (v) => `${fmtNum(v)}%`, 'recSteep')}
      ${best(M.lvl.val, fmtNum, 'recLvl')}
      <div class="rec"><div class="rec-l">${t('recSessions')}</div><div class="rec-v">${list.length}</div><div class="muted small">${esc(d.gym === 'all' ? t('allGyms') : gymName(d.gym))}</div></div>
    </div>`;
}

function chartHTML(id) {
  if (isCardioEx(id)) return cardioChart(id);
  const gyms = d.gym === 'all' ? S.gyms.map((g) => g.id) : [d.gym];
  const unit = d.metric === 'vol' ? 'kg' : 'kg';
  const series = gyms.map((gid) => {
    const points = exSessions(id, gid, curSt(), curEq()).map(({ session: s, item }) => {
      const p = sessionPoint(s, item, d.metric);
      if (!p) return null;
      const valTxt = `${fmtNum(Math.round(p.val * 10) / 10)} ${unit}`;
      return { x: s.start, y: p.val, tip: `<b>${esc(valTxt)}</b><span>${esc(fmtDate(s.start, true))} · ${esc(gymName(gid))}</span><span>${esc(t('bestSet'))}: ${esc(fmtSet(p.best))}</span>` };
    }).filter(Boolean);
    return { name: gymName(gid), color: gymColor(gid), points };
  }).filter((s) => s.points.length);
  const mlabel = { e1rm: t('metricE1rm'), kg: t('metricKg'), vol: t('metricVol') };
  return `<div class="card">
    <div class="seg small">${['e1rm', 'kg', 'vol'].map((m) => `<button class="${d.metric === m ? 'on' : ''}" data-a="exdMetric" data-m="${m}">${mlabel[m]}</button>`).join('')}</div>
    <p class="chart-title">${mlabel[d.metric]}${d.metric === 'e1rm' ? ` <span class="muted small">(${t('e1rmExplain')})</span>` : ''}</p>
    ${lineChart({ series, xFmt: (x) => fmtDate(x), emptyText: t('noDataGym') })}
    <p class="hint">${t('chartHint')}</p></div>`;
}

function historyHTML(id) {
  const list = exSessions(id, gymScope(), curSt(), curEq());
  if (!list.length) return `<p class="muted center pad">${curSt() ? t('notAtThisStation') : d.gym === 'all' ? t('noHistoryEx') : t('noHistoryGym')}</p>`;
  return list.map(({ session: s, item }) => `<div class="card hist-entry">
    <div class="he-top"><button class="link strong" data-a="openSession" data-id="${s.id}">${esc(fmtDate(s.start, true))}</button><span class="muted small"><i class="gym-dot" style="background:${gymColor(s.gymId)}"></i>${esc(gymName(s.gymId) || t('noGym'))}${s.imported ? ' · ' + t('imported') : ''}</span></div>
    ${metaChips(item.meta, equipChip(item) + stationChip(itemStation(s.gymId, item)))}
    ${item.note ? `<div class="ex-note">${icon('note', 'xs')} ${esc(item.note)}</div>` : ''}
    ${cardioItem(item) && item.sets.length > 1 ? `<div class="muted small">${esc(t('blockTotal', { v: cardioTxt(cardioSum(item)) }))}</div>` : ''}
    <div class="hist-sets">${item.sets.map((x, j) => `<div class="hs-row"><span class="set-type t-${x.type}">${setLabel(item.sets, j)}</span><span class="hs-val">${esc(fmtSet(x))}</span>${x.reps && x.kg ? `<span class="muted small hs-1rm">1RM ≈ ${fmtNum(Math.round(e1rm(effKg(x, id, s.gymId, item.equip, item.station), x.reps)))}</span>` : ''}${x.pr ? `<span class="pr-mini">${icon('trophy', 'xs')} ${prShort(x.pr)}</span>` : ''}</div>${x.note ? `<div class="set-note">${icon('note', 'xs')} ${esc(x.note)}</div>` : ''}`).join('')}</div>
  </div>`).join('');
}

function recordsHTML(id) {
  if (isCardioEx(id)) return cardioRecords(id);
  const r = records(id, gymScope(), undefined, curSt(), curEq());
  if (!r.maxKg) return `<p class="muted center pad">${t('noRecords')}</p>`;
  const tile = (label, val, sub) => `<div class="rec"><div class="rec-l">${label}</div><div class="rec-v">${val}</div><div class="muted small">${sub}</div></div>`;
  const reps = Object.keys(r.reps).map(Number).sort((a, b) => a - b);
  return `<div class="rec-grid">
      ${tile(t('recHeaviest'), `${fmtNum(r.maxKg.kg)} kg`, `× ${r.maxKg.reps} · ${esc(fmtDate(r.maxKg.t, true))}`)}
      ${tile(t('recE1rm'), `${fmtNum(Math.round(r.maxE1rm.v * 10) / 10)} kg`, `${fmtNum(r.maxE1rm.kg)} × ${r.maxE1rm.reps} · ${esc(fmtDate(r.maxE1rm.t, true))}`)}
      ${tile(t('recVolume'), `${fmtNum(Math.round(r.maxVol.v))} kg`, `${fmtNum(r.maxVol.kg)} × ${r.maxVol.reps}`)}
      ${tile(t('recSessions'), r.count, esc((d.gym === 'all' ? t('allGyms') : gymName(d.gym) + (curSt() ? ' · ' + stationName(d.gym, curSt()) : '')) + (curEq() ? ' · ' + equipLabel(curEq()) : '')))}
    </div>
    <div class="card"><h3 class="card-h">${t('repRecords')}</h3>
      <table class="rep-table"><thead><tr><th>${t('colReps')}</th><th>${t('bestWeight')}</th><th>${t('date')}</th></tr></thead>
      <tbody>${reps.map((n) => `<tr><td>${n}</td><td><b>${fmtNum(r.reps[n].kg)} kg</b></td><td class="muted">${esc(fmtDate(r.reps[n].t, true))}</td></tr>`).join('')}</tbody></table></div>`;
}

// Kabelstations met standen of workouts voor deze oefening in deze gym (bij dit materiaal)
function stationsWithMeta(id, gymId, eq) {
  const pre = metaKey(id, gymId, eq) + '|st:';
  const set = new Set(Object.keys(S.meta).filter((k) => k.startsWith(pre)).map((k) => k.slice(pre.length)));
  exSessions(id, gymId, null, eq).forEach((x) => { if (x.item.station) set.add(x.item.station); });
  return stationsOf(gymId).filter((st) => set.has(st.id)).map((st) => st.id);
}

function settingsHTML(id) {
  const gyms = d.gym === 'all' ? S.gyms : S.gyms.filter((g) => g.id === d.gym);
  const def = defEquip(id);
  return gyms.map((g) => {
    // Per materiaal: het standaardmateriaal plus wat je hier echt hebt gebruikt of ingesteld
    const eqs = curEq() ? [curEq()] : [...new Set([def, ...usedEquips(id, g.id),
      ...Object.keys(S.meta).filter((k) => k.startsWith(id + '|' + g.id + '|')).map((k) => k.split('|')[2]).filter((p) => p && !p.startsWith('st:'))])];
    return eqs.map((eq) => {
      const eqTxt = eqs.length > 1 || eq !== def ? `${icon('dumbbell', 'xs')} ${esc(equipLabel(eq))}` : '';
      // Kabel: elk station heeft eigen standen; de kaart zonder station bewaart de notitie (en oude standen)
      const sts = eq === 'cable' ? (curSt() ? [curSt()] : stationsWithMeta(id, g.id, eq)) : [];
      const base = getMeta(id, g.id, eq);
      const baseHas = base.fields.length || base.note || base.plusKg || base.step;
      const list = eq !== 'cable' ? [null] : [...sts, ...(!curSt() && (baseHas || !sts.length) ? [null] : [])];
      return list.map((st) => {
        const m = st ? getMeta(id, g.id, eq, st) : base;
        const has = m.fields.length || m.note || m.plusKg || m.step;
        const sub = [eqTxt, st ? `${icon('cable', 'xs')} ${esc(stationName(g.id, st))}` : sts.length && base.fields.length ? `${icon('cable', 'xs')} ${t('stationNone')}` : ''].filter(Boolean).join(' · ');
        return `<div class="card">
      <div class="card-head"><h3><i class="gym-dot" style="background:${gymColor(g.id)}"></i>${esc(g.name)}</h3><button class="link" data-a="exdMeta" data-gym="${g.id}" data-eq="${eq}" data-st="${st || ''}">${has ? t('edit') : t('add')}</button></div>
      ${sub ? `<div class="muted small meta-eq">${sub}</div>` : ''}
      ${has ? `${metaChips(m)}<div class="muted small meta-extra">${m.plusKg ? `${t('plusWeight')}: ${fmtNum(m.plusKg)} kg` : ''}${m.plusKg && m.step ? ' · ' : ''}${m.step ? `${t('stepKg')}: ${fmtNum(m.step)} kg` : ''}</div>` : `<p class="muted small">${t('noSettingsYet')}</p>`}
    </div>`;
      }).join('');
    }).join('');
  }).join('') + `<p class="hint">${t('settingsHint')}</p>`;
}

registerView('ex', (id) => {
  const ex = exById(id);
  if (!ex) return notFound();
  if (d.id !== id) d = { id, gym: S.settings.prevByGym && S.settings.gymId ? S.settings.gymId : 'all', tab: 'history', metric: 'e1rm', st: null, eq: null };
  const tabs = [['history', t('tabHist')], ['chart', t('tabChart')], ['records', t('tabRecords')], ...(isCardioEx(id) ? [] : [['settings', t('tabSettings')]])];
  const body = d.tab === 'chart' ? chartHTML(id) : d.tab === 'records' ? recordsHTML(id) : d.tab === 'settings' ? settingsHTML(id) : historyHTML(id);
  return `${navBar({ title: nameOf(ex), right: `<button class="icon-btn" data-a="exdMenu" data-id="${id}" aria-label="${t('more')}">${icon('more')}</button>` })}
    <div class="exd-sub muted">${muscleLabel(ex.muscle)} · ${equipLabel(ex.equip)} · ${icon('timer', 'xs')} ${fmtRest(restFor(id))}</div>
    ${visualCard(ex)}
    <div class="chips-scroll">${[['all', t('allGyms')], ...S.gyms.map((g) => [g.id, g.name])].map(([gid, name]) => `<button class="fchip ${d.gym === gid ? 'on' : ''}" data-a="exdGym" data-g="${gid}">${gid !== 'all' ? `<i class="gym-dot" style="background:${gymColor(gid)}"></i>` : ''}${esc(name)}</button>`).join('')}</div>
    ${equipFilter(id)}
    ${stationFilter(id)}
    <div class="seg">${tabs.map(([k, l]) => `<button class="${d.tab === k ? 'on' : ''}" data-a="exdTab" data-t="${k}">${l}</button>`).join('')}</div>
    ${body}`;
}, { tab: 'home' });

A.exdGym = (el) => { d.gym = el.dataset.g; d.st = null; render(); };
A.exdEq = (el) => { d.eq = el.dataset.eq || null; d.st = null; render(); };
A.exdSt = (el) => { d.st = el.dataset.st || null; render(); };
A.exdTab = (el) => { d.tab = el.dataset.t; render(); };
A.exdMetric = (el) => { d.metric = el.dataset.m; render(); };
A.exdMeta = (el) => openMetaEditor(d.id, el.dataset.gym, () => render(), el.dataset.eq || null, el.dataset.st || null);

A.exdMenu = async (el) => {
  const ex = exById(el.dataset.id);
  const v = await actionSheet({
    title: nameOf(ex),
    options: [
      { label: t('editExercise'), value: 'edit', icon: 'note' },
      { label: t('restTimeN', { t: fmtRest(restFor(ex.id)) }), value: 'rest', icon: 'timer' },
      { label: t('deleteExercise'), value: 'del', icon: 'trash', danger: true },
    ],
  });
  if (v === 'edit') openExerciseForm({ ex, onSave: () => render() });
  else if (v === 'rest') {
    const sec = await pickRest(restFor(ex.id));
    if (sec) { ex.rest = sec; persist('exercises'); render(); }
  } else if (v === 'del') {
    const used = S.sessions.some((s) => s.items.some((it) => it.exerciseId === ex.id))
      || S.templates.some((tp) => tp.items.some((it) => it.exerciseId === ex.id || Object.values(it.alts || {}).includes(ex.id)))
      || (S.active && S.active.items.some((it) => it.exerciseId === ex.id));
    if (used) { toast(t('exInUse')); return; }
    const ok = await confirmDialog({ title: t('deleteExerciseQ'), text: nameOf(ex), ok: t('delete'), danger: true });
    if (!ok) return;
    S.exercises = S.exercises.filter((x) => x.id !== ex.id);
    if (ex.lib) { S.deletedLib = [...(S.deletedLib || []), ex.id]; persist('deletedLib'); }
    invalidateEx();
    persist('exercises');
    back('exercises');
  }
};
