// Gedeelde schermonderdelen: navigatiebalk, gym-kiezer, oefening-kiezer, standen-editor.
import { S, persist } from '../store.js';
import { A, IN, render } from '../core.js';
import { t, SUGGEST } from '../i18n.js';
import { esc, icon, uid, fmtNum, parseNum, fmtRest, normName } from '../util.js';
import { exById, exName, nameOf, nameHas, gymName, getMeta, setMeta, invalidateEx, lastByExercise, musclesOf, SEC_DEFAULT, defEquip, exNote, setExNote, metaSt, stationName, cardioSum, cardioTxt } from '../logic.js';
import { exThumb } from '../visual.js';
import { MUSCLES, EQUIP } from '../library.js';
import { openSheet, closeSheet, sheetEl, actionSheet, promptText, toast } from '../ui.js';

// backTo: waarheen "Terug" gaat als er geen vorige pagina is (bijv. na herladen)
// Gymworkout met hartslag uit Garmin (1.24.0). gOnly = alleen uit Garmin, zonder oefeningen.
export const gOnly = (s) => !!s && s.kind !== 'cardio' && s.src === 'garmin' && !(s.items && s.items.length);
export const hrSpans = (s) => `${s.hr ? `<span>${icon('heart', 'xs')} ${s.hr}</span>` : ''}${s.kcal ? `<span>${icon('flame', 'xs')} ${s.kcal} kcal</span>` : ''}`;
// Regel onder de tegels van een gymworkout: gemiddelde en max hartslag, kcal, bron
export function hrLine(s) {
  if (!s || !(s.hr || s.kcal) || gOnly(s)) return '';
  const bits = [s.hr ? `${icon('heart', 'xs')} ${t('gHrAvg', { n: s.hr })}${s.hrMax ? ' · ' + t('gHrMax', { n: s.hrMax }) : ''}` : '', s.kcal ? `${icon('flame', 'xs')} ${s.kcal} kcal` : ''].filter(Boolean);
  return `<div class="g-hrline">${bits.map((b) => `<span>${b}</span>`).join('')}${s.garminId ? `<span class="muted">${icon('watch', 'xs')} Garmin</span>` : ''}</div>`;
}
// Cardio in een gymworkout (1.35.0): tijd en afstand van alle blokken samen. bare: alleen het stukje voor een kaart.
export function cardioLine(s, bare) {
  const v = cardioTxt(cardioSum(s && s.items));
  if (!v) return '';
  return bare ? `<span>${icon('run', 'xs')} ${esc(v)}</span>` : `<div class="g-hrline"><span>${icon('run', 'xs')} ${t('m_cardio')}: ${esc(v)}</span></div>`;
}
// "3 sets", of bij cardio "2 blokken"
export const nSetsTxt = (n, cardio) => (!cardio ? t('nSets', { n }) : n === 1 ? t('oneBlock') : t('nBlocks', { n }));

// Tegels voor een workout die alleen uit Garmin komt
export function gOnlyTiles(s, dur) {
  return `<div class="stat-row four">
      <div class="stat"><div class="stat-v">${esc(dur)}</div><div class="stat-l">${t('duration')}</div></div>
      <div class="stat"><div class="stat-v">${s.hr || '—'}</div><div class="stat-l">${t('gHrAvgL')}</div></div>
      <div class="stat"><div class="stat-v">${s.hrMax || '—'}</div><div class="stat-l">${t('gHrMaxL')}</div></div>
      <div class="stat"><div class="stat-v">${s.kcal || '—'}</div><div class="stat-l">kcal</div></div>
    </div>`;
}

export function navBar({ title, right = '', back = true, backTo = '' }) {
  return `<div class="nav"><div class="nav-l">${back ? `<button class="nav-back" data-a="back"${backTo ? ` data-to="${esc(backTo)}"` : ''}>${icon('chevL')}<span>${t('back')}</span></button>` : ''}</div><div class="nav-title">${esc(title)}</div><div class="nav-r">${right}</div></div>`;
}

