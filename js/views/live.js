// Samen trainen op telefoon en horloge: balk "Push loopt op je horloge", het knopje in de workout en de vragen (1.31.0).
// De techniek staat in ../live.js.
import { S, persist } from '../store.js';
import { A, go, route, drawBar, setOfferBar } from '../core.js';
import { t } from '../i18n.js';
import { esc, icon } from '../util.js';
import { choose, toast } from '../ui.js';
import { syncTimers } from '../push.js';
import * as L from '../live.js';
import * as W from '../watch.js';
import { runWatch } from './watch.js';
import { showRemote, remoteDone, setLiveChip, setAfterFinish, finishRemote, discardActive, addCardio } from './workout.js';

const sets = (n) => (n === 1 ? t('gwSet1') : t('nSets', { n }));
const nameOf = (h) => (h && (h.f || h.n)) || t('emptyWorkoutName');

// ---------- Balk op alle tabs ----------
let joining = false;
setOfferBar(() => {
  const o = L.liveOffer();
  if (!o) return '';
  return `<button class="active-bar lv-bar" data-a="lvJoin">${icon('watch')}<span class="ab-name">${esc(t(o.w.b === 'p' ? 'lvBarP' : 'lvBarW', { name: nameOf(o.w) }))}</span><b>${t('lvJoin')}</b></button>`;
});

A.lvJoin = async () => {
  if (joining) return;
  joining = true;
  try {
    const got = await L.joinLive();
    if (got) {
      got.res.done.forEach(({ it, s }) => remoteDone(it, s, got.w)); // records nalopen
      addCardio(got.w);
      await persist('active');
      syncTimers(true);
      go('workout');
    } else {
      drawBar();
      if (S.active) go('workout'); else toast(t('lvOver'));
    }
  } catch (e) {
    toast(t(e && e.code === 'offline' ? 'errOffline' : 'lvErr'), 'warn');
  }
  joining = false;
};

// ---------- Knopje in de workout ----------
function chip() {
  const i = L.liveInfo();
  if (!i || !i.met) return '';
  const on = i.online && i.present;
  return `<button class="gym-chip small lv-chip ${on ? 'on' : ''}" data-a="lvInfo">${icon(i.online ? 'watch' : 'warn')}<span>${t(!i.online ? 'lvOff' : on ? 'lvOn' : 'lvAway')}</span></button>`;
}
setLiveChip(() => (W.watchOn() ? `<span data-live>${chip()}</span>` : ''));

A.lvInfo = async () => {
  const i = L.liveInfo();
  if (!i) return;
  const w = S.active;
  const c = await choose({
    title: t('lvInfo'),
    text: t(!i.online ? 'lvInfoOff' : i.present ? 'lvInfoOn' : 'lvInfoAway'),
    options: [{ label: t('lvLeave'), value: 'leave' }, { label: t('ok'), value: null, primary: true }],
  });
  if (c !== 'leave' || S.active !== w) return;
  await L.leaveLive(w);
  toast(t('lvLeft'));
};

// ---------- Wat er van het horloge komt ----------
function changed(res, w, { joined = false, fresh = false } = {}) {
  if (fresh) { addCardio(w); res.order = true; persist('active'); }
  const prs = res.done.map(({ it, s }) => remoteDone(it, s, w)).filter(Boolean);
  showRemote({ items: [...res.items], order: res.order, rest: res.rest, head: res.head });
  if (route.name !== 'workout' && (res.rest || res.head)) drawBar();
  if (res.done.length || res.rest) syncTimers();
  if (joined) toast(t('lvJoined'), 'watch');
  else if (prs.length) toast(prs[prs.length - 1], 'trophy');
  else if (res.done.length > 1) toast(t('lvGotN', { n: sets(res.done.length) }), 'watch');
}

// Op het horloge loopt een andere workout dan je hier net startte
const other = (h, w) => choose({
  title: t('lvOtherQ', { name: nameOf(h) }),
  text: t('lvOtherText', { own: w.name }),
  options: [
    { label: t('lvOtherJoin', { name: nameOf(h) }), value: 'join', primary: true },
    { label: t('lvOtherOwn', { name: w.name }), value: null },
  ],
});

// Op het horloge afgerond of weggegooid
let ending = false;
async function ended(w, { gone, by }) {
  if (ending) return;
  ending = true;
  try {
    if (gone) {
      const c = await choose({
        title: t('lvGoneQ'),
        text: t('lvGoneText', { name: w.name }),
        options: [{ label: t('discardWorkout'), value: 'drop', danger: true }, { label: t('lvKeep'), value: null, primary: true }],
      });
      if (S.active !== w) return;
      await L.leaveLive(w);
      if (c === 'drop') discardActive();
      return;
    }
    const box = by === 'w' ? await W.packFor(w.id) : null; // geen internet: de volgende ronde opnieuw
    if (S.active !== w) return;
    const p = box && box.p;
    const have = S.sessions.find((x) => x.id === w.id); // al binnen via een ander toestel
    const end = p && p.b > 0 ? p.b * 1000 : Date.now();
    const known = new Set(p ? p.x.flatMap((x) => (x.q || []).map((q) => q[4])) : []);
    const extra = p ? w.items.flatMap((it) => it.sets).filter((s) => s.done && s.doneAt > end + 2000 && !known.has(s.id)).length : 0;
    if (extra) {
      const c = await choose({
        title: t('lvDoneQ'),
        text: t('lvDoneText', { n: sets(extra), name: w.name }),
        options: [{ label: t('lvKeep'), value: null }, { label: t('lvDoneOk'), value: 'done', primary: true }],
      });
      if (S.active !== w) return;
      if (c !== 'done') { await L.leaveLive(w); return; } // het pakketje blijft liggen tot je hier ook klaar bent
    }
    if (p) W.packInto(w, p);
    w.lv.off = 1;
    const hr = p ? W.packHr(p) : have ? { hr: have.hr, hrMax: have.hrMax, kcal: have.kcal } : {};
    W.rememberDone(w);
    const s = await finishRemote(w, { end: extra ? Date.now() : end, ...hr });
    if (box) await W.packDone(box.id).catch(() => {}); // lukt het niet: de volgende keer staat hij er al in
    if (s) toast(t('lvDone', { name: s.name }), 'watch');
  } finally {
    ending = false;
  }
}

// Hier afgerond: het horloge stuurt zijn opname met hartslag een paar tellen later
function afterFinish(w) {
  if (!w.lv || !w.lv.m) return;
  W.rememberDone(w);
  if (!w.lv.met) return;
  let left = [6, 9, 15, 30, 60];
  const look = async () => {
    const got = await runWatch({ now: true });
    left = left.slice(1);
    if (!got.some((x) => x.session && x.session.id === w.id) && left.length && !S.active) setTimeout(look, left[0] * 1000);
  };
  setTimeout(look, left[0] * 1000);
}

export function initLive() {
  setAfterFinish(afterFinish);
  L.bindLive({
    offer: drawBar,
    changed,
    other,
    ended,
    state: () => document.querySelectorAll('[data-live]').forEach((e) => { e.innerHTML = chip(); }),
  });
  L.initLive();
}
