// Reacties onder workouts, samen trainen en "naast elkaar".
// Gedeeld door je eigen historie (history.js) en workouts van vrienden (friends.js).
import { S } from '../store.js';
import { A, IN, registerView, render, go, route } from '../core.js';
import { t } from '../i18n.js';
import { esc, icon, fmtSet, fmtNum, fmtBig, fmtDurShort, fmtTime, relDay, normName } from '../util.js';
import { exName, exById, nameOf, setLabel, isWork, cardioSum } from '../logic.js';
import { navBar } from './shared.js';
import { actionSheet, confirmDialog, choose, toast, openSheet, closeSheet } from '../ui.js';
import * as cloud from '../cloud.js';
import * as fr from '../friends.js';
import './legal.js'; // A.rulesShow

const MAX = 500;

// Niet opnieuw tekenen terwijl iemand aan het typen is (anders verdwijnt het toetsenbord)
const typing = () => { const el = document.activeElement; return !!(el && el.matches && el.matches('input, textarea')); };
const rerender = (names) => () => { if (names.includes(route.name) && !typing()) render(); };

// ---------- Emoji-reacties (1.25.0) ----------
// Lang indrukken: data-lp="actie" op een knop voert A[actie] uit (zonder dat de gewone tik daarna ook nog gebeurt)
let lpTimer = null;
let lpAt = null;
let lpFired = 0;
const lpCancel = () => { clearTimeout(lpTimer); lpTimer = null; };
document.addEventListener('pointerdown', (e) => {
  const el = e.target.closest && e.target.closest('[data-lp]');
  if (!el || el.disabled) return;
  lpAt = { x: e.clientX, y: e.clientY };
  lpCancel();
  lpTimer = setTimeout(() => {
    lpTimer = null;
    lpFired = Date.now();
    if (navigator.vibrate) navigator.vibrate(10);
    const fn = A[el.dataset.lp];
    if (fn) fn(el);
  }, 450);
});
document.addEventListener('pointerup', lpCancel);
document.addEventListener('pointercancel', lpCancel);
document.addEventListener('pointermove', (e) => { if (lpTimer && lpAt && Math.hypot(e.clientX - lpAt.x, e.clientY - lpAt.y) > 10) lpCancel(); });
document.addEventListener('click', (e) => {
  if (lpFired && Date.now() - lpFired < 900) { lpFired = 0; e.preventDefault(); e.stopPropagation(); }
}, true);
document.addEventListener('contextmenu', (e) => { if (e.target.closest && e.target.closest('[data-lp]')) e.preventDefault(); });

// De emoji's die het vaakst gegeven zijn (alleen 👍 = het duimpje-icoon)
export function reactIcons(map, max = 3) {
  const tops = fr.topReacts(map).slice(0, max);
  if (!tops.length || (tops.length === 1 && tops[0] === fr.DEF_REACT)) return icon('thumb', 'xs');
  return `<span class="re-tops">${tops.join('')}</span>`;
}
// Kiezen uit de emoji's. cur = jouw huidige emoji (nog eens tikken = weghalen). onPick(emoji)
let pickCb = null;
export function reactPicker(cur, onPick) {
  pickCb = onPick;
  openSheet(`<div class="as-title">${t('reactPick')}<small>${t(cur ? 'reactPickSubOn' : 'reactPickSub')}</small></div>
    <div class="re-pick">${fr.REACTS.map((e) => `<button class="${e === cur ? 'on' : ''}" data-a="reactSet" data-e="${e}" aria-pressed="${e === cur}">${e}</button>`).join('')}</div>`, { cls: 're-sheet' });
}
A.reactSet = (el) => {
  const cb = pickCb;
  pickCb = null;
  closeSheet();
  if (cb) cb(el.dataset.e);
};

export function avatarFor(id, name, cls = '') {
  let h = 0;
  for (const ch of String(id)) h = (h * 31 + ch.charCodeAt(0)) % 360;
  const n = String(name || fr.nameOf(id) || '?');
  return `<span class="avatar ${cls}" style="background:hsl(${h},55%,42%)">${esc((n[0] || '?').toUpperCase())}</span>`;
}