export const notFound = () => `${navBar({ title: '' })}<p class="muted center pad">${t('notFound')}</p>`;
export const muscleLabel = (m) => t('m_' + (m || 'other'));
export const equipLabel = (e) => t('eq_' + (e || 'other'));

export const stationChip = (name) => (name ? `<span class="chip station-chip on">${icon('cable', 'xs')} ${esc(name)}</span>` : '');
// Gekozen materiaal van een gelogde oefening (alleen als dat expliciet is gekozen)
export const equipChip = (it) => (it && it.equip ? `<span class="chip equip-chip on">${icon('dumbbell', 'xs')} ${esc(equipLabel(it.equip))}</span>` : '');
// Oefeningnaam met materiaal erachter, bijv. "Rear Delt Fly · Kabel"
export const withEquip = (name, it) => (it && it.equip ? `${name} · ${equipLabel(it.equip)}` : name);

// Materiaal kiezen (standaard van de oefening staat bovenaan)
export async function pickEquip(exId, current) {
  const def = defEquip(exId);
  const cur = current || def;
  const order = [def, ...EQUIP.filter((e) => e !== def)];
  const v = await actionSheet({
    title: t('equipPick'),
    sub: exName(exId),
    options: order.map((e) => ({ label: equipLabel(e) + (e === def ? ` (${t('equipDefault')})` : ''), value: e, icon: e === 'cable' ? 'cable' : 'dumbbell', checked: e === cur })),
  });
  return v || null;
}

export function metaChips(meta, extra = '') {
  if (!meta) return extra ? `<div class="ex-chips">${extra}</div>` : '';
  const f = (meta.fields || []).filter((x) => x.label || x.value);
  const chips = f.map((x) => `<span class="chip">${esc(x.label)} <b>${esc(x.value)}</b></span>`).join('');
  const note = meta.note ? `<span class="chip note">${icon('note', 'xs')} ${esc(meta.note)}</span>` : '';
  if (!chips && !note && !extra) return '';
  return `<div class="ex-chips">${chips}${note}${extra}</div>`;
}

// ---------- Gym kiezen ----------
export async function pickGym({ current, includeAll = false, title } = {}) {
  const options = [];
  if (includeAll) options.push({ label: t('allGyms'), value: 'all', icon: 'globe', checked: current === 'all' || current == null });
  S.gyms.forEach((g) => options.push({ label: g.name, value: g.id, icon: 'pin', checked: current === g.id }));
  options.push({ label: t('addGym'), value: '__add', icon: 'plus' });
  const v = await actionSheet({ title: title || t('chooseGym'), options });
  if (v === '__add') {
    const name = await promptText({ title: t('addGym'), placeholder: t('gymNamePh') });
    if (!name) return null;
    const g = { id: uid(), name };
    S.gyms.push(g);
    await persist('gyms');
    return g.id;
  }
  return v;
}

// ---------- Rusttijd kiezen ----------
export async function pickRest(current, title) {
  const opts = [30, 45, 60, 75, 90, 120, 150, 180, 240, 300];
  return actionSheet({ title: title || t('restTime'), options: opts.map((s) => ({ label: fmtRest(s), value: s, checked: s === current })) });
}

