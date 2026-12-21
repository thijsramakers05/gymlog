-- Gymbie 1.25.0: reageren met een emoji op workouts (kudos) en op reacties.
-- Uitvoeren in Supabase → SQL Editor, na kudos.sql en social.sql. Opnieuw uitvoeren kan geen kwaad.
-- Eén reactie per persoon, die je kunt wijzigen. Oudere versies van de app blijven werken:
-- zonder emoji wordt het gewoon 👍.

-- 1. Toegestane emoji's (onbekend → 👍)
create or replace function public.reaction_ok(p text) returns text
language sql immutable set search_path = '' as $$
  select case when p in ('👍', '🔥', '💪', '👏', '😂', '😮', '❤️') then p else '👍' end;
$$;

-- 2. Kolom emoji bij kudos en bij duimpjes op reacties
alter table public.kudos add column if not exists emoji text not null default '👍';
alter table public.comment_likes add column if not exists emoji text not null default '👍';
alter table public.kudos drop constraint if exists kudos_emoji_ok;
alter table public.kudos add constraint kudos_emoji_ok check (emoji in ('👍', '🔥', '💪', '👏', '😂', '😮', '❤️'));
alter table public.comment_likes drop constraint if exists comment_likes_emoji_ok;
alter table public.comment_likes add constraint comment_likes_emoji_ok check (emoji in ('👍', '🔥', '💪', '👏', '😂', '😮', '❤️'));

-- 3. Kudos geven met een emoji (p_on = false: intrekken). Andere emoji = je reactie wijzigen.
drop function if exists public.give_kudos(uuid, text, boolean);
create or replace function public.give_kudos(p_owner uuid, p_session text, p_on boolean default true, p_emoji text default '👍')
returns boolean
language plpgsql volatile security definer set search_path = '' as $$
declare
  me uuid := auth.uid();
  e text := public.reaction_ok(p_emoji);
begin
  if me is null or p_owner is null or p_owner = me then
    return false;
  end if;
  if not coalesce(p_on, true) then
    delete from public.kudos k where k.owner = p_owner and k.session_id = p_session and k.giver = me;
    return false;
  end if;
  if not public.can_view(p_owner, 'session') then
    raise exception 'kudos: geen toegang' using errcode = '42501';
  end if;
  if not exists (
    select 1 from public.records r
    where r.user_id = p_owner and r.kind = 'session' and r.id = p_session and not r.deleted and r.data is not null
  ) then
    raise exception 'kudos: workout niet gevonden' using errcode = 'P0002';
  end if;
  insert into public.kudos (giver, owner, session_id, emoji) values (me, p_owner, p_session, e)
  on conflict (owner, session_id, giver) do update set emoji = excluded.emoji;
  return true;
end $$;

-- 4. Samenvatting per workout: nu ook per emoji het aantal en jouw emoji
drop function if exists public.kudos_summary(uuid[], text[]);
create or replace function public.kudos_summary(p_owners uuid[], p_ids text[])
returns table (owner uuid, session_id text, n int, mine boolean, names text[], emojis jsonb, my_emoji text)
language sql stable security definer set search_path = '' as $$
  with q as (
    select distinct x.o, x.sid
    from unnest(p_owners, p_ids) with ordinality as x(o, sid, ord)
    where x.ord <= 300 and (x.o = auth.uid() or public.can_view(x.o, 'session'))
  ), kk as (
    select k.giver, k.owner, k.session_id, k.created_at, k.emoji
    from q join public.kudos k on k.owner = q.o and k.session_id = q.sid
  )
  select kk.owner, kk.session_id, count(*)::int,
    coalesce(bool_or(kk.giver = auth.uid()), false),
    coalesce(array_agg(coalesce(p.display_name, p.username) order by kk.created_at desc)
      filter (where p.user_id is not null and kk.giver <> auth.uid() and (kk.owner = auth.uid() or public.is_friend(kk.giver))), '{}'),
    (select jsonb_object_agg(e.emoji, e.c)
       from (select k2.emoji, count(*)::int as c from kk k2
             where k2.owner = kk.owner and k2.session_id = kk.session_id group by k2.emoji) e),
    max(kk.emoji) filter (where kk.giver = auth.uid())
  from kk
  left join public.profiles p on p.user_id = kk.giver
  group by kk.owner, kk.session_id;
$$;

-- 5. Kudos die jij kreeg (nieuwste eerst), met emoji
drop function if exists public.kudos_received(int);
create or replace function public.kudos_received(lim int default 50)
returns table (giver uuid, username text, display_name text, session_id text, created_at timestamptz, emoji text)
language sql stable security definer set search_path = '' as $$
  select k.giver, p.username, p.display_name, k.session_id, k.created_at, k.emoji
  from public.kudos k
  left join public.profiles p on p.user_id = k.giver
  where k.owner = auth.uid()
  order by k.created_at desc
  limit least(greatest(coalesce(lim, 50), 1), 300);
$$;