export function ago(ts) {
  const d = Date.now() - ts;
  if (d < 60000) return t('agoNow');
  if (d < 3600000) return t('agoMin', { n: Math.floor(d / 60000) });
  if (d < 86400000) return t('agoHour', { n: Math.floor(d / 3600000) });
  return relDay(ts);
}

function errMsg(e) {
  const c = e && e.code;
  if (c === 'offline') return t('commentOffline');
  if (c === '54000') return t('commentTooFast');
  if (c === '42501') return t('commentNoAccess');
  if (c === '22023') return t('commentTooLong');
  return cloud.errorText(e);
}

// "Anna", "Anna en Bram", "Anna, Bram en nog 2"
function namesText(names) {
  if (names.length <= 1) return names[0] || '';
  if (names.length === 2) return t('kudosTwo', { a: names[0], b: names[1] });
  return t('kudosAndOthers', { names: names.slice(0, 2).join(', '), n: names.length - 2 });
}
const partnerName = (p) => (p.user_id === cloud.myId() ? t('youLower') : p.name || fr.nameOf(p.user_id));

// ---------- Kaarten: aantal reacties + "samen met" ----------
export function commentCount(owner, sid) {
  const so = fr.socialOf(owner, sid);
  return so ? so.comments : 0;
}
export function togetherLine(owner, sid) {
  const so = fr.socialOf(owner, sid);
  if (!so || !so.partners.length) return '';
  return `<div class="tog-line">${icon('users', 'xs')} ${esc(t('togetherWith', { names: namesText(so.partners.map(partnerName)) }))}</div>`;
}

// ---------- Reacties ----------
let draft = { key: null, text: '', parent: null, parentName: '', editId: null };
function draftFor(owner, sid) {
  const key = owner + '/' + sid;
  if (draft.key !== key) draft = { key, text: '', parent: null, parentName: '', editId: null };
  return draft;
}
let sending = false;

function cmtHTML(owner, sid, c, topAuthor) {
  const me = cloud.myId();
  const mine = c.author === me;
  const name = mine ? t('you') : c.name || '?';
  const at = Date.parse(c.created_at);
  const to = c.parent_id && c.reply_to && c.reply_to !== topAuthor && c.reply_name
    ? `<span class="cmt-to">@${esc(c.reply_to === me ? t('you') : c.reply_name)}</span> ` : '';
  const ds = `data-o="${owner}" data-s="${esc(sid)}" data-id="${c.id}"`;
  return `<div class="cmt ${c.parent_id ? 'reply' : ''}" id="cmt-${c.id}">
    ${avatarFor(c.author, c.name, 'sm')}
    <div class="cmt-main">
      <div class="cmt-head"><b>${esc(name)}</b><span class="muted small">${esc(ago(at))}${c.edited_at ? ' · ' + t('commentEdited') : ''}</span></div>
      <div class="cmt-body">${to}${esc(c.body)}</div>
      <div class="cmt-acts">
        <button class="cmt-like ${c.liked ? 'on' : ''}" data-a="cmtLike" data-lp="cmtPick" ${ds} ${mine ? 'disabled' : ''} aria-pressed="${!!c.liked}" aria-label="${t('likeComment')}">${reactIcons(fr.cmtReacts(c))}${c.likes ? `<span>${c.likes}</span>` : ''}</button>
        ${mine ? '' : `<button class="cmt-act re-more sm" data-a="cmtPick" ${ds} aria-label="${t('reactPick')}">🙂<i>+</i></button>`}
        <button class="cmt-act" data-a="cmtReply" ${ds} data-name="${esc(c.name || '')}">${t('commentReply')}</button>
        <button class="cmt-act more" data-a="cmtMenu" ${ds} aria-label="${t('more')}">${icon('more', 'sm')}</button>
      </div>
    </div>
  </div>`;
}

