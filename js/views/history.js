// Historie: streak, kalender, lijst van workouts, workout-detail.
import { S, persist, putSession } from '../store.js';
import { A, IN, registerView, render, go, back } from '../core.js';
import { t } from '../i18n.js';
import { esc, icon, fmtSet, fmtNum, parseNum, parseMin, fmtBig, fmtDurShort, fmtDate, fmtDateLong, fmtTime, startOfDay, weekStart, addDays, isoWeek, debounce } from '../util.js';
import { exName, gymName, gymColor, sessionStats, realSessions, streakInfo, FREEZE_EVERY, FREEZE_MAX, setLabel, itemStation, itemVol, cardioItem, cardioSum, blockKeys } from '../logic.js';
import { navBar, notFound, metaChips, stationChip, equipChip, gOnly, hrSpans, hrLine, gOnlyTiles, cardioLine } from './shared.js';
import { prShort, volParts } from './summary.js';
import { actionSheet, openSheet, toast } from '../ui.js';
import { locale } from '../util.js';
import { R } from '../friends.js';
import { myId } from '../cloud.js';
import { commentsSection, afterComments, commentCount, togetherLine, togetherOwn, tagFriends } from './social.js';
import { isCardio, sportOf, sportName } from '../plan.js';
import { cardioStatsLine, cardioTitle, cardioDetail } from './cardio.js';
import { tplFromSession } from '../trash.js';
import { askDeleteSession } from './trash.js';
import { hasRoute } from '../routes.js';
import { wipeRoute } from './routes.js';

let calMonth = (() => { const d = new Date(); return new Date(d.getFullYear(), d.getMonth(), 1).getTime(); })();
let selDay = null;

export function statTiles() {
  const list = realSessions();
  const thisWeek = list.filter((s) => s.start >= weekStart(Date.now())).length;
  const info = streakInfo();
  return `<div class="stat-row">
    <div class="stat"><div class="stat-v">${icon('flame', 'flame')}${info.streak}</div><div class="stat-l">${t('weeksStreak')}</div></div>
    <div class="stat"><div class="stat-v">${thisWeek}</div><div class="stat-l">${t('thisWeek')}</div></div>
    <div class="stat"><div class="stat-v">${list.length}</div><div class="stat-l">${t('totalWorkouts')}</div></div>
  </div>
  ${list.length ? freezeRow(info) : ''}`;
}

// Streak freezes (1.32.0): hoeveel je er hebt en wanneer de volgende komt. Tik voor uitleg.
const nFreezes = (n) => (n === 0 ? t('frz0') : n === 1 ? t('frz1') : t('frzN', { n }));
const nextFreeze = (i) => (i.freezes >= FREEZE_MAX ? t('frzFull') : i.toNext === 1 ? t('frzNext1') : t('frzNextN', { n: i.toNext }));
function freezeRow(i) {
  const flakes = Array.from({ length: FREEZE_MAX }, (_, n) => icon('snow', n < i.freezes ? 'sm on' : 'sm')).join('');
  return `<button class="card frz-row" data-a="freezeInfo"><span class="frz-ics">${flakes}</span><span class="lr-main"><b>${esc(nFreezes(i.freezes))}</b><small>${esc(i.lastFrozen ? t('frzLast') : nextFreeze(i))}</small></span>${icon('chevR', 'sm muted')}</button>`;
}
A.freezeInfo = () => {
  const i = streakInfo();
  const used = i.frozen.slice(-4).reverse();
  openSheet(`<div class="wn-head"><span class="wn-ic frz">${icon('snow')}</span><h3>${t('frzTitle')}</h3></div>
    <p class="frz-now"><b>${esc(nFreezes(i.freezes))}</b><br><span class="muted">${esc(nextFreeze(i))}</span></p>
    <ul class="wn-list frz-list"><li>${t('frzHow1')}</li><li>${t('frzHow2', { n: FREEZE_EVERY, max: FREEZE_MAX })}</li><li>${t('frzHow3')}</li><li>${t('frzHow4')}</li></ul>
    ${used.length ? `<h2 class="list-h">${t('frzUsed')}</h2><div class="list-card frz-used">${used.map((w) => `<div class="list-row">${icon('snow', 'sm')}<span class="lr-main">${esc(t('weekN', { n: isoWeek(w) }))}</span><span class="lr-val">${esc(fmtDate(w))} – ${esc(fmtDate(addDays(w, 6)))}</span></div>`).join('')}</div>` : ''}
    <button class="btn primary btn-block" data-a="closeSheet">${t('wnOk')}</button>`, { cls: 'wn' });
};

