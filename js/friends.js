// Vrienden: profielen, verzoeken en gedeelde gegevens (alleen online, niets wordt lokaal opgeslagen).
import { rest, rpc, myId, loggedIn, storageBlob, photoPathFor, onSynced } from './cloud.js';
import { setBadge, render, route } from './core.js';
import { t } from './i18n.js';
import { S } from './store.js';
import { runStreak } from './logic.js';

export const SHARE_KEYS = ['sessions', 'templates', 'meta', 'photos', 'bodyweight'];
export const DEFAULT_SHARE = { sessions: true, templates: true, meta: false, photos: false, bodyweight: false };

function blank() {
  // alerts = vrienden bij wie je het belletje aanzette (1.26.0); alertsOk = de database kent het al
  return { owner: myId(), profile: undefined, friendships: [], profiles: {}, stats: {}, feed: null, loadedAt: 0, loading: null, error: null, data: {}, alerts: new Set(), alertsOk: false };
}
export const F = blank();
function ensureOwner() {
  if (F.owner !== myId()) {
    Object.assign(F, blank());
    K.clear();
    Object.assign(R, { list: [], bySession: new Map(), loadedAt: 0 });
    SS.clear();
    C.clear();
    Object.assign(CI, { list: [], loadedAt: 0 });
    Object.assign(T, { list: [], loadedAt: 0 });
    setBadge('friends', 0);
  }
}

const err = (code) => Object.assign(new Error(code), { code });

export const otherOf = (f) => (f.requester === myId() ? f.addressee : f.requester);
export const pendingIn = () => F.friendships.filter((f) => f.status === 'pending' && f.addressee === myId());
export const pendingOut = () => F.friendships.filter((f) => f.status === 'pending' && f.requester === myId());
export const friendIds = () => F.friendships.filter((f) => f.status === 'accepted').map(otherOf);
export const isFriend = (id) => friendIds().includes(id);
export const profileOf = (id) => F.profiles[id] || null;
export const nameOf = (id) => { const p = F.profiles[id]; return p ? p.display_name || p.username : '?'; };
export const shareOf = (id) => ({ ...DEFAULT_SHARE, ...((F.profiles[id] && F.profiles[id].share) || {}) });

export function weekInfo(id) {
  const s = F.stats[id];
  if (!s) return { total: 0, last: null, thisWeek: 0, streak: 0, weeks: [], frozen: [] };
  const w = s.weeks || [];
  const { streak, frozen } = runStreak(w);
  return { total: s.total || 0, last: s.last_start || null, thisWeek: w[w.length - 1] || 0, streak, weeks: w, frozen };
}

// ---------- Stats van duurtrainingen verbergen (1.32.0, supabase/hide.sql) ----------
// De database laat een verborgen getal weg voor vrienden. pace = tempo én tijd: met de afstand erbij is het een
// uit het ander te rekenen. Standaard: profiles.share.hide. Per training: s.hide, en dat gaat voor.
export const HIDE_KEYS = ['pace', 'dist', 'hr', 'kcal'];
const isObj = (x) => !!x && typeof x === 'object' && !Array.isArray(x);
const myProfile = () => (F.owner === myId() ? F.profile : undefined); // undefined = (nog) niet geladen
const hideKey = () => 'gymbie-hide-' + myId();
// Ook zonder internet moeten de slotjes kloppen: de laatst bekende standaard staat op dit toestel
function keepHide() {
  const sh = (F.profile && F.profile.share) || {};
  try {
    localStorage.setItem(hideKey(), JSON.stringify(isObj(sh.hide) ? sh.hide : {}));
    localStorage.setItem(rouKey(), sh.route || '');
  } catch (e) { /* privémodus */ }
}
let hideWant = null; // net gekozen, nog onderweg naar de server
let hideSeq = 0;
export function hideDefault() {
  if (hideWant && hideWant.owner === myId()) return hideWant.hide;
  const p = myProfile();
  let h = p && p.share && p.share.hide;
  if (!p) try { h = JSON.parse(localStorage.getItem(hideKey()) || '{}'); } catch (e) { h = {}; }
  return isObj(h) ? h : {};
}
// Zonder account of gebruikersnaam ziet niemand je trainingen; dan ook geen slotjes
export const canHide = () => loggedIn() && myProfile() !== null;
export const isHidden = (hide, k) => (isObj(hide) && typeof hide[k] === 'boolean' ? hide[k] : hideDefault()[k] === true);
// Slotje om. Gelijk aan de standaard = geen eigen keuze bewaren, zodat de training de standaard blijft volgen.
export function flipHide(hide, k) {
  const h = isObj(hide) ? { ...hide } : {};
  const on = !isHidden(h, k);
  if (on === (hideDefault()[k] === true)) delete h[k]; else h[k] = on;
  return Object.keys(h).length ? h : null;
}
export async function setHideDefault(k, on) {
  // Meteen tonen, bij een fout terug. Snel achter elkaar tikken: elk verzoek stuurt de hele laatste stand.
  const seq = ++hideSeq;
  hideWant = { owner: myId(), hide: { ...hideDefault(), [k]: !!on } };
  try {
    await updateProfile({ share: { ...DEFAULT_SHARE, ...(F.profile.share || {}), hide: hideWant.hide } });
  } finally {
    if (seq === hideSeq) hideWant = null;
  }
}