export function commentsSection(owner, sid) {
  if (!cloud.loggedIn()) return '';
  const th = fr.threadOf(owner, sid);
  if (!th || (!th.list && !th.loading && !th.error) || (th.list && !th.loading && Date.now() - th.loadedAt > 60000)) {
    fr.loadThread(owner, sid).then(rerender(['session', 'fsession']));
  }
  const list = (th && th.list) || [];
  const tops = list.filter((c) => !c.parent_id);
  const byParent = new Map();
  list.filter((c) => c.parent_id).forEach((c) => {
    const a = byParent.get(c.parent_id) || [];
    a.push(c);
    byParent.set(c.parent_id, a);
  });
  let body;
  if (!th || (!th.list && !th.error)) body = `<p class="muted small center">${t('loading')}</p>`;
  else if (th.error && !th.list) body = `<p class="muted small center">${esc(errMsg(th.error))} <button class="link" data-a="cmtRetry" data-o="${owner}" data-s="${esc(sid)}">${t('retry')}</button></p>`;
  else if (!tops.length) body = `<p class="muted small cmt-empty">${t(owner === cloud.myId() ? 'commentNoneOwn' : 'commentNone')}</p>`;
  else body = tops.map((c) => cmtHTML(owner, sid, c, c.author) + (byParent.get(c.id) || []).map((r) => cmtHTML(owner, sid, r, c.author)).join('')).join('');
  const d = draftFor(owner, sid);
  const ctx = d.editId ? t('commentEditing') : d.parent ? t('commentReplyTo', { name: d.parentName || '?' }) : '';
  const len = d.text.length;
  return `<h2 class="list-h" id="comments">${t('comments')}${list.length ? ` (${list.length})` : ''}</h2>
    <div class="card cmts">
      ${body}
      <div class="cmt-compose">
        ${ctx ? `<div class="cmt-ctx"><span>${esc(ctx)}</span><button class="icon-btn" data-a="cmtCancel" aria-label="${t('cancel')}">${icon('x', 'sm')}</button></div>` : ''}
        <div class="cmt-row">
          <textarea id="cmt-input" class="in cmt-in" rows="1" maxlength="${MAX}" placeholder="${t('commentPh')}" data-in="cmtInput" enterkeyhint="send">${esc(d.text)}</textarea>
          <button class="cmt-send" data-a="cmtSend" data-o="${owner}" data-s="${esc(sid)}" aria-label="${t('commentSend')}" ${sending ? 'disabled' : ''}>${icon('send')}</button>
        </div>
        <div class="cmt-count ${len > MAX - 50 ? 'warn' : ''}" ${len > MAX - 100 ? '' : 'hidden'}>${len}/${MAX}</div>
        <button class="link cmt-rules" data-a="rulesShow">${t('rulesTitle')}</button>
      </div>
    </div>`;
}

// Hoogte van het tekstvak laten meegroeien
function autosize(el) {
  el.style.height = 'auto';
  el.style.height = Math.min(el.scrollHeight, 220) + 'px';
}
export function afterComments() {
  const el = document.getElementById('cmt-input');
  if (el && el.value) autosize(el);
}

IN.cmtInput = (el) => {
  const d = draft;
  d.text = el.value;
  autosize(el);
  const cnt = el.closest('.cmt-compose').querySelector('.cmt-count');
  if (cnt) {
    cnt.hidden = d.text.length <= MAX - 100;
    cnt.textContent = `${d.text.length}/${MAX}`;
    cnt.classList.toggle('warn', d.text.length > MAX - 50);
  }
};

const focusInput = () => {
  const el = document.getElementById('cmt-input');
  if (!el) return;
  el.focus();
  try { el.setSelectionRange(el.value.length, el.value.length); } catch (e) { /* geen selectie */ }
  autosize(el);
  el.scrollIntoView({ block: 'center', behavior: 'smooth' });
};