function calendar(list) {
  const m = new Date(calMonth);
  const y = m.getFullYear();
  const mo = m.getMonth();
  const offset = (new Date(y, mo, 1).getDay() + 6) % 7;
  const days = new Date(y, mo + 1, 0).getDate();
  const has = new Map();
  list.forEach((s) => { const k = startOfDay(s.start); has.set(k, (has.get(k) || 0) + 1); });
  const today = startOfDay(Date.now());
  const wd = t('weekdaysShort').split(',');
  const frozen = new Set(streakInfo().frozen);
  let cells = '';
  for (let i = 0; i < offset; i++) cells += '<span></span>';
  for (let d = 1; d <= days; d++) {
    const ts = new Date(y, mo, d).getTime();
    const n = has.get(ts) || 0;
    const fz = !n && frozen.has(weekStart(ts));
    // Sneeuwvlokje op de eerste dag van een bevroren week die in deze maand valt
    const flake = fz && (d === 1 || (offset + d - 1) % 7 === 0) ? `<span class="cal-flake" role="img" aria-label="${esc(t('frzWeek'))}">${icon('snow', 'xs')}</span>` : '';
    cells += `<button class="cal-day ${n ? 'has' : ''} ${fz ? 'frz' : ''} ${ts === today ? 'today' : ''} ${ts === selDay ? 'sel' : ''}" data-a="calDay" data-ts="${ts}" ${n ? '' : 'tabindex="-1"'}>${d}${n > 1 ? '<i></i>' : ''}${flake}</button>`;
  }
  const title = m.toLocaleDateString(locale(), { month: 'long', year: 'numeric' });
  return `<div class="cal-head"><button class="icon-btn" data-a="calNav" data-d="-1" aria-label="‹">${icon('chevL')}</button><b>${esc(title)}</b><button class="icon-btn" data-a="calNav" data-d="1" aria-label="›">${icon('chevR')}</button></div>
    <div class="cal-grid">${wd.map((x) => `<span class="cal-wd">${x}</span>`).join('')}${cells}</div>`;
}

function sessionCard(s) {
  const st = sessionStats(s);
  const shown = s.items.slice(0, 6);
  const kn = (R.bySession.get(s.id) || []).length;
  const cn = myId() ? commentCount(myId(), s.id) : 0;
  if (isCardio(s)) {
    return `<div class="card sess cd-sess" data-a="openSession" data-id="${s.id}">
    <div class="sess-top"><div><div class="sess-name">${cardioTitle(s)}</div><div class="muted small">${esc(fmtDateLong(s.start))} · ${fmtTime(s.start)}</div></div>
      <span class="badges">${kn ? `<span class="kudos-badge">${icon('thumb', 'xs')} ${kn}</span>` : ''}${cn ? `<span class="kudos-badge">${icon('chat', 'xs')} ${cn}</span>` : ''}</span></div>
    ${myId() ? togetherLine(myId(), s.id) : ''}
    ${cardioStatsLine(s, true)}
    ${s.note ? `<div class="sess-ex muted small">${esc(s.note)}</div>` : ''}
  </div>`;
  }
  const cardio = cardioLine(s, true);
  return `<div class="card sess" data-a="openSession" data-id="${s.id}">
    <div class="sess-top"><div><div class="sess-name">${esc(s.name)}</div><div class="muted small">${esc(fmtDateLong(s.start))} · ${fmtTime(s.start)}</div></div>
      <span class="badges">${kn ? `<span class="kudos-badge">${icon('thumb', 'xs')} ${kn}</span>` : ''}${cn ? `<span class="kudos-badge">${icon('chat', 'xs')} ${cn}</span>` : ''}${st.prs ? `<span class="pr-badge">${icon('trophy', 'xs')} ${st.prs}</span>` : ''}</span></div>
    ${myId() ? togetherLine(myId(), s.id) : ''}
    ${gOnly(s) ? `<div class="sess-stats"><span>${icon('clock', 'xs')} ${fmtDurShort(st.dur)}</span>${hrSpans(s)}<span class="muted">${icon('watch', 'xs')} Garmin</span></div>`
      : `<div class="sess-stats"><span>${icon('clock', 'xs')} ${fmtDurShort(st.dur)}</span><span><i class="gym-dot" style="background:${gymColor(s.gymId)}"></i>${esc(gymName(s.gymId) || t('noGym'))}</span>${!st.sets && cardio ? '' : `<span>${st.sets} sets</span><span>${fmtBig(st.vol)} kg</span>`}${cardio}${hrSpans(s)}</div>`}
    <div class="sess-ex">${shown.map((it) => `<div><span class="muted">${cardioItem(it) ? fmtDurShort(cardioSum(it).sec * 1000) : `${it.sets.length} ×`}</span> ${esc(exName(it.exerciseId))}</div>`).join('')}${s.items.length > shown.length ? `<div class="muted">+ ${s.items.length - shown.length}</div>` : ''}</div>
  </div>`;
}

