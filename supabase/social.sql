-- Gymbie 1.7.0: reacties onder workouts, samen trainen, pushmeldingen voor reacties/kudos
-- en de Doomscroll-melding. Uitvoeren in Supabase → SQL Editor, na friends.sql, kudos.sql
-- en push.sql. Opnieuw uitvoeren kan geen kwaad.
-- LET OP: together_mine en together_suggest staan sinds 1.32.0 in hide.sql. Voer je dit bestand opnieuw uit,
-- voer daarna dan ook hide.sql uit, anders lekt de eindtijd van een verborgen training.
--
-- Alles gaat via security-definer-functies; de tabellen zelf zijn voor gebruikers dicht.
-- Wie een workout mag zien (de eigenaar zelf, of een vriend die workouts gedeeld krijgt),
-- mag er ook op reageren.

-- ======================================================================
-- 1. Hulpfuncties
-- ======================================================================

-- Mag de ingelogde gebruiker deze workout zien (en bestaat hij)?
create or replace function public.session_open(p_owner uuid, p_session text) returns boolean
language sql stable security definer set search_path = '' as $$
  select auth.uid() is not null
    and (p_owner = auth.uid() or public.can_view(p_owner, 'session'))
    and exists (
      select 1 from public.records r
      where r.user_id = p_owner and r.kind = 'session' and r.id = p_session and not r.deleted and r.data is not null
    );
$$;

