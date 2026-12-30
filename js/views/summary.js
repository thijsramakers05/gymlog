// Overzicht na de workout: totalen, records, elke oefening t.o.v. de vorige keer, spierkaart en streak.
// Verschijnt direct na "Afronden" en is later opnieuw te openen vanuit de workout in de historie.
import { S } from '../store.js';
import { A, registerView, go, back } from '../core.js';
import { t } from '../i18n.js';
import { esc, icon, fmtNum, fmtBig, fmtDurShort, fmtDateLong, fmtTime, fmtSet, fmtDate, weekStart } from '../util.js';
import {
  exById, exName, gymName, gymColor, sessionStats, realSessions, streakInfo, earnedFreeze, effKg, e1rm, isWork,
  itemVol, prevItemBefore, musclesOf, itemStation, cardioItem, cardioSum, cardioTxt,
} from '../logic.js';
import { notFound, withEquip, muscleLabel, cardioLine, nSetsTxt } from './shared.js';
import { mmMulti } from '../visual.js';
import { afterFinish } from './social.js';

// De net afgeronde workout: bij "Klaar" volgt nog de vraag of je samen trainde
let pending = null;

export function showSummary(session, together) {
  pending = { id: session.id, session, together: together || [] };
  go('summary/' + session.id, true);
}

const kgTxt = (v) => fmtNum(Math.round((v || 0) * 10) / 10);

// Onderdelen van een record: soort, waarde en wat het was
export function prParts(x, kgEff) {
  const k = kgEff != null ? kgEff : x.kg || 0;
  const was = x.prWas != null ? x.prWas : null;
  if (x.pr === 'kg') return { label: t('prKg'), val: `${kgTxt(k)} kg`, was: was != null ? t('prWasKg', { v: kgTxt(was) }) : '' };
  if (x.pr === 'e1rm') return { label: t('prE1rm'), val: `≈ ${kgTxt(e1rm(k, x.reps))} kg`, was: was != null ? t('prWasKg', { v: kgTxt(was) }) : '' };
  if (x.pr === 'reps') return { label: t('prReps'), val: `${kgTxt(k)} kg × ${x.reps}`, was: was != null ? t('prWasReps', { n: was }) : '' };
  return { label: 'PR', val: fmtSet(x), was: '' };
}
export const volParts = (vol, was) => ({ label: t('prVol'), val: `${fmtBig(vol)} kg`, was: was ? t('prWasKg', { v: fmtBig(was) }) : '' });
const partsText = (name, p) => `${p.label}: ${name} ${p.val}${p.was ? ` (${p.was})` : ''}`;
// Tekst voor de melding tijdens de workout
export const prText = (name, x, kgEff) => partsText(name, prParts(x, kgEff));
export const volText = (name, vol, was) => partsText(name, volParts(vol, was));
// Korte naam van een record (voor in de historie)
export const prShort = (pr) => ({ kg: 'PR', e1rm: '1RM', reps: t('prRepsShort') }[pr] || 'PR');

// Vorige workout van hetzelfde schema (of met dezelfde naam)
function prevSession(s) {
  return S.sessions.find((x) => x.id !== s.id && x.start < s.start && !x.imported
    && (s.templateId ? x.templateId === s.templateId : x.name === s.name)) || null;
}

function delta(cur, prev) {
  if (!prev) return `<span class="sum-delta new">${t('sumFirst')}</span>`;
  const pct = Math.round(((cur - prev) / prev) * 100);
  if (Math.abs(pct) < 1) return `<span class="sum-delta same">= ${t('sumSame')}</span>`;
  return `<span class="sum-delta ${pct > 0 ? 'up' : 'down'}">${pct > 0 ? '▲' : '▼'} ${Math.abs(pct)}%</span>`;
}