// ---------- Wie mag je routes zien? (1.33.0, supabase/routes.sql) ----------
// profiles.share.route: 'none' = alleen jij, 'trim' = vrienden zonder begin- en eindpunt, 'full' = vrienden de hele route.
// Nog niets gekozen telt als alleen jij. Per training gaat s.hide.route voor: true = alleen jij, false = vrienden.
export const ROUTE_SHARE = ['none', 'trim', 'full'];
const rouKey = () => 'gymbie-route-share-' + myId();
export function routeShare() {
  const p = myProfile();
  let v = p && p.share && p.share.route;
  if (!p) try { v = localStorage.getItem(rouKey()); } catch (e) { v = null; }
  return ROUTE_SHARE.includes(v) ? v : null;
}
export async function setRouteShare(v) {
  if (!myProfile()) await loadAll(true);
  if (!myProfile()) throw F.error || err('offline');
  await updateProfile({ share: { ...DEFAULT_SHARE, ...(F.profile.share || {}), hide: hideDefault(), route: v } });
}
// Wat vrienden van deze route zien (zelfde regels als strip_hidden in de database)
export function routeSeen(s) {
  const own = isObj(s.hide) ? s.hide.route : undefined;
  if (own === true || isHidden(s.hide, 'dist')) return 'none';
  const v = routeShare() || 'none';
  const m = v === 'none' && own === false ? 'trim' : v;
  return m === 'trim' && !s.routeCut ? 'none' : m;
}
// Keuze voor één training. Gelijk aan de standaard = geen eigen keuze bewaren. Geeft de nieuwe s.hide terug.
export function routeHide(hide, friends) {
  const h = isObj(hide) ? { ...hide } : {};
  if (friends === ((routeShare() || 'none') !== 'none')) delete h.route; else h.route = !friends;
  return Object.keys(h).length ? h : null;
}

async function loadBasics(id) {
  const d = F.data[id] || (F.data[id] = { loadedAt: 0 });
  if (d.ex) return;
  const rows = await rpc('friend_data', { friend: id, kinds: ['exercise', 'gym'] });
  d.ex = new Map(rows.filter((r) => r.kind === 'exercise').map((r) => [r.id, r.data]));
  d.gyms = new Map(rows.filter((r) => r.kind === 'gym').map((r) => [r.id, r.data]));
}

