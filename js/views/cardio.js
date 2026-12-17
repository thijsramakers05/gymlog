// Cardio loggen of bewerken: hardlopen, wielrennen, zwemmen. Achteraf invullen (geen gps).
// Plus de stukjes die historie en vrienden gebruiken om een cardiotraining te tonen.
import { S, putSession } from '../store.js';
import { A, IN, registerView, render, go, back } from '../core.js';
import { t } from '../i18n.js';
import { esc, icon, uid, parseNum, fmtNum, pad } from '../util.js';
import { SPORTS, isCardio, sportOf, sportName, dayKey, keyTs, planFor, paceText, paceParts, paceLabel, distText, cardioDur, fmtClock } from '../plan.js';
import { navBar, notFound } from './shared.js';
import { actionSheet, choose, toast } from '../ui.js';
import { epOf, planById, findSess, epKey, enSport, minsTxt, openMatch, parsePace, fmtPace, feedback } from '../endu.js';
import { fbHTML } from './endu.js';

// ---------- Weergave (historie, vrienden) ----------
export const feelText = (n) => (n >= 1 && n <= 5 ? t('feel_' + n) : '');

// Korte regel met tijd · afstand · tempo
export function cardioStatsLine(s) {
  const sp = sportOf(s);
  const dur = cardioDur(s);
  const pace = paceText(sp, s.dist, dur);
  return `<div class="sess-stats"><span>${icon('clock', 'xs')} ${fmtClock(dur)}</span>${s.dist ? `<span>${icon('route', 'xs')} ${esc(distText(sp, s.dist))}</span>` : ''}${pace ? `<span>${icon('gauge', 'xs')} ${esc(pace)}</span>` : ''}${s.hr ? `<span>${icon('heart', 'xs')} ${s.hr}</span>` : ''}</div>`;
}
export const cardioTitle = (s) => `<span class="cd-badge s-${sportOf(s)}">${icon(sportOf(s), 'xs')}</span>${esc(s.name || sportName(sportOf(s)))}`;

// Vier tegels + details voor de detailpagina
export function cardioDetail(s) {
  const sp = sportOf(s);
  const dur = cardioDur(s);
  const pace = paceParts(sp, s.dist, dur);
  const ep = epOf(s);
  const rows = [
    s.hrMax ? [icon('heart', 'sm'), t('cdHrMax'), `${s.hrMax} bpm`] : null,
    s.testPace ? [icon('gauge', 'sm'), t('cdTestPace'), `${fmtPace(s.testPace)} /km`] : null,
    s.kcal ? [icon('flame', 'sm'), t('cdKcal'), `${s.kcal} kcal`] : null,
    s.feel ? [icon('star', 'sm'), t('cdFeel'), feelText(s.feel)] : null,
    ep ? [icon('route', 'sm'), ep.plan.title, `${t('enWeekN', { n: ep.sess.week.n })} · ${minsTxt(ep.sess)} min`]
      : s.goal ? [icon('calendar', 'sm'), t('cdPlanned'), s.goal] : null,
  ].filter(Boolean);
  const fb = ep ? fbHTML(feedback({ st: 'done', s }, ep.sess, ep.plan)) : '';
  return `${fb ? `<div class="cd-fb">${fb}</div>` : ''}<div class="stat-row four">
      <div class="stat"><div class="stat-v">${fmtClock(dur)}</div><div class="stat-l">${t('duration')}</div></div>
      <div class="stat"><div class="stat-v">${esc(s.dist ? distText(sp, s.dist) : '—')}</div><div class="stat-l">${t('cdDist')}</div></div>
      <div class="stat"><div class="stat-v">${esc(pace ? pace.v : '—')}</div><div class="stat-l">${esc(pace ? pace.u : paceLabel(sp))}</div></div>
      <div class="stat"><div class="stat-v">${s.hr || '—'}</div><div class="stat-l">${t('cdHrShort')}</div></div>
    </div>
    ${rows.length ? `<div class="list-card cd-rows">${rows.map(([ic, l, v]) => `<div class="list-row">${ic}<span class="lr-main">${esc(l)}</span><span class="lr-val">${esc(v)}</span></div>`).join('')}</div>` : ''}
    ${s.note ? `<div class="card cd-note">${icon('note', 'xs')} ${esc(s.note)}</div>` : ''}`;
}