A.cmtSend = async (el) => {
  const owner = el.dataset.o;
  const sid = el.dataset.s;
  const d = draftFor(owner, sid);
  const input = document.getElementById('cmt-input');
  if (input) d.text = input.value;
  const body = d.text.trim();
  if (!body || sending) return;
  if (body.length > MAX) { toast(t('commentTooLong'), 'warn'); return; }
  sending = true;
  el.disabled = true;
  try {
    if (d.editId) await fr.editComment(owner, sid, d.editId, body);
    else await fr.addComment(owner, sid, body, d.parent);
    draft = { key: d.key, text: '', parent: null, parentName: '', editId: null };
    if (document.activeElement) document.activeElement.blur();
  } catch (e) {
    toast(errMsg(e), 'warn');
  } finally {
    sending = false;
    render();
  }
};

A.cmtReply = (el) => {
  const d = draftFor(el.dataset.o, el.dataset.s);
  if (d.editId) d.text = '';
  d.editId = null;
  d.parent = +el.dataset.id;
  d.parentName = el.dataset.name || '?';
  render();
  focusInput();
};

A.cmtCancel = () => {
  if (draft.editId) draft.text = '';
  draft.editId = null;
  draft.parent = null;
  draft.parentName = '';
  render();
};

A.cmtRetry = async (el) => {
  const th = fr.threadOf(el.dataset.o, el.dataset.s);
  if (th) th.error = null;
  await fr.loadThread(el.dataset.o, el.dataset.s, true);
  render();
};

A.cmtLike = (el) => cmtReact(el.dataset.o, el.dataset.s, +el.dataset.id, null);
A.cmtPick = (el) => {
  if (el.disabled) return;
  const th = fr.threadOf(el.dataset.o, el.dataset.s);
  const c = th && th.list && th.list.find((x) => x.id === +el.dataset.id);
  if (!c || c.author === cloud.myId()) return;
  reactPicker(fr.cmtMine(c), (e) => cmtReact(el.dataset.o, el.dataset.s, +el.dataset.id, e));
};
async function cmtReact(o, s, id, emoji) {
  const p = fr.likeComment(o, s, id, emoji);
  render();
  try { await p; } catch (e) { toast(errMsg(e), 'warn'); render(); }
}

A.cmtMenu = async (el) => {
  const owner = el.dataset.o;
  const sid = el.dataset.s;
  const id = +el.dataset.id;
  const th = fr.threadOf(owner, sid);
  const c = th && th.list && th.list.find((x) => x.id === id);
  if (!c) return;
  const mine = c.author === cloud.myId();
  const opts = [];
  if (mine) opts.push({ label: t('commentEdit'), value: 'edit', icon: 'note' });
  else opts.push({ label: t('commentReport'), value: 'report', icon: 'warn' });
  if (mine || owner === cloud.myId()) opts.push({ label: t('commentDelete'), value: 'del', icon: 'trash', danger: true });
  const v = await actionSheet({ title: mine ? t('yourComment') : t('commentBy', { name: c.name || '?' }), sub: c.body.length > 80 ? c.body.slice(0, 80) + '…' : c.body, options: opts });
  if (v === 'edit') {
    const d = draftFor(owner, sid);
    d.editId = id;
    d.parent = null;
    d.text = c.body;
    render();
    focusInput();
  } else if (v === 'del') {
    const replies = th.list.filter((x) => x.parent_id === id).length;
    const ok = await confirmDialog({ title: t('commentDeleteQ'), text: replies ? t('commentDeleteText') : '', ok: t('delete'), danger: true });
    if (!ok) return;
    try {
      await fr.deleteComment(owner, sid, id);
      if (draft.editId === id || draft.parent === id) A.cmtCancel();
    } catch (e) {
      toast(errMsg(e), 'warn');
    }
    render();
  } else if (v === 'report') {
    const why = await actionSheet({ title: t('reportQ'), sub: t('reportSub'), options: ['rude', 'spam', 'unsafe', 'other'].map((k) => ({ label: t('report_' + k), value: k })) });
    if (!why) return;
    try {
      const st = await fr.reportComment(owner, sid, id, why);
      toast(t(st === 'gone' ? 'reportGone' : 'reportDone'), 'check');
      if (st === 'gone') render();
    } catch (e) {
      toast(errMsg(e), 'warn');
    }
  }
};