registerView('history', () => {
  const list = realSessions();
  const m = new Date(calMonth);
  const mEnd = new Date(m.getFullYear(), m.getMonth() + 1, 1).getTime();
  const shown = selDay
    ? list.filter((s) => startOfDay(s.start) === selDay)
    : list.filter((s) => s.start >= calMonth && s.start < mEnd);
  const head = selDay ? fmtDateLong(selDay) : m.toLocaleDateString(locale(), { month: 'long' });
  return `<header class="big-head"><h1>${t('tabHistory')}</h1>${S.sessions.some(hasRoute) ? `<button class="head-pill" data-a="go" data-to="routes">${icon('route', 'sm')}<span>${t('enTab_routes')}</span></button>` : ''}</header>
    ${statTiles()}
    <div class="card cal">${calendar(list)}</div>
    <div class="section-head"><h2 class="cap-first">${esc(head)}</h2>${selDay ? `<button class="link" data-a="calClear">${t('showMonth')}</button>` : ''}</div>
    ${shown.length ? shown.map(sessionCard).join('') : `<p class="muted center pad">${list.length ? t('noSessionsMonth') : t('noSessionsYet')}</p>`}`;
}, { tab: 'history' });

A.calNav = (el) => {
  const m = new Date(calMonth);
  calMonth = new Date(m.getFullYear(), m.getMonth() + +el.dataset.d, 1).getTime();
  selDay = null;
  render();
};
A.calDay = (el) => {
  const ts = +el.dataset.ts;
  if (!el.classList.contains('has')) return;
  selDay = selDay === ts ? null : ts;
  render();
};
A.calClear = () => { selDay = null; render(); };
A.openSession = (el) => {
  go('session/' + el.dataset.id);
  if (el.dataset.cmt) setTimeout(() => A.toComments(), 350);
};

// ---------- Detail ----------
let editing = null;

// Kudos die vrienden op deze workout gaven
function kudosLine(id) {
  const names = R.bySession.get(id) || [];
  if (!names.length) return '';
  const shown = names.slice(0, 3).join(', ');
  const more = names.length > 3 ? ' ' + t('kudosMore', { n: names.length - 3 }) : '';
  // Emoji's (1.25.0): alleen 👍 = het duimpje, anders de emoji's met hun aantal
  const emo = Object.entries((R.emoBySession && R.emoBySession.get(id)) || {}).sort((a, b) => b[1] - a[1]);
  const onlyThumb = !emo.length || (emo.length === 1 && emo[0][0] === '👍');
  const head = onlyThumb ? t('nKudos', { n: names.length }) : emo.map(([e, n]) => `${e} ${n}`).join('  ');
  return `<div class="card kudos-card mine"><span class="kudos-ic${onlyThumb ? '' : ' emo'}">${onlyThumb ? icon('thumb', 'sm') : emo[0][0]}</span><div><b>${esc(head)}</b><div class="muted small">${esc(shown + more)}</div></div></div>`;
}