// ---------- Sport kiezen ----------
export async function pickSport(title) {
  return actionSheet({ title: title || t('cdLog'), options: SPORTS.map((sp) => ({ label: sportName(sp), value: sp, icon: sp })) });
}
A.logCardio = async () => {
  const sp = await pickSport();
  if (sp) go('cardio/new/' + sp);
};

// ---------- Formulier ----------
let cd = null; // concept
let cdFor = ''; // route waarvoor het concept gemaakt is

const hhmm = (ts) => { const d = new Date(ts); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; };
const num = (v) => { const n = parseNum(v); return n && n > 0 ? n : 0; };
const int = (v) => { const n = Math.round(num(v)); return n > 0 ? n : null; };

function draftNew(sport, key, idx) {
  const today = dayKey(Date.now());
  const k = /^\d{4}-\d{2}-\d{2}$/.test(key || '') && key <= today ? key : today;
  const it = idx != null && idx !== '' ? planFor(keyTs(k)).items[+idx] : null;
  const pl = it && it.t === 'cardio' ? it : null;
  const sp = SPORTS.includes(sport) ? sport : (pl && pl.sport) || 'run';
  return { id: null, sport: sp, name: (pl && pl.label) || '', goal: (pl && pl.label) || '', date: k, time: k === today ? hhmm(Date.now()) : '18:00', h: '', m: '', s: '', dist: '', hr: '', hrMax: '', test: '', kcal: '', feel: 0, note: '', ep: null, isTest: false };
}

// Training uit een duurschema loggen: sport, naam en geplande duur staan al klaar
function draftEp(pid, sid) {
  const plan = planById(pid);
  const ps = plan && findSess(plan, sid);
  if (!ps) return null;
  const d = draftNew(SPORTS.includes(enSport(ps)) ? enSport(ps) : 'run');
  d.ep = epKey(pid, sid);
  d.isTest = !!ps.test;
  d.name = ps.title && ps.title.length <= 40 ? ps.title : '';
  d.goal = `${t('enWeekN', { n: ps.week.n })} · ${minsTxt(ps)} min${ps.title ? ' · ' + ps.title : ''}`;
  if (ps.minutes) { d.h = ps.minutes >= 60 ? String(Math.floor(ps.minutes / 60)) : ''; d.m = String(ps.minutes % 60); }
  return d;
}

function draftFrom(s) {
  const sp = sportOf(s);
  const d = Math.round(cardioDur(s) / 1000);
  const h = Math.floor(d / 3600);
  const m = Math.floor((d % 3600) / 60);
  const end = s.end || s.start;
  return {
    id: s.id, sport: sp, name: s.name === sportName(sp) ? '' : s.name || '', goal: s.goal || '',
    date: dayKey(end), time: hhmm(end),
    h: h ? String(h) : '', m: m || h ? String(m) : '', s: d % 60 ? String(d % 60) : '',
    dist: s.dist ? (sp === 'swim' ? String(Math.round(s.dist)) : fmtNum(s.dist / 1000)) : '',
    hr: s.hr ? String(s.hr) : '', kcal: s.kcal ? String(s.kcal) : '', feel: s.feel || 0, note: s.note || '',
    hrMax: s.hrMax ? String(s.hrMax) : '', test: s.testPace ? fmtPace(s.testPace) : '', ep: s.ep || null,
    isTest: !!(epOf(s) && epOf(s).sess.test) || !!s.testPace,
  };
}

const durMs = () => (num(cd.h) * 3600 + num(cd.m) * 60 + num(cd.s)) * 1000;
const distM = () => { const d = num(cd.dist); return d ? Math.round(cd.sport === 'swim' ? d : d * 1000) : 0; };
const paceNow = () => paceText(cd.sport, distM(), durMs());