// Tijd kiezen met twee draaiwieltjes: minuten (0–60) en seconden (per 5). Geeft seconden terug, of null.
const WH = 40; // hoogte van één regel (px), gelijk aan .wh-item in de css
export function pickMinSec({ title, sub, value = 60, min = 10, max = 3600 }) {
  const mins = Array.from({ length: Math.floor(max / 60) + 1 }, (_, i) => i);
  const secs = Array.from({ length: 12 }, (_, i) => i * 5);
  const v0 = Math.min(max, Math.max(min, Math.round(value / 5) * 5));
  const col = (key, list, fmt) => `<div class="wheel" data-wheel="${key}" tabindex="0">${list.map((x) => `<div class="wh-item" data-v="${x}">${fmt(x)}</div>`).join('')}</div>`;
  return new Promise((res) => {
    const html = `<div class="as-title">${esc(title)}${sub ? `<small>${esc(sub)}</small>` : ''}</div>
      <div class="wheels"><div class="wheel-band"></div>
        ${col('m', mins, (x) => x)}<span class="wheel-unit">min</span>
        ${col('s', secs, (x) => String(x).padStart(2, '0'))}<span class="wheel-unit">sec</span>
      </div>
      <div class="wheel-val" data-wheel-val></div>
      <div class="pick-btns"><button class="btn secondary" data-a="closeSheet">${t('cancel')}</button><button class="btn primary" data-a="minSecDone">${t('done')}</button></div>`;
    const wrap = openSheet(html, { cls: 'as minsec', onClose: (v) => res(typeof v === 'number' ? v : null) });
    const wm = wrap.querySelector('[data-wheel="m"]');
    const ws = wrap.querySelector('[data-wheel="s"]');
    const out = wrap.querySelector('[data-wheel-val]');
    const idx = (el, n) => Math.max(0, Math.min(n - 1, Math.round(el.scrollTop / WH)));
    const read = () => {
      const v = mins[idx(wm, mins.length)] * 60 + secs[idx(ws, secs.length)];
      return Math.min(max, Math.max(min, v));
    };
    const mark = () => {
      [[wm, mins.length], [ws, secs.length]].forEach(([el, n]) => {
        const i = idx(el, n);
        el.querySelectorAll('.wh-item').forEach((it, j) => it.classList.toggle('sel', i === j));
      });
      const v = read();
      out.textContent = fmtRest(v);
    };
    [wm, ws].forEach((el) => {
      el.addEventListener('scroll', mark, { passive: true });
      // Tik op een regel = die kiezen
      el.addEventListener('click', (e) => {
        const it = e.target.closest('.wh-item');
        if (it) el.scrollTo({ top: [...el.children].indexOf(it) * WH, behavior: 'smooth' });
      });
      // Pijltjestoetsen (zonder touchscreen)
      el.addEventListener('keydown', (e) => {
        if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
        e.preventDefault();
        el.scrollTo({ top: el.scrollTop + (e.key === 'ArrowDown' ? WH : -WH), behavior: 'smooth' });
      });
    });
    requestAnimationFrame(() => {
      wm.scrollTop = Math.floor(v0 / 60) * WH;
      ws.scrollTop = ((v0 % 60) / 5) * WH;
      mark();
    });
    pickMinSec.read = read;
  });
}
A.minSecDone = () => closeSheet(pickMinSec.read ? pickMinSec.read() : null);

// ---------- Oefening kiezen ----------
let pk = null;

export function openPicker({ multi = false, title, onPick }) {
  pk = { multi, onPick, q: '', muscle: null, sel: [] };
  openSheet(`<div class="pk-head"><button class="link" data-a="closeSheet">${t('cancel')}</button><b>${esc(title || t('chooseExercise'))}</b><button class="link strong" data-a="pkNew">${icon('plus', 'sm')} ${t('new')}</button></div>
    <div class="search"><span>${icon('search')}</span><input class="pk-search" data-in="pkSearch" placeholder="${t('searchEx')}" autocomplete="off" autocorrect="off" spellcheck="false"></div>
    <div class="chips-scroll pk-muscles"></div>
    <div class="pk-list"></div>
    ${multi ? `<div class="pk-foot"><button class="btn primary btn-block" data-a="pkDone" disabled>${t('add')}</button></div>` : ''}`,
  { full: true, cls: 'picker', onClose: () => { pk = null; } });
  renderPicker();
}