export function loadAll(force) {
  ensureOwner();
  if (!loggedIn()) return Promise.resolve();
  if (F.loading) return F.loading;
  if (!force && F.loadedAt && Date.now() - F.loadedAt < 30000) return Promise.resolve();
  F.loading = (async () => {
    try {
      const me = myId();
      const [prof, fr] = await Promise.all([
        rest(`/rest/v1/profiles?select=*&user_id=eq.${me}`),
        rest('/rest/v1/friendships?select=*'),
      ]);
      F.profile = (prof && prof[0]) || null;
      keepHide();
      F.friendships = fr || [];
      const ids = [...new Set(F.friendships.map(otherOf))];
      const profiles = {};
      if (ids.length) {
        const ps = await rest(`/rest/v1/profiles?select=user_id,username,display_name,share&user_id=in.(${ids.join(',')})`);
        (ps || []).forEach((p) => { profiles[p.user_id] = p; });
      }
      if (F.profile) profiles[me] = F.profile;
      F.profiles = profiles;
      if (friendIds().length) {
        const [stats, feed] = await Promise.all([rpc('friend_stats'), rpc('friend_feed', { lim: 30 })]);
        F.stats = {};
        (stats || []).forEach((s) => { F.stats[s.user_id] = s; });
        F.feed = feed || [];
        await Promise.all([
          ...[...new Set(F.feed.map((x) => x.user_id))].map((id) => loadBasics(id).catch(() => {})),
          loadKudos(F.feed.map((x) => [x.user_id, x.id])).catch(() => {}),
        ]);
      } else {
        F.stats = {};
        F.feed = [];
      }
      // Ook zonder vrienden: kudos, reacties en koppelingen van vroeger blijven zichtbaar in je eigen historie
      await flushTogetherQueue().catch(() => {});
      await Promise.all([
        loadAlerts().catch(() => {}),
        loadReceived().catch(() => {}),
        loadInbox().catch(() => {}),
        loadTogether().catch(() => {}),
        loadSocial([...(F.feed || []).map((x) => [x.user_id, x.id]), ...ownPairs()]).catch(() => {}),
      ]);
      F.loadedAt = Date.now();
      F.error = null;
    } catch (e) {
      F.error = e;
    } finally {
      F.loading = null;
      updateBadge();
    }
  })();
  return F.loading;
}

// ---------- Melding als een vriend een training logt (het belletje, 1.26.0) ----------
async function loadAlerts() {
  try {
    const rows = await rpc('workout_alerts_mine');
    F.alerts = new Set((rows || []).map((r) => (typeof r === 'string' ? r : r && (r.workout_alerts_mine || r.friend_id))).filter(Boolean));
    F.alertsOk = true;
  } catch (e) {
    // Database nog zonder notify.sql: belletje niet tonen
    if (e && (e.code === 'PGRST202' || e.status === 404)) F.alertsOk = false;
    else throw e;
  }
}
export const alertOn = (id) => F.alerts.has(id);
export async function setAlert(id, on) {
  const before = F.alerts.has(id);
  if (on) F.alerts.add(id); else F.alerts.delete(id);
  try {
    await rpc('workout_alert_set', { p_friend: id, p_on: !!on });
  } catch (e) {
    if (before) F.alerts.add(id); else F.alerts.delete(id);
    throw e;
  }
}

export function loadFriend(id, force) {
  ensureOwner();
  const d = F.data[id] || (F.data[id] = { loadedAt: 0 });
  if (d.loading) return d.loading;
  if (!force && d.full && Date.now() - d.loadedAt < 60000) return Promise.resolve();
  d.loading = (async () => {
    try {
      const rows = await rpc('friend_data', { friend: id, kinds: ['session', 'template', 'exercise', 'gym', 'bodyweight', 'meta', 'photo'] });
      const of = (k) => rows.filter((r) => r.kind === k);
      d.allSessions = of('session').map((r) => r.data).sort((a, b) => b.start - a.start);
      d.sessions = d.allSessions.filter((s) => !s.imported);
      d.templates = of('template').map((r) => r.data);
      d.ex = new Map(of('exercise').map((r) => [r.id, r.data]));
      d.gyms = new Map(of('gym').map((r) => [r.id, r.data]));
      d.bodyweight = of('bodyweight').map((r) => r.data).sort((a, b) => a.t - b.t);
      d.meta = Object.fromEntries(of('meta').map((r) => [r.id, r.data]));
      d.photos = new Set(of('photo').map((r) => r.id));
      const pairs = d.sessions.slice(0, 50).map((s) => [id, s.id]);
      await Promise.all([loadKudos(pairs).catch(() => {}), loadSocial(pairs).catch(() => {})]);
      d.full = true;
      d.loadedAt = Date.now();
      d.error = null;
    } catch (e) {
      d.error = e;
    } finally {
      d.loading = null;
    }
  })();
  return d.loading;
}

// ---------- Acties ----------
export async function createProfile(username, displayName) {
  try {
    const rows = await rest('/rest/v1/profiles', {
      method: 'POST',
      body: { username, display_name: displayName || null, share: DEFAULT_SHARE },
      headers: { Prefer: 'return=representation' },
    });
    F.profile = rows[0];
    F.profiles[myId()] = F.profile;
    return F.profile;
  } catch (e) {
    if (e.status === 409 || e.code === '23505') throw err('username_taken');
    throw e;
  }
}