registerView('cardio', (a, b, c, d) => {
  if (!cd || cdFor !== location.hash) {
    if (a === 'new') cd = draftNew(b, c, d);
    else if (a === 'ep') {
      cd = draftEp(b, c);
      if (!cd) return notFound();
    } else {
      const s = S.sessions.find((x) => x.id === a && isCardio(x));
      if (!s) return notFound();
      cd = draftFrom(s);
    }
    cdFor = location.hash;
  }
  const unit = cd.sport === 'swim' ? 'm' : 'km';
  const inp = (f, mode, ph, extra = '') => `<input class="in" inputmode="${mode}" data-in="cdF" data-f="${f}" value="${esc(cd[f])}" placeholder="${ph}" autocomplete="off" ${extra}>`;
  return `${navBar({ title: cd.id ? t('cdEdit') : t('cdLog'), backTo: 'home' })}
    <div class="seg cd-sport">${SPORTS.map((sp) => `<button class="${cd.sport === sp ? 'on' : ''}" data-a="cdSport" data-s="${sp}">${icon(sp, 'sm')}<span>${esc(sportName(sp))}</span></button>`).join('')}</div>
    ${cd.goal ? `<div class="cd-goal">${icon('calendar', 'xs')} ${t('cdPlanned')}: <b>${esc(cd.goal)}</b></div>` : ''}
    <div class="card form-card cd-form">
      <label class="field"><span>${t('name')}</span><input data-in="cdF" data-f="name" value="${esc(cd.name)}" placeholder="${esc(sportName(cd.sport))}" maxlength="60" autocomplete="off"></label>
      <div class="field-row">
        <label class="field"><span>${t('cdDate')}</span><input type="date" data-in="cdF" data-f="date" value="${cd.date}" max="${dayKey(Date.now())}"></label>
        <label class="field"><span>${t('cdEndTime')}</span><input type="time" data-in="cdF" data-f="time" value="${cd.time}"></label>
      </div>
      <div class="field-l">${t('cdDuration')}</div>
      <div class="cd-dur">
        <label>${inp('h', 'numeric', '0', 'maxlength="2"')}<span>${t('cdHours')}</span></label>
        <label>${inp('m', 'numeric', '0', 'maxlength="2"')}<span>min</span></label>
        <label>${inp('s', 'numeric', '0', 'maxlength="2"')}<span>s</span></label>
      </div>
      <div class="cd-two">
        <label><span class="field-l">${t('cdDist')}</span><span class="cd-unit">${inp('dist', 'decimal', cd.sport === 'swim' ? '1500' : cd.sport === 'bike' ? '40' : '8')}<i>${unit}</i></span></label>
        <div><span class="field-l">${esc(paceLabel(cd.sport))}</span><div class="cd-pace" id="cd-pace">${esc(paceNow() || '—')}</div></div>
      </div>
      <div class="cd-two">
        <label><span class="field-l">${t('cdHr')}</span><span class="cd-unit">${inp('hr', 'numeric', '—', 'maxlength="3"')}<i>bpm</i></span></label>
        <label><span class="field-l">${t('cdKcal')}</span><span class="cd-unit">${inp('kcal', 'numeric', '—', 'maxlength="4"')}<i>kcal</i></span></label>
      </div>
      ${cd.ep || cd.hrMax ? `<div class="cd-two">
        <label><span class="field-l">${t('cdHrMax')}</span><span class="cd-unit">${inp('hrMax', 'numeric', '—', 'maxlength="3"')}<i>bpm</i></span></label>
        ${cd.isTest && cd.sport === 'run' ? `<label><span class="field-l">${t('cdTestPace')}</span><span class="cd-unit">${inp('test', 'decimal', '8:15', 'maxlength="5"')}<i>/km</i></span></label>` : '<div></div>'}
      </div>${cd.isTest && cd.sport === 'run' ? `<p class="hint cd-test-hint">${t('cdTestHint')}</p>` : ''}` : ''}
      <div class="field-l">${t('cdFeel')}</div>
      <div class="cd-feel">${[1, 2, 3, 4, 5].map((n) => `<button class="${cd.feel === n ? 'on' : ''}" data-a="cdFeel" data-n="${n}"><b>${n}</b><small>${esc(feelText(n))}</small></button>`).join('')}</div>
      <label class="field"><span>${t('cdNote')}</span><textarea rows="3" data-in="cdF" data-f="note" maxlength="500" placeholder="${esc(t('cdNotePh'))}">${esc(cd.note)}</textarea></label>
    </div>
    <button class="btn btn-block primary" data-a="cdSave">${icon('check')}<span>${t('save')}</span></button>`;
}, { tab: 'home' });