function renderPicker() {
  const el = sheetEl();
  if (!el || !pk) return;
  const q = normName(pk.q);
  const last = lastByExercise();
  let list = S.exercises.filter((e) => (!pk.muscle || e.muscle === pk.muscle) && (!q || nameHas(e, q)));
  list.sort((a, b) => nameOf(a).localeCompare(nameOf(b)));
  const row = (e) => {
    const sel = pk.sel.includes(e.id);
    return `<button class="pk-row ${sel ? 'sel' : ''}" data-a="pkPick" data-id="${e.id}">${exThumb(e.id, S.settings.gymId, 'sm')}<div class="pk-txt"><div class="pk-name">${esc(nameOf(e))}</div><div class="pk-sub">${muscleLabel(e.muscle)} · ${equipLabel(e.equip)}${last.has(e.id) ? ` · <span class="accent-text">${t('used')}</span>` : ''}</div></div>${sel ? `<span class="pk-check">${icon('check')}</span>` : ''}</button>`;
  };
  let html = '';
  if (!q && !pk.muscle) {
    const recent = [];
    for (const [id] of last) { if (exById(id)) recent.push(exById(id)); if (recent.length >= 10) break; }
    if (recent.length) html += `<div class="pk-sec">${t('recent')}</div>${recent.map(row).join('')}`;
    html += `<div class="pk-sec">${t('allExercises')}</div>`;
  }
  html += list.length ? list.map(row).join('') : `<div class="pk-empty"><p class="muted">${t('noExFound')}</p><button class="btn secondary" data-a="pkNew">${icon('plus', 'sm')} ${t('createEx', { name: esc(pk.q) })}</button></div>`;
  el.querySelector('.pk-list').innerHTML = html;
  el.querySelector('.pk-muscles').innerHTML = ['all', ...MUSCLES].map((m) => `<button class="fchip ${(m === 'all' && !pk.muscle) || m === pk.muscle ? 'on' : ''}" data-a="pkMuscle" data-m="${m}">${m === 'all' ? t('all') : muscleLabel(m)}</button>`).join('');
  const done = el.querySelector('[data-a="pkDone"]');
  if (done) { done.disabled = !pk.sel.length; done.textContent = pk.sel.length ? t('addN', { n: pk.sel.length }) : t('add'); }
}

IN.pkSearch = (el) => { if (!pk) return; pk.q = el.value; renderPicker(); };
A.pkMuscle = (el) => { pk.muscle = el.dataset.m === 'all' ? null : el.dataset.m; renderPicker(); };
A.pkPick = (el) => {
  const id = el.dataset.id;
  if (!pk.multi) { const cb = pk.onPick; closeSheet(); cb([id]); return; }
  pk.sel = pk.sel.includes(id) ? pk.sel.filter((x) => x !== id) : [...pk.sel, id];
  renderPicker();
};
A.pkDone = () => { const cb = pk.onPick; const sel = pk.sel.slice(); closeSheet(); cb(sel); };
A.pkNew = () => openExerciseForm({
  name: pk ? pk.q : '',
  onSave: (ex) => {
    if (!pk) return;
    if (pk.multi) { pk.sel.push(ex.id); renderPicker(); } else { const cb = pk.onPick; closeSheet(); cb([ex.id]); }
  },
});

