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
import { routeCard } from './routes.js';
import { canHide, isHidden, flipHide, HIDE_KEYS } from '../friends.js';
import { earnedFreeze } from '../logic.js';

// ---------- Weergave (historie, vrienden) ----------
export const feelText = (n) => (n >= 1 && n <= 5 ? t('feel_' + n) : '');

// Slotjes (1.32.0): wat je vrienden niet te zien krijgen. h = de eigen keuze van een training (s.hide).
// 'tempo' is het vakje tempo: ook weg als alleen de afstand verborgen is, want dan valt het niet uit te rekenen.
const hid = (h, k) => (k === 'tempo' ? isHidden(h, 'pace') || isHidden(h, 'dist') : isHidden(h, k));
const lockIc = (on) => icon(on ? 'lock' : 'unlock', 'xs');
const HIDE_NAME = { tempo: 'cdPace', dist: 'cdDist', hr: 'hideHr', kcal: 'cdKcal', pace: 'cdDuration' };
const lockAttrs = (on, k) => `data-k="${k}" aria-pressed="${on}" aria-label="${esc(t('hideAria', { what: t(HIDE_NAME[k]) }))}"`;
// Slotje om. Geeft de nieuwe keuze terug en de tekst voor de melding.
function flipLock(h, k, hasDist) {
  if (k === 'tempo' && !isHidden(h, 'pace') && isHidden(h, 'dist')) return { h, msg: t('hideTempoDist'), on: true };
  const key = k === 'tempo' ? 'pace' : k;
  const nh = flipHide(h, key);
  const on = isHidden(nh, key);
  let what = t(HIDE_NAME[key]);
  // Tempo en tijd gaan samen; het tempo gaat ook mee met de afstand
  if (key === 'pace' && hasDist && (on || !isHidden(nh, 'dist'))) what = t('hidePace');
  if (key === 'dist' && !isHidden(nh, 'pace')) what = t('hideDist');
  return { h: nh, msg: t(on ? 'hideNow' : 'hideNot', { what }), on };
}

// Korte regel met tijd · afstand · tempo. own = eigen training: een slotje bij wat vrienden niet zien.
// Bij een vriend staat er alleen wat de database meestuurt.
export function cardioStatsLine(s, own) {
  const sp = sportOf(s);
  const dur = cardioDur(s);
  const pace = paceText(sp, s.dist, dur);
  const lk = (k) => (own && canHide() && hid(s.hide, k) ? ' ' + icon('lock', 'xs cd-lk') : '');
  return `<div class="sess-stats">${dur || own ? `<span>${icon('clock', 'xs')} ${fmtClock(dur)}${lk('pace')}</span>` : ''}${s.dist ? `<span>${icon('route', 'xs')} ${esc(distText(sp, s.dist))}${lk('dist')}</span>` : ''}${pace ? `<span>${icon('gauge', 'xs')} ${esc(pace)}${lk('tempo')}</span>` : ''}${s.hr ? `<span>${icon('heart', 'xs')} ${s.hr}${lk('hr')}</span>` : ''}</div>`;
}
export const cardioTitle = (s) => `<span class="cd-badge s-${sportOf(s)}">${icon(sportOf(s), 'xs')}</span>${esc(s.name || sportName(sportOf(s)))}`;