registerView('session', (id) => {
  const s = S.sessions.find((x) => x.id === id);
  if (!s) return notFound();
  if (isCardio(s)) {
    return `${navBar({ title: s.name, right: `<button class="icon-btn" data-a="sessMenu" data-id="${id}" aria-label="${t('more')}">${icon('more')}</button>` })}
    <div class="sd-head"><div class="muted cap-first">${esc(fmtDateLong(s.start))} · ${fmtTime(s.start)}</div>
      <div class="muted cd-sd-sport"><span class="cd-badge s-${sportOf(s)}">${icon(sportOf(s), 'xs')}</span>${esc(sportName(sportOf(s)))}</div></div>
    ${cardioDetail(s, true)}
    ${kudosLine(s.id)}
    ${togetherOwn(s)}
    ${commentsSection(myId(), s.id)}`;
  }
  const st = sessionStats(s);
  const ed = editing === id;
  const right = ed
    ? `<button class="btn small primary" data-a="sessEditDone">${t('done')}</button>`
    : `<button class="icon-btn" data-a="sessMenu" data-id="${id}" aria-label="${t('more')}">${icon('more')}</button>`;
  const go1 = gOnly(s);
  return `${navBar({ title: s.name, right })}
    <div class="sd-head"><div class="muted cap-first">${esc(fmtDateLong(s.start))} · ${fmtTime(s.start)}${s.imported ? ' · ' + t('imported') : ''}</div>
      ${go1 ? `<div class="muted">${icon('watch', 'xs')} ${t('gFromGarmin')}</div>` : `<div class="muted"><i class="gym-dot" style="background:${gymColor(s.gymId)}"></i>${esc(gymName(s.gymId) || t('noGym'))}</div>`}</div>
    ${go1 ? gOnlyTiles(s, fmtDurShort(st.dur)) + `<p class="hint">${t('gOnlyHint')}</p>` : `<div class="stat-row four">
      <div class="stat"><div class="stat-v">${s.imported ? '—' : fmtDurShort(st.dur)}</div><div class="stat-l">${t('duration')}</div></div>
      <div class="stat"><div class="stat-v">${st.sets}</div><div class="stat-l">sets</div></div>
      <div class="stat"><div class="stat-v">${fmtBig(st.vol)}</div><div class="stat-l">kg ${t('volume')}</div></div>
      <div class="stat"><div class="stat-v">${st.prs}</div><div class="stat-l">PR's</div></div>
    </div>
    ${cardioLine(s)}
    ${hrLine(s)}`}
    ${s.imported || ed || go1 ? '' : `<button class="sum-link" data-a="openSummary" data-id="${s.id}">${icon('chart', 'sm')}<span>${t('sumOpen')}</span>${icon('chevR', 'sm')}</button>`}
    ${kudosLine(s.id)}
    ${togetherOwn(s)}
    ${s.items.map((it, ii) => `<div class="card">
      <button class="ex-name" data-a="openEx" data-id="${it.exerciseId}">${esc(exName(it.exerciseId))}</button>
      ${metaChips(it.meta, equipChip(it) + stationChip(itemStation(s.gymId, it)))}
      ${it.note ? `<div class="ex-note">${icon('note', 'xs')} ${esc(it.note)}</div>` : ''}
      <div class="hist-sets">${it.sets.map((x, j) => `<div class="hs-row"><span class="set-type t-${x.type}">${setLabel(it.sets, j)}</span>
        ${ed && x.type === 'c' ? `<span class="hs-edit bk">${blockEdit(it, x).map((k) => `<label><input class="in" inputmode="decimal" data-in="hsBlock" data-k="${k}" data-s="${id}" data-ii="${ii}" data-j="${j}" value="${x[k] == null ? '' : fmtNum(k === 'sec' ? x[k] / 60 : x[k])}"><small>${esc(t('bk_' + k))}</small></label>`).join('')}<button class="icon-btn" data-a="hsDel" data-s="${id}" data-ii="${ii}" data-j="${j}">${icon('trash')}</button></span>`
          : ed ? `<span class="hs-edit"><input class="in" inputmode="decimal" data-in="hsKg" data-s="${id}" data-ii="${ii}" data-j="${j}" value="${fmtNum(x.kg)}"><span>×</span><input class="in" inputmode="numeric" data-in="hsReps" data-s="${id}" data-ii="${ii}" data-j="${j}" value="${x.reps != null ? x.reps : ''}"><button class="icon-btn" data-a="hsDel" data-s="${id}" data-ii="${ii}" data-j="${j}">${icon('trash')}</button></span>`
          : `<span class="hs-val">${esc(fmtSet(x))}</span>${x.pr ? `<span class="pr-mini">${icon('trophy', 'xs')} ${esc(prShort(x.pr))}</span>` : ''}`}
        </div>${x.note ? `<div class="set-note">${icon('note', 'xs')} ${esc(x.note)}</div>` : ''}`).join('')}</div>
      ${it.volPr ? (() => { const p = volParts(itemVol(it, s.gymId), it.volWas); return `<div class="vol-pr">${icon('trophy', 'xs')} <b>${esc(p.label)}</b> · ${esc(p.val)}${p.was ? ` <span class="muted">(${esc(p.was)})</span>` : ''}</div>`; })() : ''}
    </div>`).join('')}
    ${s.imported ? '' : commentsSection(myId(), s.id)}`;
}, { tab: 'history', after: afterComments });