-- 6. Reageren op een reactie met een emoji (niet op je eigen reactie)
drop function if exists public.comment_like(bigint, boolean);
create or replace function public.comment_like(p_id bigint, p_on boolean default true, p_emoji text default '👍')
returns boolean
language plpgsql volatile security definer set search_path = '' as $$
declare
  me uuid := auth.uid();
  e text := public.reaction_ok(p_emoji);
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
  insert into public.comment_likes (comment_id, user_id, emoji) values (p_id, me, e)
  on conflict (comment_id, user_id) do update set emoji = excluded.emoji;
  return true;
end $$;

-- 7. Reacties onder één workout: nu ook per emoji het aantal en jouw emoji
drop function if exists public.comments_for(uuid, text);
create or replace function public.comments_for(p_owner uuid, p_session text)
returns table (id bigint, parent_id bigint, author uuid, name text, username text, reply_to uuid, reply_name text,
               body text, created_at timestamptz, edited_at timestamptz, likes int, liked boolean,
               reactions jsonb, my_emoji text)
language sql stable security definer set search_path = '' as $$
  select c.id, c.parent_id, c.author, coalesce(p.display_name, p.username), p.username,
    c.reply_to, coalesce(rp.display_name, rp.username),
    c.body, c.created_at, c.edited_at,
    (select count(*)::int from public.comment_likes l where l.comment_id = c.id),
    exists (select 1 from public.comment_likes l where l.comment_id = c.id and l.user_id = auth.uid()),
    (select jsonb_object_agg(e.emoji, e.n)
       from (select l.emoji, count(*)::int as n from public.comment_likes l where l.comment_id = c.id group by l.emoji) e),
    (select l.emoji from public.comment_likes l where l.comment_id = c.id and l.user_id = auth.uid())
  from public.comments c
  left join public.profiles p on p.user_id = c.author
  left join public.profiles rp on rp.user_id = c.reply_to
  where c.owner = p_owner and c.session_id = p_session
    and auth.uid() is not null
    and (p_owner = auth.uid() or public.can_view(p_owner, 'session'))
  order by c.created_at, c.id
  limit 500;
$$;

-- 8. Melding: "🔥 Anna reageerde op je workout" (👍 blijft "gaf je kudos")
create or replace function public.push_text(p_user uuid, p_key text, p_name text) returns text
language sql stable security definer set search_path = '' as $$
  select case
    when coalesce((select s.prefs ->> 'lang' from public.push_subs s where s.user_id = p_user order by s.created_at desc limit 1), 'nl') = 'en' then
      case p_key
        when 'comment' then '💬 ' || p_name || ' commented on your workout'
        when 'reply' then '💬 ' || p_name || ' replied to your comment'
        when 'kudos' then '👍 ' || p_name || ' gave you kudos'
        when 'react' then p_name || ' reacted to your workout'
      end
    else
      case p_key
        when 'comment' then '💬 ' || p_name || ' reageerde op je workout'
        when 'reply' then '💬 ' || p_name || ' antwoordde op je reactie'
        when 'kudos' then '👍 ' || p_name || ' gaf je kudos'
        when 'react' then p_name || ' reageerde op je workout'
      end
  end;
$$;

create or replace function public.kudos_notify() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  who text;
  sname text;
  ttl text;
begin
  select coalesce(p.display_name, p.username) into who from public.profiles p where p.user_id = new.giver;
  select r.data ->> 'name' into sname from public.records r
  where r.user_id = new.owner and r.kind = 'session' and r.id = new.session_id;
  if coalesce(new.emoji, '👍') = '👍' then
    ttl := public.push_text(new.owner, 'kudos', coalesce(who, '?'));
  else
    ttl := new.emoji || ' ' || public.push_text(new.owner, 'react', coalesce(who, '?'));
  end if;
  perform public.push_enqueue(new.owner, 'kudos', ttl,
    coalesce(nullif(sname, ''), 'Workout'), '#/session/' || new.session_id, 'k:' || new.giver || ':' || new.session_id);
  return null;
end $$;

-- 9. Rechten
revoke all on function public.reaction_ok(text) from public, anon;
revoke all on function public.give_kudos(uuid, text, boolean, text) from public, anon;
revoke all on function public.kudos_summary(uuid[], text[]) from public, anon;
revoke all on function public.kudos_received(int) from public, anon;
revoke all on function public.comment_like(bigint, boolean, text) from public, anon;
revoke all on function public.comments_for(uuid, text) from public, anon;
revoke all on function public.push_text(uuid, text, text) from public, anon, authenticated;
revoke all on function public.kudos_notify() from public, anon, authenticated;
grant execute on function public.reaction_ok(text) to authenticated;
grant execute on function public.give_kudos(uuid, text, boolean, text) to authenticated;
grant execute on function public.kudos_summary(uuid[], text[]) to authenticated;
grant execute on function public.kudos_received(int) to authenticated;
grant execute on function public.comment_like(bigint, boolean, text) to authenticated;
grant execute on function public.comments_for(uuid, text) to authenticated;

-- PostgREST de nieuwe functies laten zien
notify pgrst, 'reload schema';