// Vier tegels + details voor de detailpagina. own = eigen training: tik op een getal om het voor vrienden te
// verbergen. Bij een vriend blijft een vakje zonder getal weg: verborgen en niet ingevuld zien er zo gelijk uit.
// whole = de vriend deelt zijn hele route, met begin- en eindpunt (1.33.0).
export function cardioDetail(s, own, whole) {
  const sp = sportOf(s);
  const dur = cardioDur(s);
  const pace = paceParts(sp, s.dist, dur);
  const ep = epOf(s);
  const rows = [
    s.hrMax ? [icon('heart', 'sm'), t('cdHrMax'), `${s.hrMax} bpm`, 'hr'] : null,
    s.testPace ? [icon('gauge', 'sm'), t('cdTestPace'), `${fmtPace(s.testPace)} /km`, 'pace'] : null,
    s.kcal ? [icon('flame', 'sm'), t('cdKcal'), `${s.kcal} kcal`, 'kcal'] : null,
    s.feel ? [icon('star', 'sm'), t('cdFeel'), feelText(s.feel)] : null,
    ep ? [icon('route', 'sm'), ep.plan.title, `${t('enWeekN', { n: ep.sess.week.n })} · ${minsTxt(ep.sess)} min`, 'plan']
      : s.goal ? [icon('calendar', 'sm'), t('cdPlanned'), s.goal, 'plan'] : null,
  ].filter(Boolean);
  const fb = ep ? fbHTML(feedback({ st: 'done', s }, ep.sess, ep.plan)) : '';
  const locks = !!own && canHide();
  // Een getal met slotje is een knop; zonder (vriend, niet ingelogd, niets ingevuld) een gewoon vakje
  const box = (cls, k, inner) => {
    // Het geplande gaat vanzelf mee met tempo, tijd of afstand (daar staan die getallen in)
    if (locks && k === 'plan' && hid(s.hide, 'tempo')) return `<div class="${cls} lk on">${inner}${lockIc(true)}</div>`;
    if (!locks || !k || k === 'plan') return `<div class="${cls}">${inner}</div>`;
    const on = hid(s.hide, k);
    return `<button class="${cls} lk ${on ? 'on' : ''}" data-a="cdHide" data-id="${esc(s.id)}" ${lockAttrs(on, k)}>${inner}${lockIc(on)}</button>`;
  };
  const tiles = [
    ['pace', dur ? fmtClock(dur) : '', t('duration')],
    ['dist', s.dist ? distText(sp, s.dist) : '', t('cdDist')],
    ['tempo', pace ? pace.v : '', pace ? pace.u : paceLabel(sp)],
    ['hr', s.hr || '', t('cdHrShort')],
  ].filter(([, v]) => own || v);
  return `${fb ? `<div class="cd-fb">${fb}</div>` : ''}${tiles.length ? `<div class="stat-row four" style="grid-template-columns:repeat(${tiles.length},1fr)">
      ${tiles.map(([k, v, l]) => box('stat', v ? k : '', `<div class="stat-v">${esc(v || '—')}</div><div class="stat-l">${esc(l)}</div>`)).join('')}
    </div>` : ''}
    ${routeCard(s, own, whole)}
    ${rows.length ? `<div class="list-card cd-rows">${rows.map(([ic, l, v, k]) => box('list-row', k, `${ic}<span class="lr-main">${esc(l)}</span><span class="lr-val">${esc(v)}</span>`)).join('')}</div>` : ''}
    ${locks ? `<p class="hint cd-lk-hint">${t(HIDE_KEYS.some((k) => isHidden(s.hide, k)) ? 'hideHintOn' : 'hideHint')} <button class="link small" data-a="hideGo">${t('hideHintGo')}</button></p>` : ''}
    ${s.note ? `<div class="card cd-note">${icon('note', 'xs')} ${esc(s.note)}</div>` : ''}`;
}