A.toComments = () => {
  const el = document.getElementById('comments');
  if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
};

// ---------- Samen trainen ----------
const canOpen = (uidX) => uidX === cloud.myId() || (fr.isFriend(uidX) && fr.shareOf(uidX).sessions);

function partnerRow(owner, sid, p) {
  const open = canOpen(owner) && canOpen(p.user_id);
  const label = p.user_id === cloud.myId() ? t('togetherWithYou') : t('togetherWith', { names: p.name || '?' });
  const attrs = open ? `data-a="togOpen" data-o="${owner}" data-s="${esc(sid)}" data-po="${p.user_id}" data-ps="${esc(p.session_id)}"` : 'disabled';
  return `<button class="list-row" ${attrs}>${avatarFor(p.user_id, p.name)}<span class="lr-main">${esc(label)}${open ? `<small>${t('togetherCompare')}</small>` : ''}</span>${open ? icon('chevR', 'sm muted') : ''}</button>`;
}

// Eigen workout: met wie, openstaande verzoeken, en vrienden taggen
export function togetherOwn(s) {
  if (!cloud.loggedIn() || s.imported) return '';
  const me = cloud.myId();
  const so = fr.socialOf(me, s.id);
  const partners = so ? so.partners : [];
  const out = fr.togetherOut(s.id);
  const hasFriends = fr.friendIds().length > 0;
  if (!partners.length && !out.length && !hasFriends) return '';
  const rows = partners.map((p) => partnerRow(me, s.id, p)).join('')
    + out.map((g) => `<div class="list-row">${avatarFor(g.b_user, g.other_name)}<span class="lr-main">${esc(g.other_name || '?')}<small>${t('togetherWaiting')}</small></span><button class="btn small secondary" data-a="togCancel" data-id="${g.id}" data-s="${esc(s.id)}">${t('togetherCancel')}</button></div>`).join('')
    + (hasFriends ? `<button class="list-row" data-a="togPick" data-s="${esc(s.id)}">${icon('userPlus')}<span class="lr-main">${t(partners.length || out.length ? 'togetherAddMore' : 'togetherTag')}<small>${t('togetherTagSub')}</small></span>${icon('chevR', 'sm muted')}</button>` : '');
  return `<h2 class="list-h">${t('togetherH')}</h2><div class="list-card">${rows}</div>`;
}

// Workout van een vriend: met wie die samen trainde
export function togetherFriend(fid, sid) {
  const so = fr.socialOf(fid, sid);
  if (!so || !so.partners.length) return '';
  return `<h2 class="list-h">${t('togetherH')}</h2><div class="list-card">${so.partners.map((p) => partnerRow(fid, sid, p)).join('')}</div>`;
}

A.togOpen = (el) => go(`duo/${el.dataset.o}/${encodeURIComponent(el.dataset.s)}/${el.dataset.po}/${encodeURIComponent(el.dataset.ps)}`);

A.togCancel = async (el) => {
  const s = S.sessions.find((x) => x.id === el.dataset.s);
  try { await fr.removeTogether(+el.dataset.id, s); } catch (e) { toast(errMsg(e), 'warn'); }
  render();
};