// ---------- Oefening maken / bewerken ----------
let exf = null;
export function openExerciseForm({ ex, name = '', onSave }) {
  exf = { ex, muscle: ex ? ex.muscle : null, equip: ex ? ex.equip : null, sec: ex ? [...musclesOf(ex).sec] : [], secTouched: false, onSave };
  openSheet(`<h3 class="sheet-title">${ex ? t('editExercise') : t('newExercise')}</h3>
    <label class="field"><span>${t('name')}</span><input id="exf-name" value="${esc(ex ? nameOf(ex) : name)}" placeholder="${t('exNamePh')}" autocomplete="off"></label>
    <div class="field"><span>${t('muscle')}</span><div class="chip-wrap" data-group="muscle">${MUSCLES.map((m) => `<button class="fchip ${exf.muscle === m ? 'on' : ''}" data-a="exfPick" data-k="muscle" data-v="${m}">${muscleLabel(m)}</button>`).join('')}</div></div>
    <div class="field" ${exf.muscle === 'cardio' ? 'hidden' : ''}><span>${t('secMuscles')}</span><div class="chip-wrap exf-sec">${secChips()}</div></div>
    <div class="field"><span>${t('equipment')}</span><div class="chip-wrap" data-group="equip">${EQUIP.map((m) => `<button class="fchip ${exf.equip === m ? 'on' : ''}" data-a="exfPick" data-k="equip" data-v="${m}">${equipLabel(m)}</button>`).join('')}</div></div>
    <button class="btn primary btn-block" data-a="exfSave">${t('save')}</button>`, { cls: 'form-sheet', onClose: () => { exf = null; } });
  if (!ex) sheetEl().querySelector('#exf-name').focus();
}
function secChips() {
  return MUSCLES.filter((m) => m !== 'other' && m !== 'cardio' && m !== exf.muscle).map((m) => `<button class="fchip ${exf.sec.includes(m) ? 'on' : ''}" data-a="exfSec" data-v="${m}">${muscleLabel(m)}</button>`).join('');
}
A.exfPick = (el) => {
  exf[el.dataset.k] = el.dataset.v;
  el.parentElement.querySelectorAll('.fchip').forEach((b) => b.classList.toggle('on', b === el));
  if (el.dataset.k === 'muscle') {
    if (!exf.secTouched && !exf.ex) exf.sec = [...(SEC_DEFAULT[exf.muscle] || [])];
    exf.sec = exf.sec.filter((m) => m !== exf.muscle);
    sheetEl().querySelector('.exf-sec').innerHTML = secChips();
    sheetEl().querySelector('.exf-sec').parentElement.hidden = exf.muscle === 'cardio';
  }
};
A.exfSec = (el) => {
  const m = el.dataset.v;
  exf.secTouched = true;
  exf.sec = exf.sec.includes(m) ? exf.sec.filter((x) => x !== m) : [...exf.sec, m];
  el.classList.toggle('on', exf.sec.includes(m));
};
A.exfSave = () => {
  let name = sheetEl().querySelector('#exf-name').value.trim();
  if (!name) { toast(t('nameRequired')); return; }
  let ex = exf.ex;
  if (ex && name === nameOf(ex)) name = ex.name; // niet hernoemd: de vertaling blijft werken
  const fields = { name, muscle: exf.muscle || 'other', equip: exf.equip || 'other', sec: exf.sec.filter((m) => m !== (exf.muscle || 'other')) };
  if (ex) Object.assign(ex, fields);
  else { ex = { id: uid(), ...fields, custom: true }; S.exercises.push(ex); }
  invalidateEx();
  persist('exercises');
  const cb = exf.onSave;
  closeSheet();
  if (cb) cb(ex);
};