// Vakken van een cardioblok: wat bij de oefening hoort, plus wat er al in staat
const blockEdit = (it, x) => ['sec', 'kmh', 'inc', 'lvl'].filter((k) => x[k] != null || blockKeys(it.exerciseId).includes(k));

const saveEdit = debounce((s) => putSession(s), 400);
const hsRef = (el) => {
  const s = S.sessions.find((x) => x.id === el.dataset.s);
  return { s, set: s.items[+el.dataset.ii].sets[+el.dataset.j] };
};
IN.hsKg = (el) => { const { s, set } = hsRef(el); set.kg = parseNum(el.value); saveEdit(s); };
IN.hsReps = (el) => { const { s, set } = hsRef(el); const n = parseInt(el.value, 10); set.reps = isNaN(n) ? null : n; saveEdit(s); };
IN.hsBlock = (el) => {
  const { s, set } = hsRef(el);
  const k = el.dataset.k;
  const n = k === 'sec' ? parseMin(el.value) : parseNum(el.value);
  if (n == null || n < 0) delete set[k]; else set[k] = n;
  saveEdit(s);
};
A.hsDel = (el) => {
  const { s } = hsRef(el);
  const it = s.items[+el.dataset.ii];
  it.sets.splice(+el.dataset.j, 1);
  if (!it.sets.length) s.items.splice(+el.dataset.ii, 1);
  putSession(s);
  render();
};
A.sessEditDone = () => { editing = null; render(); };

A.sessMenu = async (el) => {
  const s = S.sessions.find((x) => x.id === el.dataset.id);
  if (!s) return;
  if (isCardio(s)) {
    const c = await actionSheet({
      title: s.name,
      options: [
        { label: t('edit'), value: 'edit', icon: 'note' },
        ...(myId() ? [{ label: t('togetherTag'), value: 'together', icon: 'users' }] : []),
        ...(hasRoute(s) ? [{ label: t('rouWipe'), value: 'route', icon: 'route' }] : []),
        { label: t('deleteCardio'), value: 'del', icon: 'trash', danger: true },
      ],
    });
    if (c === 'edit') go('cardio/' + s.id);
    else if (c === 'together') tagFriends(s);
    else if (c === 'route') wipeRoute(s);
    else if (c === 'del') {
      if (await askDeleteSession(s)) back('history');
    }
    return;
  }
  const v = await actionSheet({
    title: s.name,
    options: [
      ...(!s.imported && !gOnly(s) ? [{ label: t('sumOpen'), value: 'sum', icon: 'trophy' }] : []),
      ...(!gOnly(s) ? [{ label: t('editSets'), value: 'edit', icon: 'note' }] : []),
      ...(myId() && !s.imported ? [{ label: t('togetherTag'), value: 'together', icon: 'users' }] : []),
      ...(!gOnly(s) ? [{ label: t('saveAsTpl'), value: 'tpl', icon: 'copy' }] : []),
      { label: t('deleteSession'), value: 'del', icon: 'trash', danger: true },
    ],
  });
  if (v === 'sum') go('summary/' + s.id);
  else if (v === 'edit') { editing = s.id; render(); } else if (v === 'together') {
    tagFriends(s);
  } else if (v === 'tpl') {
    S.templates.push(tplFromSession(s));
    persist('templates');
    toast(t('tplCreated'), 'check');
  } else if (v === 'del') {
    if (await askDeleteSession(s)) back('history');
  }
};