-- Mag 'viewer' de workouts van 'owner' zien? (voor meldingen aan iemand anders dan de ingelogde gebruiker)
create or replace function public.can_view_as(viewer uuid, owner uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select viewer = owner or (
    exists (
      select 1 from public.friendships f
      where f.status = 'accepted'
        and ((f.requester = viewer and f.addressee = owner) or (f.addressee = viewer and f.requester = owner))
    )
    and coalesce((select (p.share ->> 'sessions')::boolean from public.profiles p where p.user_id = owner), false)
  );
$$;

-- ======================================================================
-- 2. Pushmeldingen: nieuwe soorten + voorkeuren per toestel
-- ======================================================================

-- Voorkeuren per toestel: {"comment": true, "kudos": true, "lang": "nl"}
alter table public.push_subs add column if not exists prefs jsonb not null default '{}'::jsonb;

-- Nieuwe wekkersoort: de Doomscroll-melding
alter table public.push_timers drop constraint if exists push_timers_kind_check;
alter table public.push_timers add constraint push_timers_kind_check check (kind in ('rest', 'pause', 'doom', 'test'));

-- Toestel aanmelden, nu met voorkeuren (p_prefs null = voorkeuren laten zoals ze zijn)
drop function if exists public.push_subscribe(text, text, text);
create or replace function public.push_subscribe(p_endpoint text, p_p256dh text, p_auth text, p_prefs jsonb default null) returns boolean
language plpgsql volatile security definer set search_path = '' as $$
declare
  me uuid := auth.uid();
  clean jsonb;
begin
  if me is null then
    raise exception 'push: niet ingelogd' using errcode = '42501';
  end if;
  if p_endpoint is null or char_length(p_endpoint) > 1000
     or p_endpoint !~ '^https://([a-z0-9-]+\.)*(push\.apple\.com|fcm\.googleapis\.com|push\.services\.mozilla\.com|notify\.windows\.com)(:443)?/' then
    raise exception 'push: onbekende pushdienst' using errcode = '22023';
  end if;
  if coalesce(p_p256dh, '') !~ '^[A-Za-z0-9_-]{86,87}=?$' or coalesce(p_auth, '') !~ '^[A-Za-z0-9_-]{21,22}(==)?$' then
    raise exception 'push: ongeldige sleutel' using errcode = '22023';
  end if;
  if p_prefs is not null then
    clean := jsonb_build_object(
      'comment', case when jsonb_typeof(p_prefs -> 'comment') = 'boolean' then (p_prefs -> 'comment')::boolean else true end,
      'kudos', case when jsonb_typeof(p_prefs -> 'kudos') = 'boolean' then (p_prefs -> 'kudos')::boolean else true end,
      'lang', case when p_prefs ->> 'lang' = 'en' then 'en' else 'nl' end
    );
  end if;
  insert into public.push_subs (user_id, endpoint, p256dh, auth, prefs)
  values (me, p_endpoint, p_p256dh, p_auth, coalesce(clean, '{}'::jsonb))
  on conflict (endpoint) do update
    set user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth, created_at = now(), fails = 0,
        prefs = case when clean is null then public.push_subs.prefs else excluded.prefs end;
  -- Hooguit 10 toestellen per account
  delete from public.push_subs s
  where s.user_id = me
    and s.id not in (select s2.id from public.push_subs s2 where s2.user_id = me order by s2.created_at desc, s2.id desc limit 10);
  return true;
end $$;

-- Wekkers zetten of wissen (zie push.sql), nu ook "doom"
create or replace function public.push_timers_set(p jsonb) returns boolean
language plpgsql volatile security definer set search_path = '' as $$
declare
  me uuid := auth.uid();
  k text;
  v jsonb;
  has_sub boolean;
begin
  if me is null then
    raise exception 'push: niet ingelogd' using errcode = '42501';
  end if;
  if jsonb_typeof(p) is distinct from 'object' then
    raise exception 'push: ongeldige invoer' using errcode = '22023';
  end if;
  has_sub := exists (select 1 from public.push_subs s where s.user_id = me);
  for k, v in select e.key, e.value from jsonb_each(p) e loop
    if k not in ('rest', 'pause', 'doom', 'test') then
      raise exception 'push: onbekende soort %', k using errcode = '22023';
    end if;
    if jsonb_typeof(v) = 'object' and has_sub then
      insert into public.push_timers (user_id, kind, due_at, title, body)
      values (
        me, k,
        clock_timestamp() + make_interval(secs => least(greatest(coalesce((v ->> 'in')::float8, 0), 0), 10800)),
        left(coalesce(nullif(v ->> 'title', ''), 'Gymbie'), 100),
        left(coalesce(v ->> 'body', ''), 300)
      )
      on conflict (user_id, kind) do update
        set due_at = excluded.due_at, title = excluded.title, body = excluded.body;
    else
      delete from public.push_timers t where t.user_id = me and t.kind = k;
    end if;
  end loop;
  return has_sub;
end $$;

-- Wachtrij voor meldingen die direct weg moeten (reacties, kudos).
-- Rijen blijven na versturen nog even staan (sent_at) om dubbele kudos-meldingen te voorkomen.
create table if not exists public.push_queue (
  id         bigint generated always as identity primary key,
  user_id    uuid not null references auth.users (id) on delete cascade,
  kind       text not null check (kind in ('comment', 'kudos')),
  title      text not null,
  body       text not null,
  url        text not null,
  dkey       text,
  created_at timestamptz not null default now(),
  sent_at    timestamptz
);
create index if not exists push_queue_unsent on public.push_queue (created_at) where sent_at is null;
create index if not exists push_queue_user on public.push_queue (user_id, created_at desc);
alter table public.push_queue enable row level security;
revoke all on public.push_queue from anon, authenticated;

-- Titel in de taal van het laatst aangemelde toestel van de ontvanger
create or replace function public.push_text(p_user uuid, p_key text, p_name text) returns text
language sql stable security definer set search_path = '' as $$
  select case
    when coalesce((select s.prefs ->> 'lang' from public.push_subs s where s.user_id = p_user order by s.created_at desc limit 1), 'nl') = 'en' then
      case p_key
        when 'comment' then '💬 ' || p_name || ' commented on your workout'
        when 'reply' then '💬 ' || p_name || ' replied to your comment'
        when 'kudos' then '👍 ' || p_name || ' gave you kudos'
      end
    else
      case p_key
        when 'comment' then '💬 ' || p_name || ' reageerde op je workout'
        when 'reply' then '💬 ' || p_name || ' antwoordde op je reactie'
        when 'kudos' then '👍 ' || p_name || ' gaf je kudos'
      end
  end;
$$;

-- Melding in de wachtrij zetten (alleen als de ontvanger een toestel heeft dat deze soort wil)
create or replace function public.push_enqueue(p_user uuid, p_kind text, p_title text, p_body text, p_url text, p_dkey text)
returns void
language plpgsql volatile security definer set search_path = '' as $$
begin
  if p_user is null or p_title is null then
    return;
  end if;
  if not exists (
    select 1 from public.push_subs s
    where s.user_id = p_user and coalesce((s.prefs ->> p_kind)::boolean, true)
  ) then
    return;
  end if;
  -- Kudos uit-aan-uit-aan geeft maar één melding
  if p_dkey is not null and exists (
    select 1 from public.push_queue q where q.user_id = p_user and q.dkey = p_dkey and q.created_at > now() - interval '1 day'
  ) then
    return;
  end if;
  -- Tegen spam: hooguit 30 per uur per ontvanger
  if (select count(*) from public.push_queue q where q.user_id = p_user and q.created_at > now() - interval '1 hour') >= 30 then
    return;
  end if;
  insert into public.push_queue (user_id, kind, title, body, url, dkey)
  values (p_user, p_kind, left(p_title, 100), left(coalesce(p_body, ''), 300), p_url, p_dkey);
end $$;

-- Voor de Edge Function: nieuwe meldingen uit de wachtrij ophalen (nooit dubbel)
create or replace function public.push_claim_queue(p_limit int default 200)
returns table (uid uuid, kind text, title text, body text, url text)
language sql volatile security definer set search_path = '' as $$
  with due as (
    select q.id
    from public.push_queue q
    where q.sent_at is null
    order by q.created_at
    limit least(greatest(coalesce(p_limit, 200), 1), 1000)
    for update skip locked
  )
  update public.push_queue q
  set sent_at = now()
  from due d
  where q.id = d.id
  returning q.user_id, q.kind, q.title, q.body, q.url;
$$;

-- ======================================================================
-- 3. Reacties
-- ======================================================================
create table if not exists public.comments (
  id         bigint generated always as identity primary key,
  owner      uuid not null references auth.users (id) on delete cascade,   -- eigenaar van de workout
  session_id text not null check (char_length(session_id) between 1 and 100),
  author     uuid not null default auth.uid() references auth.users (id) on delete cascade,
  parent_id  bigint references public.comments (id) on delete cascade,     -- antwoord: altijd op een hoofdreactie
  reply_to   uuid references auth.users (id) on delete set null,           -- aan wie het antwoord gericht is
  body       text not null check (char_length(body) between 1 and 500),
  created_at timestamptz not null default now(),
  edited_at  timestamptz
);
create index if not exists comments_session on public.comments (owner, session_id, created_at);
create index if not exists comments_author on public.comments (author, created_at desc);
create index if not exists comments_reply_to on public.comments (reply_to, created_at desc);
create index if not exists comments_parent on public.comments (parent_id);
alter table public.comments enable row level security;
revoke all on public.comments from anon, authenticated;

create table if not exists public.comment_likes (
  comment_id bigint not null references public.comments (id) on delete cascade,
  user_id    uuid not null default auth.uid() references auth.users (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (comment_id, user_id)
);
create index if not exists comment_likes_user on public.comment_likes (user_id);
alter table public.comment_likes enable row level security;
revoke all on public.comment_likes from anon, authenticated;

-- Reactie plaatsen. p_parent = de reactie waarop je antwoordt (antwoorden gaan één niveau diep).
create or replace function public.comment_add(p_owner uuid, p_session text, p_body text, p_parent bigint default null)
returns bigint
language plpgsql volatile security definer set search_path = '' as $$
declare
  me uuid := auth.uid();
  b text := btrim(coalesce(p_body, ''));
  par record;
  top bigint := null;
  rto uuid := null;
  new_id bigint;
begin
  if me is null then
    raise exception 'comments: niet ingelogd' using errcode = '42501';
  end if;
  if char_length(b) < 1 or char_length(b) > 500 then
    raise exception 'comments: lengte' using errcode = '22023';
  end if;
  if not public.session_open(p_owner, p_session) then
    raise exception 'comments: geen toegang' using errcode = '42501';
  end if;
  if p_parent is not null then
    select c.id, c.parent_id, c.author into par
    from public.comments c
    where c.id = p_parent and c.owner = p_owner and c.session_id = p_session;
    if not found then
      raise exception 'comments: reactie niet gevonden' using errcode = 'P0002';
    end if;
    top := coalesce(par.parent_id, par.id);
    rto := par.author;
  end if;
  if (select count(*) from public.comments c where c.author = me and c.created_at > now() - interval '1 minute') >= 10 then
    raise exception 'comments: te snel' using errcode = '54000';
  end if;
  insert into public.comments (owner, session_id, author, parent_id, reply_to, body)
  values (p_owner, p_session, me, top, rto, b)
  returning id into new_id;
  return new_id;
end $$;

-- Eigen reactie bewerken
create or replace function public.comment_edit(p_id bigint, p_body text) returns boolean
language plpgsql volatile security definer set search_path = '' as $$
declare
  me uuid := auth.uid();
  b text := btrim(coalesce(p_body, ''));
  c record;
begin
  if me is null then
    raise exception 'comments: niet ingelogd' using errcode = '42501';
  end if;
  if char_length(b) < 1 or char_length(b) > 500 then
    raise exception 'comments: lengte' using errcode = '22023';
  end if;
  select x.owner, x.session_id, x.body into c from public.comments x where x.id = p_id and x.author = me;
  if not found then
    return false;
  end if;
  if not public.session_open(c.owner, c.session_id) then
    raise exception 'comments: geen toegang' using errcode = '42501';
  end if;
  if c.body is distinct from b then
    update public.comments x set body = b, edited_at = now() where x.id = p_id and x.author = me;
  end if;
  return true;
end $$;

-- Verwijderen: je eigen reactie, of elke reactie onder je eigen workout (antwoorden gaan mee)
create or replace function public.comment_delete(p_id bigint) returns boolean
language plpgsql volatile security definer set search_path = '' as $$
declare
  me uuid := auth.uid();
begin
  if me is null then
    return false;
  end if;
  delete from public.comments c where c.id = p_id and (c.author = me or c.owner = me);
  return found;
end $$;

-- Duimpje op een reactie (niet op je eigen reactie)
create or replace function public.comment_like(p_id bigint, p_on boolean default true) returns boolean
language plpgsql volatile security definer set search_path = '' as $$
declare
  me uuid := auth.uid();
  c record;
begin
  if me is null then
    return false;
  end if;
  if not coalesce(p_on, true) then
    delete from public.comment_likes l where l.comment_id = p_id and l.user_id = me;
    return false;
  end if;
  select x.owner, x.session_id, x.author into c from public.comments x where x.id = p_id;
  if not found or c.author = me then
    return false;
  end if;
  if not public.session_open(c.owner, c.session_id) then
    raise exception 'comments: geen toegang' using errcode = '42501';
  end if;
  insert into public.comment_likes (comment_id, user_id) values (p_id, me) on conflict do nothing;
  return true;
end $$;

-- Alle reacties onder één workout (oud → nieuw)
create or replace function public.comments_for(p_owner uuid, p_session text)
returns table (id bigint, parent_id bigint, author uuid, name text, username text, reply_to uuid, reply_name text,
               body text, created_at timestamptz, edited_at timestamptz, likes int, liked boolean)
language sql stable security definer set search_path = '' as $$
  select c.id, c.parent_id, c.author, coalesce(p.display_name, p.username), p.username,
    c.reply_to, coalesce(rp.display_name, rp.username),
    c.body, c.created_at, c.edited_at,
    (select count(*)::int from public.comment_likes l where l.comment_id = c.id),
    exists (select 1 from public.comment_likes l where l.comment_id = c.id and l.user_id = auth.uid())
  from public.comments c
  left join public.profiles p on p.user_id = c.author
  left join public.profiles rp on rp.user_id = c.reply_to
  where c.owner = p_owner and c.session_id = p_session
    and auth.uid() is not null
    and (p_owner = auth.uid() or public.can_view(p_owner, 'session'))
  order by c.created_at, c.id
  limit 500;
$$;

-- Reacties voor jou: op je eigen workouts en antwoorden op jouw reacties (nieuwste eerst)
create or replace function public.comment_inbox(lim int default 50)
returns table (id bigint, owner uuid, session_id text, session_name text, author uuid, name text,
               body text, created_at timestamptz, is_reply boolean)
language sql stable security definer set search_path = '' as $$
  select c.id, c.owner, c.session_id,
    (select r.data ->> 'name' from public.records r
      where r.user_id = c.owner and r.kind = 'session' and r.id = c.session_id and not r.deleted
        and (c.owner = auth.uid() or public.can_view(c.owner, 'session'))),
    c.author, coalesce(p.display_name, p.username), left(c.body, 200), c.created_at,
    c.reply_to = auth.uid()
  from public.comments c
  left join public.profiles p on p.user_id = c.author
  where c.author <> auth.uid() and (c.owner = auth.uid() or c.reply_to = auth.uid())
  order by c.created_at desc
  limit least(greatest(coalesce(lim, 50), 1), 200);
$$;

-- Melding bij een nieuwe reactie
create or replace function public.comments_notify() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  who text;
  snippet text := left(regexp_replace(new.body, '\s+', ' ', 'g'), 140);
begin
  select coalesce(p.display_name, p.username) into who from public.profiles p where p.user_id = new.author;
  who := coalesce(who, '?');
  if new.owner <> new.author then
    perform public.push_enqueue(new.owner, 'comment',
      public.push_text(new.owner, case when new.reply_to = new.owner then 'reply' else 'comment' end, who),
      snippet, '#/session/' || new.session_id, null);
  end if;
  if new.reply_to is not null and new.reply_to <> new.author and new.reply_to <> new.owner
     and public.can_view_as(new.reply_to, new.owner) then
    perform public.push_enqueue(new.reply_to, 'comment', public.push_text(new.reply_to, 'reply', who),
      snippet, '#/fsession/' || new.owner || '/' || new.session_id, null);
  end if;
  return null;
end $$;
drop trigger if exists comments_notify on public.comments;
create trigger comments_notify after insert on public.comments
  for each row execute function public.comments_notify();

-- Melding bij nieuwe kudos
create or replace function public.kudos_notify() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  who text;
  sname text;
begin
  select coalesce(p.display_name, p.username) into who from public.profiles p where p.user_id = new.giver;
  select r.data ->> 'name' into sname from public.records r
  where r.user_id = new.owner and r.kind = 'session' and r.id = new.session_id;
  perform public.push_enqueue(new.owner, 'kudos', public.push_text(new.owner, 'kudos', coalesce(who, '?')),
    coalesce(nullif(sname, ''), 'Workout'), '#/session/' || new.session_id, 'k:' || new.giver || ':' || new.session_id);
  return null;
end $$;
drop trigger if exists kudos_notify on public.kudos;
create trigger kudos_notify after insert on public.kudos
  for each row execute function public.kudos_notify();

-- ======================================================================
-- 4. Samen trainen: A tagt B bij een workout; B bevestigt door zijn eigen workout te koppelen
-- ======================================================================
create table if not exists public.together (
  id          bigint generated always as identity primary key,
  a_user      uuid not null default auth.uid() references auth.users (id) on delete cascade,
  a_session   text not null check (char_length(a_session) between 1 and 100),
  a_start     bigint not null,
  a_end       bigint not null,
  a_name      text check (a_name is null or char_length(a_name) <= 100),
  b_user      uuid not null references auth.users (id) on delete cascade,
  b_session   text check (b_session is null or char_length(b_session) between 1 and 100),
  b_start     bigint,
  b_end       bigint,
  b_name      text check (b_name is null or char_length(b_name) <= 100),
  status      text not null default 'pending' check (status in ('pending', 'accepted')),
  created_at  timestamptz not null default now(),
  accepted_at timestamptz,
  check (a_user <> b_user),
  unique (a_user, a_session, b_user)
);
create index if not exists together_b on public.together (b_user, status);
create index if not exists together_a on public.together (a_user, a_session);
create index if not exists together_bs on public.together (b_user, b_session);
alter table public.together enable row level security;
revoke all on public.together from anon, authenticated;

-- Vrienden taggen bij je workout. Had een vriend jou al getagd (overlappend in tijd),
-- dan geldt dit als bevestiging en worden de workouts meteen gekoppeld.
create or replace function public.together_invite(p_session text, p_start bigint, p_end bigint, p_name text, p_friends uuid[])
returns int
language plpgsql volatile security definer set search_path = '' as $$
declare
  me uuid := auth.uid();
  f uuid;
  n int := 0;
  pend_id bigint;
begin
  if me is null then
    raise exception 'together: niet ingelogd' using errcode = '42501';
  end if;
  if p_session is null or char_length(p_session) not between 1 and 100
     or p_start is null or p_end is null or p_start <= 0 or p_end < p_start or p_end - p_start > 86400000 then
    raise exception 'together: ongeldige workout' using errcode = '22023';
  end if;
  if coalesce(array_length(p_friends, 1), 0) > 10 then
    raise exception 'together: te veel vrienden' using errcode = '22023';
  end if;
  if (select count(*) from public.together g where g.a_user = me and g.status = 'pending') >= 50 then
    raise exception 'together: te veel open verzoeken' using errcode = '54000';
  end if;
  for f in select distinct x from unnest(p_friends) as x loop
    continue when f is null or f = me or not public.is_friend(f);
    continue when exists (
      select 1 from public.together g
      where (g.a_user = me and g.a_session = p_session and g.b_user = f)
         or (g.b_user = me and g.b_session = p_session and g.a_user = f)
    );
    select g.id into pend_id from public.together g
    where g.a_user = f and g.b_user = me and g.status = 'pending' and g.a_start < p_end and g.a_end > p_start
    order by g.created_at desc limit 1;
    if pend_id is not null then
      update public.together g
      set b_session = p_session, b_start = p_start, b_end = p_end, b_name = left(p_name, 100), status = 'accepted', accepted_at = now()
      where g.id = pend_id;
    else
      insert into public.together (a_user, a_session, a_start, a_end, a_name, b_user)
      values (me, p_session, p_start, p_end, left(p_name, 100), f)
      on conflict do nothing;
    end if;
    pend_id := null;
    n := n + 1;
  end loop;
  return n;
end $$;

-- Verzoek beantwoorden: bevestigen met je eigen workout, of afwijzen
create or replace function public.together_answer(p_id bigint, p_accept boolean, p_session text default null,
  p_start bigint default null, p_end bigint default null, p_name text default null)
returns boolean
language plpgsql volatile security definer set search_path = '' as $$
declare
  me uuid := auth.uid();
begin
  if me is null then
    return false;
  end if;
  if not coalesce(p_accept, false) then
    delete from public.together g where g.id = p_id and g.b_user = me and g.status = 'pending';
    return false;
  end if;
  if p_session is null or char_length(p_session) not between 1 and 100
     or p_start is null or p_end is null or p_start <= 0 or p_end < p_start or p_end - p_start > 86400000 then
    raise exception 'together: ongeldige workout' using errcode = '22023';
  end if;
  update public.together g
  set b_session = p_session, b_start = p_start, b_end = p_end, b_name = left(p_name, 100), status = 'accepted', accepted_at = now()
  where g.id = p_id and g.b_user = me and g.status = 'pending' and public.is_friend(g.a_user)
    and not exists (
      select 1 from public.together h
      where h.id <> g.id and h.status = 'accepted'
        and ((h.a_user = me and h.a_session = p_session and h.b_user = g.a_user)
          or (h.b_user = me and h.b_session = p_session and h.a_user = g.a_user))
    );
  return found;
end $$;

-- Koppeling (of verzoek) weghalen; kan door allebei
create or replace function public.together_remove(p_id bigint) returns boolean
language plpgsql volatile security definer set search_path = '' as $$
declare
  me uuid := auth.uid();
begin
  if me is null then
    return false;
  end if;
  delete from public.together g where g.id = p_id and (g.a_user = me or g.b_user = me);
  return found;
end $$;

-- Al jouw koppelingen en verzoeken (gestuurd en ontvangen)
create or replace function public.together_mine()
returns table (id bigint, a_user uuid, a_session text, a_start bigint, a_end bigint, a_name text,
               b_user uuid, b_session text, b_start bigint, b_end bigint, b_name text,
               status text, created_at timestamptz, other_name text)
language sql stable security definer set search_path = '' as $$
  select g.id, g.a_user, g.a_session, g.a_start, g.a_end, g.a_name,
    g.b_user, g.b_session, g.b_start, g.b_end, g.b_name,
    g.status, g.created_at, coalesce(p.display_name, p.username)
  from public.together g
  left join public.profiles p on p.user_id = case when g.a_user = auth.uid() then g.b_user else g.a_user end
  where g.a_user = auth.uid() or g.b_user = auth.uid()
  order by g.created_at desc
  limit 300;
$$;

-- Workouts van vrienden die (flink) overlappen met [p_start, p_end]: "Trainde je samen met Anna?"
create or replace function public.together_suggest(p_start bigint, p_end bigint)
returns table (user_id uuid, session_id text, name text, s_start bigint, s_end bigint)
language sql stable security definer set search_path = '' as $$
  with f as (
    select case when fr.requester = auth.uid() then fr.addressee else fr.requester end as fid
    from public.friendships fr
    where fr.status = 'accepted' and (fr.requester = auth.uid() or fr.addressee = auth.uid())
  ), s as (
    select r.user_id, r.id, r.data ->> 'name' as name,
      (r.data ->> 'start')::bigint as st, (r.data ->> 'end')::bigint as en
    from f
    join public.profiles p on p.user_id = f.fid and coalesce((p.share ->> 'sessions')::boolean, false)
    join public.records r on r.user_id = f.fid and r.kind = 'session'
    where not r.deleted and r.data is not null
      and coalesce((r.data ->> 'imported')::boolean, false) = false
      and jsonb_typeof(r.data -> 'start') = 'number' and jsonb_typeof(r.data -> 'end') = 'number'
  )
  select s.user_id, s.id, s.name, s.st, s.en
  from s
  where p_end > p_start and s.en > s.st
    and least(s.en, p_end) - greatest(s.st, p_start) >= least(15 * 60000, least(s.en - s.st, p_end - p_start) / 2)
  order by least(s.en, p_end) - greatest(s.st, p_start) desc
  limit 20;
$$;

-- ======================================================================
-- 5. Samenvatting per workout voor de kaarten: aantal reacties + met wie samen getraind
-- ======================================================================
create or replace function public.social_summary(p_owners uuid[], p_ids text[])
returns table (owner uuid, session_id text, comments int, partners jsonb)
language sql stable security definer set search_path = '' as $$
  with q as (
    select distinct x.o, x.sid
    from unnest(p_owners, p_ids) with ordinality as x(o, sid, ord)
    where x.ord <= 300 and auth.uid() is not null and (x.o = auth.uid() or public.can_view(x.o, 'session'))
  )
  select q.o, q.sid,
    (select count(*)::int from public.comments c where c.owner = q.o and c.session_id = q.sid),
    coalesce((
      select jsonb_agg(jsonb_build_object('id', t.id, 'user_id', t.pu, 'session_id', t.ps, 'name', coalesce(p.display_name, p.username)) order by t.id)
      from (
        select g.id, g.b_user as pu, g.b_session as ps from public.together g
        where g.status = 'accepted' and g.a_user = q.o and g.a_session = q.sid
        union all
        select g.id, g.a_user, g.a_session from public.together g
        where g.status = 'accepted' and g.b_user = q.o and g.b_session = q.sid
      ) t
      left join public.profiles p on p.user_id = t.pu
    ), '[]'::jsonb)
  from q;
$$;

-- ======================================================================
-- 6. Rechten
-- ======================================================================
revoke all on function public.session_open(uuid, text) from public, anon, authenticated;
revoke all on function public.can_view_as(uuid, uuid) from public, anon, authenticated;
revoke all on function public.push_text(uuid, text, text) from public, anon, authenticated;
revoke all on function public.push_enqueue(uuid, text, text, text, text, text) from public, anon, authenticated;
revoke all on function public.push_claim_queue(int) from public, anon, authenticated;
revoke all on function public.comments_notify() from public, anon, authenticated;
revoke all on function public.kudos_notify() from public, anon, authenticated;

revoke all on function public.push_subscribe(text, text, text, jsonb) from public, anon;
revoke all on function public.push_timers_set(jsonb) from public, anon;
revoke all on function public.comment_add(uuid, text, text, bigint) from public, anon;
revoke all on function public.comment_edit(bigint, text) from public, anon;
revoke all on function public.comment_delete(bigint) from public, anon;
revoke all on function public.comment_like(bigint, boolean) from public, anon;
revoke all on function public.comments_for(uuid, text) from public, anon;
revoke all on function public.comment_inbox(int) from public, anon;
revoke all on function public.together_invite(text, bigint, bigint, text, uuid[]) from public, anon;
revoke all on function public.together_answer(bigint, boolean, text, bigint, bigint, text) from public, anon;
revoke all on function public.together_remove(bigint) from public, anon;
revoke all on function public.together_mine() from public, anon;
revoke all on function public.together_suggest(bigint, bigint) from public, anon;
revoke all on function public.social_summary(uuid[], text[]) from public, anon;

grant execute on function public.push_subscribe(text, text, text, jsonb) to authenticated;
grant execute on function public.push_timers_set(jsonb) to authenticated;
grant execute on function public.comment_add(uuid, text, text, bigint) to authenticated;
grant execute on function public.comment_edit(bigint, text) to authenticated;
grant execute on function public.comment_delete(bigint) to authenticated;
grant execute on function public.comment_like(bigint, boolean) to authenticated;
grant execute on function public.comments_for(uuid, text) to authenticated;
grant execute on function public.comment_inbox(int) to authenticated;
grant execute on function public.together_invite(text, bigint, bigint, text, uuid[]) to authenticated;
grant execute on function public.together_answer(bigint, boolean, text, bigint, bigint, text) to authenticated;
grant execute on function public.together_remove(bigint) to authenticated;
grant execute on function public.together_mine() to authenticated;
grant execute on function public.together_suggest(bigint, bigint) to authenticated;
grant execute on function public.social_summary(uuid[], text[]) to authenticated;

-- ======================================================================
-- 7. Planner: ook de wachtrij; opruimen van oude meldingen en losse reacties/koppelingen
-- ======================================================================
select cron.unschedule(j.jobid) from cron.job j where j.jobname in ('gymbie-push', 'gymbie-push-cleanup', 'gymbie-social-cleanup');
select cron.schedule('gymbie-push', '5 seconds', $job$
  select net.http_post(
    url := 'https://fmnwgjmzfbdbnjvujciw.supabase.co/functions/v1/gymbie-push',
    body := '{}'::jsonb,
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-gymbie-cron', c.cron_key),
    timeout_milliseconds := 15000
  )
  from public.push_config c
  where c.id = 1 and c.public_key is not null
    and (exists (select 1 from public.push_timers t where t.due_at <= now() - interval '2 seconds')
      or exists (select 1 from public.push_queue q where q.sent_at is null));
$job$);
select cron.schedule('gymbie-push-cleanup', '7 * * * *', $job$
  delete from public.push_timers where due_at < now() - interval '1 hour';
  delete from public.push_queue where created_at < now() - interval '2 days';
  delete from cron.job_run_details where end_time < now() - interval '1 day';
$job$);
-- Eén keer per nacht: reacties, kudos en koppelingen bij verwijderde workouts opruimen
select cron.schedule('gymbie-social-cleanup', '17 3 * * *', $job$
  delete from public.comments c where c.created_at < now() - interval '1 hour' and not exists (
    select 1 from public.records r where r.user_id = c.owner and r.kind = 'session' and r.id = c.session_id and not r.deleted);
  delete from public.kudos k where k.created_at < now() - interval '1 hour' and not exists (
    select 1 from public.records r where r.user_id = k.owner and r.kind = 'session' and r.id = k.session_id and not r.deleted);
  delete from public.together g where g.created_at < now() - interval '1 day' and (
    not exists (select 1 from public.records r where r.user_id = g.a_user and r.kind = 'session' and r.id = g.a_session and not r.deleted)
    or (g.b_session is not null and not exists (
      select 1 from public.records r where r.user_id = g.b_user and r.kind = 'session' and r.id = g.b_session and not r.deleted)));
  delete from public.together g where g.status = 'pending' and g.created_at < now() - interval '30 days';
$job$);