// ---------- Standen van het apparaat (per oefening per gym, per materiaal en per kabelstation) ----------
// Op een kabelstation horen de standen, het extra gewicht en de stap bij dat station; de notitie bij de oefening.
let mf = null;
export function openMetaEditor(exId, gymId, onDone, equip, station) {
  station = metaSt(exId, equip, station);
  const m = getMeta(exId, gymId, equip, station);
  mf = { exId, gymId, equip, station, onDone, fields: m.fields.length ? m.fields.map((f) => ({ ...f })) : [] };
  const eqTxt = equip && equip !== defEquip(exId) ? ' · ' + equipLabel(equip) : '';
  const stTxt = station ? ' · ' + t('stationN', { name: stationName(gymId, station) }) : '';
  openSheet(`<h3 class="sheet-title">${t('machineSettings')}</h3>
    <p class="sheet-sub">${esc(exName(exId) + eqTxt)} · ${esc((gymName(gymId) || t('noGym')) + stTxt)}</p>
    ${station ? `<p class="hint mf-st">${icon('cable', 'xs')} ${t('stationSettingsHint')}</p>` : ''}
    <div class="mf-fields"></div>
    <div class="chip-wrap mf-sug">${(SUGGEST[S.settings.lang] || SUGGEST.nl).map((s) => `<button class="fchip" data-a="mfAdd" data-l="${esc(s)}">+ ${esc(s)}</button>`).join('')}<button class="fchip" data-a="mfAdd" data-l="">+ ${t('otherField')}</button></div>
    <label class="field"><span>${t('machineNote')}</span><textarea id="mf-note" rows="2" placeholder="${t('machineNotePh')}">${esc(exNote(exId, gymId, equip || defEquip(exId)))}</textarea></label>
    <div class="field-row">
      <label class="field"><span>${t('plusWeight')}</span><input id="mf-plus" inputmode="decimal" value="${fmtNum(m.plusKg)}" placeholder="${t('plusWeightPh')}"></label>
      <label class="field"><span>${t('stepKg')}</span><input id="mf-step" inputmode="decimal" value="${fmtNum(m.step)}" placeholder="${fmtNum(S.settings.step)}"></label>
    </div>
    <p class="hint">${t('plusHint')}</p>
    <button class="btn primary btn-block" data-a="mfSave">${t('save')}</button>`, { cls: 'form-sheet', onClose: () => { mf = null; } });
  renderMf();
}
function readMf() {
  const el = sheetEl();
  if (!el || !mf) return;
  el.querySelectorAll('.mf-row').forEach((r, i) => {
    mf.fields[i] = { label: r.querySelector('.mf-label').value.trim(), value: r.querySelector('.mf-val').value.trim() };
  });
}
function renderMf(focusLast) {
  const el = sheetEl();
  el.querySelector('.mf-fields').innerHTML = mf.fields.length
    ? mf.fields.map((f, i) => `<div class="mf-row"><input class="mf-label" value="${esc(f.label)}" placeholder="${t('fieldName')}" autocomplete="off"><input class="mf-val" value="${esc(f.value)}" placeholder="${t('value')}" autocomplete="off"><button class="icon-btn" data-a="mfDel" data-i="${i}" aria-label="${t('delete')}">${icon('x')}</button></div>`).join('')
    : `<p class="muted small">${t('noFieldsYet')}</p>`;
  if (focusLast) {
    const rows = el.querySelectorAll('.mf-row');
    const last = rows[rows.length - 1];
    if (last) (last.querySelector('.mf-label').value ? last.querySelector('.mf-val') : last.querySelector('.mf-label')).focus();
  }
}
A.mfAdd = (el) => { readMf(); mf.fields.push({ label: el.dataset.l, value: '' }); renderMf(true); };
A.mfDel = (el) => { readMf(); mf.fields.splice(+el.dataset.i, 1); renderMf(); };
A.mfSave = () => {
  readMf();
  const el = sheetEl();
  const note = el.querySelector('#mf-note').value.trim();
  const m = {
    fields: mf.fields.filter((f) => f.label || f.value),
    plusKg: parseNum(el.querySelector('#mf-plus').value),
    step: parseNum(el.querySelector('#mf-step').value),
  };
  if (mf.station) {
    // Standen naar het kabelstation, de notitie naar de oefening
    setMeta(mf.exId, mf.gymId, m, mf.equip, mf.station);
    if (note !== exNote(mf.exId, mf.gymId, mf.equip || defEquip(mf.exId))) setExNote(mf.exId, mf.gymId, mf.equip, note);
  } else setMeta(mf.exId, mf.gymId, { ...m, note, noteSet: true }, mf.equip);
  const cb = mf.onDone;
  closeSheet();
  if (cb) cb(); else render();
};