function recordsCard(s) {
  const rows = [];
  for (const it of s.items) {
    const name = withEquip(exName(it.exerciseId), it);
    for (const x of it.sets) {
      if (!x.pr) continue;
      rows.push({ name, p: prParts(x, effKg(x, it.exerciseId, s.gymId, it.equip, it.station)) });
    }
    if (it.volPr) rows.push({ name, p: volParts(itemVol(it, s.gymId), it.volWas) });
  }
  if (!rows.length) return '';
  return `<div class="card sum-recs"><h3 class="card-h">${icon('trophy', 'sm')} ${t('sumRecords', { n: rows.length })}</h3>
    ${rows.map(({ name, p }) => `<div class="sum-rec"><span class="sum-rec-ic">${icon('trophy', 'xs')}</span><div class="sum-rec-main"><div><b>${esc(p.label)}</b> · ${esc(name)}</div><div class="muted small">${esc(p.val)}${p.was ? ` · ${esc(p.was)}` : ''}</div></div></div>`).join('')}
  </div>`;
}

function exercisesCard(s) {
  const rows = s.items.map((it) => {
    if (cardioItem(it)) {
      return `<button class="sum-ex" data-a="openEx" data-id="${it.exerciseId}">
      <div class="sum-ex-top"><b>${esc(exName(it.exerciseId))}</b></div>
      <div class="muted small">${esc([nSetsTxt(it.sets.length, true), it.sets.length === 1 ? fmtSet(it.sets[0]) : cardioTxt(cardioSum(it))].filter(Boolean).join(' · '))}</div>
    </button>`;
    }
    const work = it.sets.filter((x) => isWork(x) && x.reps);
    let best = null; let bestE = -1;
    for (const x of work) {
      const e = e1rm(effKg(x, it.exerciseId, s.gymId, it.equip, it.station) || 0, x.reps);
      if (e > bestE) { bestE = e; best = x; }
    }
    const vol = itemVol(it, s.gymId);
    const prev = prevItemBefore(s, it);
    const prevVol = prev ? itemVol(prev.item, prev.session.gymId) : 0;
    const st = itemStation(s.gymId, it);
    const prs = it.sets.filter((x) => x.pr).length + (it.volPr ? 1 : 0);
    const parts = [t('nSets', { n: it.sets.length })];
    if (best) parts.push(`${t('bestSet')}: ${fmtSet(best)}`);
    if (vol) parts.push(`${fmtBig(vol)} kg`);
    return `<button class="sum-ex" data-a="openEx" data-id="${it.exerciseId}">
      <div class="sum-ex-top"><b>${esc(withEquip(exName(it.exerciseId), it))}${st ? ` <span class="muted small">· ${esc(st)}</span>` : ''}</b>${prs ? `<span class="pr-mini">${icon('trophy', 'xs')} ${prs}</span>` : ''}${vol ? delta(vol, prevVol) : ''}</div>
      <div class="muted small">${esc(parts.join(' · '))}${prev ? ` · ${esc(t('sumVsDate', { d: fmtDate(prev.session.start) }))}` : ''}</div>
    </button>`;
  }).join('');
  return `<div class="card sum-exs"><h3 class="card-h">${t('sumPerEx')}</h3>${rows}</div>`;
}

function musclesCard(s) {
  const count = {};
  const sec = new Set();
  for (const it of s.items) {
    const ex = exById(it.exerciseId);
    if (!ex) continue;
    const mus = musclesOf(ex);
    const n = it.sets.filter(isWork).length;
    if (!n) continue;
    count[mus.primary] = (count[mus.primary] || 0) + n;
    mus.sec.forEach((m) => sec.add(m));
  }
  const prim = Object.keys(count).filter((m) => m !== 'other');
  if (!prim.length) return '';
  const top = Object.entries(count).filter(([m]) => m !== 'other').sort((a, b) => b[1] - a[1]);
  return `<div class="card sum-mm"><h3 class="card-h">${t('sumMuscles')}</h3>
    <div class="mm-pair">${['front', 'back'].map((v) => `<figure>${mmMulti(prim, [...sec], v)}<figcaption>${t(v === 'front' ? 'viewFront' : 'viewBack')}</figcaption></figure>`).join('')}</div>
    <div class="sum-mus">${top.map(([m, n]) => `<span class="chip">${esc(muscleLabel(m))} <b>${n}</b></span>`).join('')}</div>
    <p class="muted small center">${t('sumMusclesHint')}</p>
  </div>`;
}