IN.cdF = (el) => {
  if (!cd) return;
  cd[el.dataset.f] = el.value;
  if (['h', 'm', 's', 'dist'].includes(el.dataset.f)) {
    const p = document.getElementById('cd-pace');
    if (p) p.textContent = paceNow() || '—';
  }
};

A.cdSport = (el) => {
  if (!cd) return;
  const to = el.dataset.s;
  if (to === cd.sport) return;
  const d = num(cd.dist);
  // Afstand meenemen naar de andere eenheid (zwemmen in meters, de rest in km)
  if (d && (to === 'swim') !== (cd.sport === 'swim')) cd.dist = to === 'swim' ? String(Math.round(d * 1000)) : fmtNum(d / 1000);
  cd.sport = to;
  render();
};

A.cdFeel = (el) => {
  if (!cd) return;
  const n = +el.dataset.n;
  cd.feel = cd.feel === n ? 0 : n;
  document.querySelectorAll('.cd-feel button').forEach((b) => b.classList.toggle('on', +b.dataset.n === cd.feel));
};

A.cdSave = async () => {
  if (!cd) return;
  const dur = durMs();
  if (dur <= 0) { toast(t('cdNeedTime'), 'warn'); return; }
  const testPace = cd.test && cd.test.trim() ? parsePace(cd.test) : null;
  if (cd.test && cd.test.trim() && !testPace) { toast(t('cdTestBad'), 'warn'); return; }
  const today = dayKey(Date.now());
  const date = /^\d{4}-\d{2}-\d{2}$/.test(cd.date) ? (cd.date > today ? today : cd.date) : today;
  const [y, mo, da] = date.split('-').map(Number);
  const [hh, mi] = String(cd.time || '').split(':').map(Number);
  const end = new Date(y, mo - 1, da, isFinite(hh) ? hh : 18, isFinite(mi) ? mi : 0).getTime();
  const old = cd.id ? S.sessions.find((x) => x.id === cd.id) : null;
  const s = {
    ...(old || {}),
    id: cd.id || uid(),
    kind: 'cardio',
    sport: cd.sport,
    name: cd.name.trim() || sportName(cd.sport),
    gymId: null,
    templateId: null,
    start: end - dur,
    end,
    items: [],
    dist: distM() || null,
    hr: int(cd.hr),
    kcal: int(cd.kcal),
    feel: cd.feel || null,
    note: cd.note.trim(),
    goal: cd.goal || null,
  };
  if (cd.ep) s.ep = cd.ep;
  if (cd.ep || cd.hrMax) s.hrMax = int(cd.hrMax);
  if (testPace) s.testPace = testPace; else delete s.testPace;
  const isNew = !cd.id;
  const fromPlan = !!cd.ep && isNew;
  cd = null;
  cdFor = '';
  // Gewone cardio die past bij een open training uit je duurschema: vragen of hij erbij hoort
  if (isNew && !s.ep) {
    const m = openMatch(s.sport, s.start, Math.round((s.end - s.start) / 60000));
    if (m) {
      const yes = await choose({
        title: t('enLinkQ'),
        text: `${m.plan.title} · ${t('enWeekN', { n: m.sess.week.n })}: ${sportName(s.sport)} ${minsTxt(m.sess)} min${m.sess.title ? ' · ' + m.sess.title : ''}`,
        options: [{ label: t('enLinkYes'), value: true, primary: true }, { label: t('enLinkNo'), value: false }],
      });
      if (yes) s.ep = epKey(m.plan.id, m.sess.id);
    }
  }
  await putSession(s);
  toast(t('saved'), 'check');
  if (fromPlan) back('home');
  else if (isNew) go('session/' + s.id, true);
  else back('session/' + s.id);
};