export async function updateProfile(patch) {
  try {
    const rows = await rest(`/rest/v1/profiles?user_id=eq.${myId()}`, {
      method: 'PATCH',
      body: patch,
      headers: { Prefer: 'return=representation' },
    });
    F.profile = rows[0];
    keepHide();
    F.profiles[myId()] = F.profile;
    return F.profile;
  } catch (e) {
    if (e.status === 409 || e.code === '23505') throw err('username_taken');
    throw e;
  }
}

export async function sendRequest(username) {
  const found = await rpc('find_profile', { uname: username });
  if (!found || !found.length) throw err('user_not_found');
  const other = found[0];
  await loadAll(true);
  const existing = F.friendships.find((f) => otherOf(f) === other.user_id);
  if (existing) {
    if (existing.status === 'pending' && existing.addressee === myId()) { await accept(other.user_id); return 'accepted'; }
    throw err(existing.status === 'accepted' ? 'already_friends' : 'already_requested');
  }
  try {
    await rest('/rest/v1/friendships', { method: 'POST', body: { addressee: other.user_id }, headers: { Prefer: 'return=minimal' } });
  } catch (e) {
    if (e.status === 409 || e.code === '23505') throw err('already_requested');
    throw e;
  }
  await loadAll(true);
  return 'sent';
}

export async function accept(otherId) {
  await rest(`/rest/v1/friendships?requester=eq.${otherId}&addressee=eq.${myId()}`, {
    method: 'PATCH',
    body: { status: 'accepted', accepted_at: new Date().toISOString() },
    headers: { Prefer: 'return=minimal' },
  });
  await loadAll(true);
}

export async function removeFriendship(otherId) {
  const me = myId();
  await rest(`/rest/v1/friendships?or=(and(requester.eq.${me},addressee.eq.${otherId}),and(requester.eq.${otherId},addressee.eq.${me}))`, {
    method: 'DELETE',
    headers: { Prefer: 'return=minimal' },
  });
  delete F.data[otherId];
  await loadAll(true);
}

// ---------- Kudos (reactie op een workout, zoals in Strava) ----------
// K: "eigenaar/sessie" → { n, mine, names, emojis: { '👍': 2, '🔥': 1 }, my: '🔥' | null }
// names zijn alleen jouw vrienden (en nooit jijzelf). Emoji's sinds 1.25.0 (supabase/reactions.sql).
export const REACTS = ['👍', '🔥', '💪', '👏', '😂', '😮', '❤️'];
export const DEF_REACT = '👍';
export const K = new Map();
export const kKey = (owner, sid) => owner + '/' + sid;
export const kudosOf = (owner, sid) => K.get(kKey(owner, sid)) || null;
const okReact = (e) => (REACTS.includes(e) ? e : DEF_REACT);
// Nog de database van vóór 1.25.0 (zonder emoji)? Dan zonder p_emoji opnieuw proberen.
const noEmojiFn = (e) => e && (e.code === 'PGRST202' || /p_emoji|could not find the function/i.test(String(e.message || '')));
async function rpcEmoji(fn, args, emoji) {
  try {
    return await rpc(fn, { ...args, p_emoji: emoji });
  } catch (e) {
    if (!noEmojiFn(e)) throw e;
    return rpc(fn, args);
  }
}
// Aantallen per emoji bijwerken: van (oud) naar (nieuw), elk mag null zijn
function bump(map, from, to) {
  const m = { ...(map || {}) };
  if (from) { m[from] = (m[from] || 0) - 1; if (m[from] <= 0) delete m[from]; }
  if (to) m[to] = (m[to] || 0) + 1;
  return m;
}
// Emoji's op volgorde van aantal (meeste eerst)
export const topReacts = (map) => Object.entries(map || {}).filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1]).map(([e]) => e);