// Vrienden kiezen (meerdere). Geeft een lijst met id's terug, of null bij annuleren.
let pf = null;
export function pickFriends({ title, sub, selected = [], only = null }) {
  const ids = (only || fr.friendIds()).slice().sort((a, b) => fr.nameOf(a).localeCompare(fr.nameOf(b)));
  pf = { sel: new Set(selected.filter((x) => ids.includes(x))) };
  return new Promise((res) => {
    const html = `<div class="as-title">${esc(title)}${sub ? `<small>${esc(sub)}</small>` : ''}</div>
      <div class="pick-list">${ids.map((id) => {
        const p = fr.profileOf(id);
        return `<button class="pick-row ${pf.sel.has(id) ? 'on' : ''}" data-a="pfToggle" data-id="${id}">${avatarFor(id)}<span class="lr-main">${esc(fr.nameOf(id))}${p ? `<small>@${esc(p.username)}</small>` : ''}</span><span class="pick-check">${icon('check', 'sm')}</span></button>`;
      }).join('')}</div>
      <div class="pick-btns"><button class="btn secondary" data-a="closeSheet">${t('cancel')}</button><button class="btn primary" data-a="pfDone">${t('done')}</button></div>`;
    openSheet(html, { cls: 'as pick-friends', onClose: (v) => { pf = null; res(Array.isArray(v) ? v : null); } });
  });
}
A.pfToggle = (el) => {
  if (!pf) return;
  const id = el.dataset.id;
  if (pf.sel.has(id)) pf.sel.delete(id); else pf.sel.add(id);
  el.classList.toggle('on', pf.sel.has(id));
};
A.pfDone = () => { if (pf) closeSheet([...pf.sel]); };

async function inviteAndToast(s, ids) {
  if (!ids.length) return;
  await fr.inviteTogether(s, ids);
  const me = cloud.myId();
  const linked = ids.filter((id) => fr.T.list.some((g) => g.status === 'accepted'
    && ((g.a_user === me && g.a_session === s.id && g.b_user === id) || (g.b_user === me && g.b_session === s.id && g.a_user === id))));
  toast(linked.length === ids.length ? t('togetherLinked') : t('togetherSent'), 'users');
}

// Vrienden taggen bij een afgeronde workout (menu of knop op de detailpagina)
export async function tagFriends(s) {
  if (!cloud.loggedIn()) { toast(t('togetherLogin')); return; }
  await fr.loadAll();
  if (!fr.friendIds().length) { toast(t('togetherNoFriends')); return; }
  const me = cloud.myId();
  const so = fr.socialOf(me, s.id);
  const already = new Set([...(so ? so.partners.map((p) => p.user_id) : []), ...fr.togetherOut(s.id).map((g) => g.b_user)]);
  const ids = await pickFriends({ title: t('togetherPick'), sub: t('togetherPickSub'), selected: [], only: fr.friendIds().filter((id) => !already.has(id)) });
  if (!ids || !ids.length) return;
  try { await inviteAndToast(s, ids); } catch (e) { toast(errMsg(e), 'warn'); }
  render();
}
A.togPick = (el) => {
  const s = S.sessions.find((x) => x.id === el.dataset.s);
  if (s) tagFriends(s);
};

// Verzoek van een vriend bevestigen: koppelen aan jouw workout die (rond) dezelfde tijd was
export async function acceptInvite(g) {
  const slack = 30 * 60000;
  const ov = (s) => Math.min(s.end || s.start, g.a_end) - Math.max(s.start, g.a_start);
  let cands = S.sessions.filter((s) => !s.imported && s.start < g.a_end + slack && (s.end || s.start) > g.a_start - slack)
    .sort((a, b) => ov(b) - ov(a));
  if (!cands.length) {
    const day = new Date(g.a_start).toDateString();
    cands = S.sessions.filter((s) => !s.imported && new Date(s.start).toDateString() === day);
  }
  if (!cands.length) {
    toast(S.active ? t('togetherFinishFirst') : t('togetherNoSession'), 'users');
    return false;
  }
  let s = cands[0];
  if (cands.length > 1) {
    const v = await actionSheet({
      title: t('togetherPickSession'),
      sub: t('togetherInviteRow', { name: g.other_name || '?' }),
      options: cands.slice(0, 6).map((x) => ({ label: x.name, sub: `${relDay(x.start)} · ${fmtTime(x.start)}–${fmtTime(x.end || x.start)}`, value: x.id, icon: 'dumbbell' })),
    });
    if (!v) return false;
    s = cands.find((x) => x.id === v);
  }
  try {
    const ok = await fr.answerTogether(g, true, s);
    toast(ok ? t('togetherLinked') : t('togetherAlready'), 'users');
    return ok;
  } catch (e) {
    toast(errMsg(e), 'warn');
    return false;
  }
}