registerView('summary', (id) => {
  const s = S.sessions.find((x) => x.id === id);
  if (!s) return notFound();
  const st = sessionStats(s);
  const prev = prevSession(s);
  const pst = prev ? sessionStats(prev) : null;
  const thisWeek = realSessions().filter((x) => x.start >= weekStart(Date.now())).length;
  const { streak } = streakInfo();
  const fresh = pending && pending.id === id;
  const cmp = pst && pst.vol
    ? `<div class="sum-cmp">${delta(st.vol, pst.vol)}<span class="muted small">${esc(t('sumVolVs', { d: fmtDate(prev.start) }))}</span></div>`
    : '';
  return `<div class="sum-hero">
      <div class="sum-badge">${icon(st.prs ? 'trophy' : 'check')}</div>
      <h1>${t(fresh ? 'sumTitle' : 'sumTitleLater')}</h1>
      <div class="sum-name">${esc(s.name)}</div>
      <div class="muted small cap-first">${esc(fmtDateLong(s.start))} · ${fmtTime(s.start)}${s.gymId ? ` · <i class="gym-dot" style="background:${gymColor(s.gymId)}"></i>${esc(gymName(s.gymId))}` : ''}</div>
    </div>
    <div class="stat-row four">
      <div class="stat"><div class="stat-v">${s.imported ? '—' : fmtDurShort(st.dur)}</div><div class="stat-l">${t('duration')}</div></div>
      <div class="stat"><div class="stat-v">${st.sets}</div><div class="stat-l">sets</div></div>
      <div class="stat"><div class="stat-v">${fmtBig(st.vol)}</div><div class="stat-l">kg ${t('volume')}</div></div>
      <div class="stat"><div class="stat-v">${st.prs}</div><div class="stat-l">${t('sumRecordsShort')}</div></div>
    </div>
    ${cardioLine(s)}
    ${cmp}
    ${recordsCard(s)}
    ${exercisesCard(s)}
    ${musclesCard(s)}
    ${fresh || s.start >= weekStart(Date.now()) ? `<div class="card sum-streak"><span class="sum-flame">${icon('flame', 'flame')}</span><div><b>${streak > 1 ? t('sumStreak', { n: streak }) : t('sumStreak1')}</b><div class="muted small">${t('sumThisWeek', { n: thisWeek })}</div>${!s.imported && earnedFreeze(s.id) ? `<div class="sum-frz">${icon('snow', 'xs')} ${t('frzEarned')}</div>` : ''}</div></div>` : ''}
    <div class="sum-btns">
      <button class="btn primary btn-block" data-a="sumDone" data-id="${id}">${t('done')}</button>
      <button class="btn secondary btn-block" data-a="sumOpen" data-id="${id}">${t('sumOpenWorkout')}</button>
    </div>`;
}, { noTabs: true, cls: 'sum-screen' });

// Net afgerond: daarna vragen of je samen trainde (verzoeken van vrienden, overlappende workouts)
function runAfter(id) {
  if (!pending || pending.id !== id) return false;
  const p = pending;
  pending = null;
  setTimeout(() => afterFinish(p.session, p.together), 500);
  return true;
}

A.sumDone = (el) => {
  const id = el.dataset.id;
  if (runAfter(id)) go('history', true);
  else back('session/' + id);
};
A.sumOpen = (el) => {
  const id = el.dataset.id;
  const fresh = runAfter(id);
  go('session/' + id, fresh);
};
A.openSummary = (el) => go('summary/' + el.dataset.id);