export async function loadKudos(pairs) {
  const list = pairs.slice(0, 200);
  if (!list.length) return;
  const rows = await rpc('kudos_summary', { p_owners: list.map((p) => p[0]), p_ids: list.map((p) => p[1]) });
  list.forEach(([o, s]) => K.set(kKey(o, s), { n: 0, mine: false, names: [], emojis: {}, my: null }));
  (rows || []).forEach((r) => K.set(kKey(r.owner, r.session_id), {
    n: r.n || 0, mine: !!r.mine, names: r.names || [],
    emojis: r.emojis && typeof r.emojis === 'object' ? r.emojis : r.n ? { [DEF_REACT]: r.n } : {},
    my: r.mine ? okReact(r.my_emoji) : null,
  }));
}

// Reageren op een workout. Zonder emoji: 👍 aan/uit. Met emoji: die zetten, of weghalen als hij al stond.
// Optimistisch: meteen tonen, bij een fout terugdraaien.
export async function toggleKudos(owner, sid, emoji = null) {
  const key = kKey(owner, sid);
  const cur = K.get(key) || { n: 0, mine: false, names: [], emojis: {}, my: null };
  const had = cur.mine ? cur.my || DEF_REACT : null;
  const want = emoji ? (had === emoji ? null : okReact(emoji)) : had ? null : DEF_REACT;
  K.set(key, { ...cur, n: Math.max(0, cur.n + (want ? 1 : 0) - (had ? 1 : 0)), mine: !!want, my: want, emojis: bump(cur.emojis, had, want) });
  try {
    if (want) await rpcEmoji('give_kudos', { p_owner: owner, p_session: sid, p_on: true }, want);
    else await rpc('give_kudos', { p_owner: owner, p_session: sid, p_on: false });
  } catch (e) {
    K.set(key, cur);
    throw e;
  }
  return want;
}

// Kudos die jij kreeg: voor je eigen historie en de melding in de Vrienden-tab
// bySession: sessie → namen; emoBySession: sessie → { emoji: aantal }
export const R = { list: [], bySession: new Map(), emoBySession: new Map(), loadedAt: 0 };
export async function loadReceived() {
  const rows = await rpc('kudos_received', { lim: 200 });
  R.list = (rows || []).map((k) => ({ ...k, emoji: okReact(k.emoji) }));
  R.bySession = new Map();
  R.emoBySession = new Map();
  R.list.forEach((k) => {
    const a = R.bySession.get(k.session_id) || [];
    a.push(k.display_name || k.username || '?');
    R.bySession.set(k.session_id, a);
    R.emoBySession.set(k.session_id, bump(R.emoBySession.get(k.session_id), null, k.emoji));
  });
  R.loadedAt = Date.now();
}
const seenKey = () => 'gymbie-kudos-seen-' + myId();
export const kudosSeenAt = () => +localStorage.getItem(seenKey()) || 0;
export const unseenKudos = () => { const s = kudosSeenAt(); return R.list.filter((k) => Date.parse(k.created_at) > s).length; };
export function markKudosSeen() {
  if (!R.list.length) return;
  const newest = Math.max(...R.list.map((k) => Date.parse(k.created_at) || 0));
  if (newest > kudosSeenAt()) localStorage.setItem(seenKey(), String(newest));
  updateBadge();
}
export const updateBadge = () => setBadge('friends', pendingIn().length + unseenKudos() + unseenComments() + togetherIn().length);

// ---------- Reacties en samen trainen: samenvatting per workout ----------
// SS: "eigenaar/sessie" → { comments, partners: [{ id, user_id, session_id, name }] }
export const SS = new Map();
export const socialOf = (owner, sid) => SS.get(kKey(owner, sid)) || null;
const ownPairs = () => S.sessions.filter((s) => !s.imported).sort((a, b) => b.start - a.start).slice(0, 150).map((s) => [myId(), s.id]);

export async function loadSocial(pairs) {
  const list = pairs.slice(0, 300);
  if (!list.length) return;
  const rows = await rpc('social_summary', { p_owners: list.map((p) => p[0]), p_ids: list.map((p) => p[1]) });
  list.forEach(([o, s]) => SS.set(kKey(o, s), { comments: 0, partners: [] }));
  (rows || []).forEach((r) => SS.set(kKey(r.owner, r.session_id), { comments: r.comments || 0, partners: Array.isArray(r.partners) ? r.partners : [] }));
}

// ---------- Reacties onder één workout ----------
export const C = new Map(); // "eigenaar/sessie" → { list, loadedAt, loading, error }
export const threadOf = (owner, sid) => C.get(kKey(owner, sid)) || null;