// "18:00–18:45", of alleen "18:00" als een vriend de tijd van een duurtraining verbergt (eindtijd = begintijd)
const fromTo = (a, b) => (b > a ? `${fmtTime(a)}–${fmtTime(b)}` : fmtTime(a));

// Na het afronden van een workout: getagd door een vriend, of een vriend trainde tegelijk?
export async function afterFinish(s, picked = []) {
  if (!cloud.loggedIn() || !s || !s.end) return;
  try {
    await fr.flushTogetherQueue();
    await fr.loadTogether();
    const me = cloud.myId();
    const inv = fr.togetherIn().filter((g) => g.a_start < s.end && g.a_end > s.start);
    for (const g of inv.slice(0, 3)) {
      const name = g.other_name || '?';
      const v = await choose({
        title: t('togetherTaggedQ', { name }),
        text: t('togetherTaggedText', { name, wname: g.a_name || 'Workout' }),
        options: [{ label: t('togetherLink'), value: 'yes', primary: true }, { label: t('later'), value: null }, { label: t('togetherDecline'), value: 'no' }],
      });
      if (v === 'yes') { await fr.answerTogether(g, true, s); toast(t('togetherLinked'), 'users'); } else if (v === 'no') await fr.answerTogether(g, false);
    }
    const skip = new Set([...picked, ...inv.map((g) => g.a_user)]);
    fr.T.list.forEach((g) => {
      if (g.a_user === me && g.a_session === s.id) skip.add(g.b_user);
      if (g.b_user === me && g.b_session === s.id) skip.add(g.a_user);
    });
    const seen = new Set();
    const sugg = ((await fr.suggestTogether(s)) || []).filter((x) => {
      if (skip.has(x.user_id) || seen.has(x.user_id)) return false;
      seen.add(x.user_id);
      return true;
    });
    if (!sugg.length) return;
    let ids = [];
    if (sugg.length === 1) {
      const x = sugg[0];
      const name = fr.nameOf(x.user_id);
      const ok = await choose({
        title: t('togetherSuggestQ', { name }),
        text: t('togetherSuggestText', { name, wname: x.name || 'Workout', time: fromTo(x.s_start, x.s_end) }),
        options: [{ label: t('no'), value: false }, { label: t('togetherLink'), value: true, primary: true }],
      });
      if (ok) ids = [x.user_id];
    } else {
      ids = (await pickFriends({ title: t('togetherSuggestMany'), sub: t('togetherPickSub'), only: sugg.map((x) => x.user_id) })) || [];
    }
    if (ids.length) await inviteAndToast(s, ids);
    render();
  } catch (e) { /* offline e.d.: later via de workout zelf */ }
}

// ---------- Naast elkaar ----------
function sessionFor(owner, sid) {
  if (owner === cloud.myId()) {
    const s = S.sessions.find((x) => x.id === sid);
    return s ? { s, d: null } : null;
  }
  const d = fr.F.data[owner] || {};
  let s = d.allSessions && d.allSessions.find((x) => x.id === sid);
  if (!s) {
    const f = (fr.F.feed || []).find((x) => x.user_id === owner && x.id === sid);
    if (f) s = { ...f.data, id: f.id };
  }
  return s ? { s, d } : null;
}
function nameFor(d, exId) {
  if (!d) return exName(exId);
  const e = (d.ex && d.ex.get(exId)) || exById(exId);
  return e ? nameOf(e) : '?';
}
function plainStats(s) {
  let sets = 0; let vol = 0; let prs = 0;
  for (const it of s.items || []) if (it.volPr) prs++;
  for (const it of s.items || []) for (const st of it.sets || []) {
    if (st.pr) prs++;
    if (!isWork(st)) continue;
    sets++;
    vol += (st.kg || 0) * (st.reps || 0);
  }
  return { sets, vol, prs, dur: s.end ? s.end - s.start : 0 };
}
const setsHTML = (it) => (it ? `<div class="hist-sets">${(it.sets || []).map((x, j) => `<div class="hs-row"><span class="set-type t-${x.type}">${setLabel(it.sets, j)}</span><span class="hs-val">${esc(fmtSet(x))}</span>${x.pr ? `<span class="pr-mini">${icon('trophy', 'xs')}</span>` : ''}</div>`).join('')}</div>`
  : `<p class="muted small duo-none">${t('duoNotDone')}</p>`);