// Tik op een getal bij je eigen training: verbergen voor vrienden, of weer laten zien
A.cdHide = (el) => {
  const s = S.sessions.find((x) => x.id === el.dataset.id);
  if (!s) return;
  const r = flipLock(s.hide, el.dataset.k, !!s.dist);
  if (r.h !== s.hide) {
    if (r.h) s.hide = r.h; else delete s.hide;
    putSession(s);
    render();
  }
  toast(r.msg, r.on ? 'lock' : 'unlock');
};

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
  return { id: null, sport: sp, name: (pl && pl.label) || '', goal: (pl && pl.label) || '', date: k, time: k === today ? hhmm(Date.now()) : '18:00', h: '', m: '', s: '', dist: '', hr: '', hrMax: '', test: '', kcal: '', feel: 0, note: '', ep: null, isTest: false, hide: null };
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
    isTest: !!(epOf(s) && epOf(s).sess.test) || !!s.testPace, hide: s.hide || null,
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
  // Kopje met een slotje erachter
  const locks = canHide();
  const lab = (txt, k) => `<span class="field-l">${esc(txt)}${locks ? `<button type="button" class="cd-lock ${hid(cd.hide, k) ? 'on' : ''}" data-a="cdLock" ${lockAttrs(hid(cd.hide, k), k)}>${lockIc(hid(cd.hide, k))}</button>` : ''}</span>`;
  return `${navBar({ title: cd.id ? t('cdEdit') : t('cdLog'), backTo: 'home' })}
    <div class="seg cd-sport">${SPORTS.map((sp) => `<button class="${cd.sport === sp ? 'on' : ''}" data-a="cdSport" data-s="${sp}">${icon(sp, 'sm')}<span>${esc(sportName(sp))}</span></button>`).join('')}</div>
    ${cd.goal ? `<div class="cd-goal">${icon('calendar', 'xs')} ${t('cdPlanned')}: <b>${esc(cd.goal)}</b></div>` : ''}
    <div class="card form-card cd-form">
      <label class="field"><span>${t('name')}</span><input data-in="cdF" data-f="name" value="${esc(cd.name)}" placeholder="${esc(sportName(cd.sport))}" maxlength="60" autocomplete="off"></label>
      <div class="field-row">
        <label class="field"><span>${t('cdDate')}</span><input type="date" data-in="cdF" data-f="date" value="${cd.date}" max="${dayKey(Date.now())}"></label>
        <label class="field"><span>${t('cdEndTime')}</span><input type="time" data-in="cdF" data-f="time" value="${cd.time}"></label>
      </div>
      ${lab(t('cdDuration'), 'pace')}
      <div class="cd-dur">
        <label>${inp('h', 'numeric', '0', 'maxlength="2"')}<span>${t('cdHours')}</span></label>
        <label>${inp('m', 'numeric', '0', 'maxlength="2"')}<span>min</span></label>
        <label>${inp('s', 'numeric', '0', 'maxlength="2"')}<span>s</span></label>
      </div>
      <div class="cd-two">
        <label>${lab(t('cdDist'), 'dist')}<span class="cd-unit">${inp('dist', 'decimal', cd.sport === 'swim' ? '1500' : cd.sport === 'bike' ? '40' : '8')}<i>${unit}</i></span></label>
        <div>${lab(paceLabel(cd.sport), 'tempo')}<div class="cd-pace" id="cd-pace">${esc(paceNow() || '—')}</div></div>
      </div>
      <div class="cd-two">
        <label>${lab(t('cdHr'), 'hr')}<span class="cd-unit">${inp('hr', 'numeric', '—', 'maxlength="3"')}<i>bpm</i></span></label>
        <label>${lab(t('cdKcal'), 'kcal')}<span class="cd-unit">${inp('kcal', 'numeric', '—', 'maxlength="4"')}<i>kcal</i></span></label>
      </div>
      ${cd.ep || cd.hrMax ? `<div class="cd-two">
        <label>${lab(t('cdHrMax'), 'hr')}<span class="cd-unit">${inp('hrMax', 'numeric', '—', 'maxlength="3"')}<i>bpm</i></span></label>
        ${cd.isTest && cd.sport === 'run' ? `<label>${lab(t('cdTestPace'), 'pace')}<span class="cd-unit">${inp('test', 'decimal', '8:15', 'maxlength="5"')}<i>/km</i></span></label>` : '<div></div>'}
      </div>${cd.isTest && cd.sport === 'run' ? `<p class="hint cd-test-hint">${t('cdTestHint')}</p>` : ''}` : ''}
      ${locks ? `<p class="hint cd-lk-hint">${icon('lock', 'xs')} ${t('hideFormHint')}</p>` : ''}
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

// Slotje in het formulier: alleen de slotjes bijwerken, zodat het toetsenbord open blijft
A.cdLock = (el) => {
  if (!cd) return;
  const r = flipLock(cd.hide, el.dataset.k, !!distM());
  cd.hide = r.h;
  document.querySelectorAll('.cd-lock').forEach((b) => {
    const on = hid(cd.hide, b.dataset.k);
    b.classList.toggle('on', on);
    b.setAttribute('aria-pressed', on);
    b.innerHTML = lockIc(on);
  });
  toast(r.msg, r.on ? 'lock' : 'unlock');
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
  if (cd.hide) s.hide = cd.hide; else delete s.hide;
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
  if (isNew && earnedFreeze(s.id)) toast(t('frzEarned'), 'snow');
  else toast(t('saved'), 'check');
  if (fromPlan) back('home');
  else if (isNew) go('session/' + s.id, true);
  else back('session/' + s.id);
};