export function loadThread(owner, sid, force) {
  const key = kKey(owner, sid);
  const th = C.get(key) || { list: null, loadedAt: 0, loading: null, error: null };
  C.set(key, th);
  if (th.loading) return force ? th.loading.then(() => loadThread(owner, sid, true)) : th.loading;
  if (!force && th.list && Date.now() - th.loadedAt < 20000) return Promise.resolve();
  th.loading = (async () => {
    try {
      th.list = (await rpc('comments_for', { p_owner: owner, p_session: sid })) || [];
      th.loadedAt = Date.now();
      th.error = null;
      const ss = SS.get(key) || { comments: 0, partners: [] };
      SS.set(key, { ...ss, comments: th.list.length });
    } catch (e) {
      th.error = e;
    } finally {
      th.loading = null;
    }
  })();
  return th.loading;
}

export async function addComment(owner, sid, body, parent) {
  await rpc('comment_add', { p_owner: owner, p_session: sid, p_body: body, p_parent: parent || null });
  await loadThread(owner, sid, true);
}
export async function editComment(owner, sid, id, body) {
  await rpc('comment_edit', { p_id: id, p_body: body });
  await loadThread(owner, sid, true);
}
export async function deleteComment(owner, sid, id) {
  await rpc('comment_delete', { p_id: id });
  CI.list = CI.list.filter((c) => c.id !== id);
  updateBadge();
  await loadThread(owner, sid, true);
}
// Reactie melden (1.34.0, supabase/store.sql). reason: rude, spam, unsafe of other. Geeft 'reported', 'gone' of 'own'.
export async function reportComment(owner, sid, id, reason) {
  const r = await rpc('comment_report', { p_id: id, p_reason: reason });
  const st = r && r.state;
  if (st === 'gone') await loadThread(owner, sid, true);
  return st;
}
// Emoji's op een reactie: { emoji: aantal } (database van vóór 1.25.0: alles telt als 👍)
export const cmtReacts = (c) => (c.reactions && typeof c.reactions === 'object' ? c.reactions : c.likes ? { [DEF_REACT]: c.likes } : {});
export const cmtMine = (c) => (c.liked ? okReact(c.my_emoji) : null);
// Reageren op een reactie. Zonder emoji: 👍 aan/uit. Met emoji: zetten, of weghalen als hij al stond.
// Optimistisch: meteen tonen, bij een fout terugdraaien.
export async function likeComment(owner, sid, id, emoji = null) {
  const th = threadOf(owner, sid);
  const c = th && th.list && th.list.find((x) => x.id === id);
  if (!c) return false;
  const prev = { liked: c.liked, likes: c.likes, reactions: c.reactions, my_emoji: c.my_emoji };
  const had = cmtMine(c);
  const want = emoji ? (had === emoji ? null : okReact(emoji)) : had ? null : DEF_REACT;
  c.reactions = bump(cmtReacts(c), had, want);
  c.liked = !!want;
  c.my_emoji = want;
  c.likes = Math.max(0, (c.likes || 0) + (want ? 1 : 0) - (had ? 1 : 0));
  try {
    if (want) await rpcEmoji('comment_like', { p_id: id, p_on: true }, want);
    else await rpc('comment_like', { p_id: id, p_on: false });
  } catch (e) {
    Object.assign(c, prev);
    throw e;
  }
  return want;
}

// Reacties voor jou (op je workouts + antwoorden op jouw reacties)
export const CI = { list: [], loadedAt: 0 };
export async function loadInbox() {
  CI.list = (await rpc('comment_inbox', { lim: 100 })) || [];
  CI.loadedAt = Date.now();
}
const cSeenKey = () => 'gymbie-comments-seen-' + myId();
export const commentsSeenAt = () => +localStorage.getItem(cSeenKey()) || 0;
export const unseenComments = () => { const s = commentsSeenAt(); return CI.list.filter((c) => Date.parse(c.created_at) > s).length; };
export function markCommentsSeen() {
  if (!CI.list.length) return;
  const newest = Math.max(...CI.list.map((c) => Date.parse(c.created_at) || 0));
  if (newest > commentsSeenAt()) localStorage.setItem(cSeenKey(), String(newest));
  updateBadge();
}