registerView('duo', (o1, s1, o2, s2) => {
  const me = cloud.myId();
  // Eigen workout altijd links
  if (o2 === me && o1 !== me) [o1, s1, o2, s2] = [o2, s2, o1, s1];
  const sides = [[o1, s1], [o2, s2]];
  const got = sides.map(([o, s]) => sessionFor(o, s));
  const missing = sides.filter((x, i) => !got[i]);
  if (missing.length) {
    let loading = false;
    for (const [o] of missing) {
      if (o === me || !canOpen(o)) continue;
      const d = fr.F.data[o] || {};
      if (!d.full && !d.error) { loading = true; if (!d.loading) fr.loadFriend(o).then(rerender(['duo'])); }
    }
    return `${navBar({ title: t('duoTitle') })}<p class="muted center pad">${loading ? t('loading') : t('notFound')}</p>`;
  }
  const [A1, B1] = got;
  const who = (o) => (o === me ? t('you') : fr.nameOf(o));
  const st = got.map((g) => plainStats(g.s));
  // Oefeningen koppelen op naam (eigen oefeningen hebben bij iedereen een ander id)
  const rows = (A1.s.items || []).map((it) => {
    const name = nameFor(A1.d, it.exerciseId);
    return { key: normName(name), name, a: it, b: null };
  });
  (B1.s.items || []).forEach((it) => {
    const name = nameFor(B1.d, it.exerciseId);
    const key = normName(name);
    const r = rows.find((x) => x.key === key && x.a && !x.b);
    if (r) r.b = it; else rows.push({ key, name, a: null, b: it });
  });
  const cardio = got.map((g) => cardioSum(g.s.items));
  const cTime = (c) => (c.sec ? fmtDurShort(c.sec * 1000) : '–');
  const cKm = (c) => (c.km ? fmtNum(Math.round(c.km * 10) / 10) : '–');
  const statRow = (label, a, b) => `<div class="duo-stat"><span>${a}</span><small>${label}</small><span>${b}</span></div>`;
  return `${navBar({ title: t('duoTitle') })}
    <div class="duo-head">
      <div class="duo-who">${avatarFor(o1, null, 'lg')}<b>${esc(who(o1))}</b><small class="muted">${esc(A1.s.name || 'Workout')}<br>${fromTo(A1.s.start, A1.s.end)}</small></div>
      <div class="duo-vs">${icon('users')}</div>
      <div class="duo-who">${avatarFor(o2, null, 'lg')}<b>${esc(who(o2))}</b><small class="muted">${esc(B1.s.name || 'Workout')}<br>${fromTo(B1.s.start, B1.s.end)}</small></div>
    </div>
    <div class="card duo-stats">
      ${st[0].dur > 0 && st[1].dur > 0 ? statRow(t('duration'), fmtDurShort(st[0].dur), fmtDurShort(st[1].dur)) : ''}
      ${statRow('sets', st[0].sets, st[1].sets)}
      ${statRow('kg ' + t('volume'), fmtBig(st[0].vol), fmtBig(st[1].vol))}
      ${statRow("PR's", st[0].prs, st[1].prs)}
      ${cardio[0].sec || cardio[1].sec ? statRow(t('m_cardio'), cTime(cardio[0]), cTime(cardio[1])) : ''}
      ${cardio[0].km || cardio[1].km ? statRow('km ' + t('m_cardio').toLowerCase(), cKm(cardio[0]), cKm(cardio[1])) : ''}
    </div>
    ${rows.map((r) => `<div class="card duo-ex"><div class="duo-name">${esc(r.name)}</div><div class="duo-cols"><div>${setsHTML(r.a)}</div><div>${setsHTML(r.b)}</div></div></div>`).join('')}`;
}, { tab: 'friends' });