// ---------- Samen trainen ----------
export const T = { list: [], loadedAt: 0 };
export async function loadTogether() {
  T.list = (await rpc('together_mine')) || [];
  T.loadedAt = Date.now();
}
export const togetherIn = () => T.list.filter((g) => g.status === 'pending' && g.b_user === myId());
export const togetherOut = (sid) => T.list.filter((g) => g.status === 'pending' && g.a_user === myId() && (!sid || g.a_session === sid));

const sessArgs = (s) => ({ p_session: s.id, p_start: Math.round(s.start), p_end: Math.round(Math.max(s.end || s.start, s.start)), p_name: (s.name || '').slice(0, 100) });

export async function inviteTogether(s, ids) {
  if (!ids.length) return 0;
  const n = await rpc('together_invite', { ...sessArgs(s), p_friends: ids });
  await Promise.all([loadTogether().catch(() => {}), loadSocial([[myId(), s.id]]).catch(() => {})]);
  updateBadge();
  return n;
}
export async function answerTogether(g, accept, s) {
  const ok = await rpc('together_answer', accept ? { p_id: g.id, p_accept: true, ...sessArgs(s) } : { p_id: g.id, p_accept: false });
  await Promise.all([loadTogether().catch(() => {}), s ? loadSocial([[myId(), s.id]]).catch(() => {}) : null]);
  updateBadge();
  return ok;
}
export async function removeTogether(id, s) {
  await rpc('together_remove', { p_id: id });
  await Promise.all([loadTogether().catch(() => {}), s ? loadSocial([[myId(), s.id]]).catch(() => {}) : null]);
  updateBadge();
}
export const suggestTogether = (s) => rpc('together_suggest', { p_start: Math.round(s.start), p_end: Math.round(s.end || s.start) });

// Tijdens de workout gekozen trainingsmaatjes: na afronden versturen (en opnieuw proberen als je offline was)
const qKey = () => 'gymbie-together-queue-' + myId();
const readQueue = () => { try { return JSON.parse(localStorage.getItem(qKey()) || '[]'); } catch (e) { return []; } };
export function queueTogether(s, ids) {
  if (!ids.length || !myId()) return;
  const q = readQueue().filter((x) => x.id !== s.id);
  q.push({ id: s.id, start: s.start, end: s.end, name: s.name, friends: ids });
  localStorage.setItem(qKey(), JSON.stringify(q));
}
let flushing = null;
export function flushTogetherQueue() {
  if (flushing || !loggedIn()) return flushing || Promise.resolve(0);
  flushing = (async () => {
    let sent = 0;
    for (const item of readQueue()) {
      try {
        await rpc('together_invite', { ...sessArgs(item), p_friends: item.friends });
        sent++;
      } catch (e) {
        if (e.code === 'offline') break; // later nog eens
      }
      localStorage.setItem(qKey(), JSON.stringify(readQueue().filter((x) => x.id !== item.id)));
    }
    if (sent) await loadTogether().catch(() => {});
    return sent;
  })().finally(() => { flushing = null; });
  return flushing;
}

// "Jij, Anna en nog 2"
export function kudosText(k) {
  if (!k || !k.n) return '';
  const parts = [...(k.mine ? [t('youKudos')] : []), ...(k.names || [])].slice(0, 2);
  const rest = k.n - parts.length;
  if (!parts.length) return t('nKudos', { n: k.n });
  const names = parts.length === 2 ? t('kudosTwo', { a: parts[0], b: parts[1] }) : parts[0];
  if (rest <= 0) return names;
  return rest === 1 ? t('kudosAndOne', { names: parts.join(', ') }) : t('kudosAndOthers', { names: parts.join(', '), n: rest });
}

// Foto van een vriend (alleen als die foto's deelt)
const photoCache = new Map();
export async function friendPhotoUrl(friendId, key) {
  const k = friendId + '/' + key;
  if (photoCache.has(k)) return photoCache.get(k);
  const blob = await storageBlob(photoPathFor(friendId, key));
  const u = URL.createObjectURL(blob);
  photoCache.set(k, u);
  return u;
}

// Na elke synchronisatie de vriendenlijst (en het bolletje) bijwerken
onSynced(() => {
  loadAll().then(() => {
    if (['friends', 'friend', 'history', 'session', 'fsession', 'duo'].includes(route.name)) {
      const el = document.activeElement;
      if (!(el && el.matches && el.matches('input, textarea'))) render();
    }
  });
});
