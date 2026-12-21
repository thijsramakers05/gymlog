-- Gymbie 1.26.0: meldingen bij trainingen van vrienden, emoji op jouw reactie, gesprekken die je volgt
-- en een melding bij een nieuwe versie. Uitvoeren in Supabase → SQL Editor, na social.sql en reactions.sql.
-- Opnieuw uitvoeren kan geen kwaad. Daarna de Edge Function gymbie-push opnieuw uitrollen.
-- Let op: social.sql of reactions.sql later nog eens uitvoeren zet push_text, push_subscribe en
-- comments_notify terug naar hun oude versie; voer daarna dit bestand dan ook opnieuw uit.

-- 1. Nieuwe soorten in de wachtrij
alter table public.push_queue drop constraint if exists push_queue_kind_check;
alter table public.push_queue add constraint push_queue_kind_check
  check (kind in ('comment', 'kudos', 'friend', 'thread', 'update'));

-- 2. Voorkeuren per toestel, nu ook friend/thread/update (standaard aan)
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
      'friend', case when jsonb_typeof(p_prefs -> 'friend') = 'boolean' then (p_prefs -> 'friend')::boolean else true end,
      'thread', case when jsonb_typeof(p_prefs -> 'thread') = 'boolean' then (p_prefs -> 'thread')::boolean else true end,
      'update', case when jsonb_typeof(p_prefs -> 'update') = 'boolean' then (p_prefs -> 'update')::boolean else true end,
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

-- 3. Teksten van de meldingen (taal van het laatst aangemelde toestel van de ontvanger)
create or replace function public.push_text(p_user uuid, p_key text, p_name text) returns text
language sql stable security definer set search_path = '' as $$
  select case
    when coalesce((select s.prefs ->> 'lang' from public.push_subs s where s.user_id = p_user order by s.created_at desc limit 1), 'nl') = 'en' then
      case p_key
        when 'comment' then '💬 ' || p_name || ' commented on your workout'
        when 'reply' then '💬 ' || p_name || ' replied to your comment'
        when 'kudos' then '👍 ' || p_name || ' gave you kudos'
        when 'react' then p_name || ' reacted to your workout'
        when 'creact' then p_name || ' reacted to your comment'
        when 'thread_own' then '💬 ' || p_name || ' replied in the conversation on their workout'
        when 'w_gym' then '💪 ' || p_name || ' logged a workout'
        when 'w_run' then '🏃 ' || p_name || ' logged a run'
        when 'w_bike' then '🚴 ' || p_name || ' logged a ride'
        when 'w_swim' then '🏊 ' || p_name || ' logged a swim'
      end
    else
      case p_key
        when 'comment' then '💬 ' || p_name || ' reageerde op je workout'
        when 'reply' then '💬 ' || p_name || ' antwoordde op je reactie'
        when 'kudos' then '👍 ' || p_name || ' gaf je kudos'
        when 'react' then p_name || ' reageerde op je workout'
        when 'creact' then p_name || ' reageerde op jouw reactie'
        when 'thread_own' then '💬 ' || p_name || ' reageerde in het gesprek onder de eigen workout'
        when 'w_gym' then '💪 ' || p_name || ' heeft een training gelogd'
        when 'w_run' then '🏃 ' || p_name || ' heeft een hardloopsessie gelogd'
        when 'w_bike' then '🚴 ' || p_name || ' heeft een fietssessie gelogd'
        when 'w_swim' then '🏊 ' || p_name || ' heeft een zwemsessie gelogd'
      end
  end;
$$;

-- "Anna reageerde ook op de workout van Bob" (twee namen)
create or replace function public.push_thread_text(p_user uuid, p_who text, p_owner text) returns text
language sql stable security definer set search_path = '' as $$
  select case
    when coalesce((select s.prefs ->> 'lang' from public.push_subs s where s.user_id = p_user order by s.created_at desc limit 1), 'nl') = 'en'
    then '💬 ' || p_who || ' also commented on ' || p_owner || '''s workout'
    else '💬 ' || p_who || ' reageerde ook op de workout van ' || p_owner
  end;
$$;

-- 4. Bij welke vrienden wil je een melding als ze een training loggen (het belletje)
create table if not exists public.workout_alerts (
  user_id    uuid not null references auth.users (id) on delete cascade,  -- wie de melding krijgt
  friend_id  uuid not null references auth.users (id) on delete cascade,  -- wiens trainingen
  created_at timestamptz not null default now(),
  primary key (user_id, friend_id),
  check (user_id <> friend_id)
);
create index if not exists workout_alerts_friend on public.workout_alerts (friend_id);
alter table public.workout_alerts enable row level security;
revoke all on public.workout_alerts from anon, authenticated;

create or replace function public.workout_alerts_mine() returns setof uuid
language sql stable security definer set search_path = '' as $$
  select a.friend_id from public.workout_alerts a where a.user_id = auth.uid();
$$;

create or replace function public.workout_alert_set(p_friend uuid, p_on boolean default true) returns boolean
language plpgsql volatile security definer set search_path = '' as $$
declare
  me uuid := auth.uid();
begin
  if me is null then
    raise exception 'alerts: niet ingelogd' using errcode = '42501';
  end if;
  if not coalesce(p_on, true) then
    delete from public.workout_alerts a where a.user_id = me and a.friend_id = p_friend;
    return false;
  end if;
  if p_friend is null or p_friend = me or not public.is_friend(p_friend) then
    raise exception 'alerts: geen vriend' using errcode = '42501';
  end if;
  if (select count(*) from public.workout_alerts a where a.user_id = me) >= 200 then
    raise exception 'alerts: te veel' using errcode = '54000';
  end if;
  insert into public.workout_alerts (user_id, friend_id) values (me, p_friend) on conflict do nothing;
  return true;
end $$;

-- 5. Melding als een vriend een training logt (alleen nieuwe, afgeronde trainingen van de afgelopen 24 uur)
create or replace function public.workout_notify() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  who text;
  k text;
  e double precision;
  r record;
begin
  begin
    if new.deleted or new.data is null or coalesce(new.data ->> 'imported', '') = 'true' then
      return null;
    end if;
    -- Was hij al afgerond (een wijziging achteraf)? Dan geen nieuwe melding.
    if tg_op = 'UPDATE' and not old.deleted and old.data is not null and (old.data ->> 'end') is not null then
      return null;
    end if;
    if coalesce(new.data ->> 'end', '') !~ '^[0-9]{10,14}(\.[0-9]+)?$' then
      return null;
    end if;
    e := (new.data ->> 'end')::double precision;
    if to_timestamp(e / 1000) < now() - interval '24 hours' or to_timestamp(e / 1000) > now() + interval '1 hour' then
      return null;
    end if;
    if not exists (select 1 from public.workout_alerts a where a.friend_id = new.user_id) then
      return null;
    end if;
    select coalesce(p.display_name, p.username) into who from public.profiles p where p.user_id = new.user_id;
    k := case when new.data ->> 'kind' = 'cardio'
      then 'w_' || case when new.data ->> 'sport' in ('bike', 'swim') then new.data ->> 'sport' else 'run' end
      else 'w_gym' end;
    for r in select a.user_id from public.workout_alerts a where a.friend_id = new.user_id order by a.created_at limit 200 loop
      if public.can_view_as(r.user_id, new.user_id) then
        perform public.push_enqueue(r.user_id, 'friend', public.push_text(r.user_id, k, coalesce(who, '?')), '',
          '#/fsession/' || new.user_id || '/' || new.id, 'w:' || new.user_id || ':' || new.id);
      end if;
    end loop;
  exception when others then
    -- Een melding mag het opslaan van een workout nooit tegenhouden
    raise warning 'workout_notify: %', sqlerrm;
  end;
  return null;
end $$;
drop trigger if exists records_workout_notify on public.records;
create trigger records_workout_notify after insert or update on public.records
  for each row when (new.kind = 'session') execute function public.workout_notify();

-- 6. Melding als iemand met een emoji op jouw reactie reageert (valt onder "Reacties")
create or replace function public.comment_like_notify() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  c record;
  who text;
begin
  begin
    select x.owner, x.session_id, x.author, x.body into c from public.comments x where x.id = new.comment_id;
    if not found or c.author = new.user_id then
      return null;
    end if;
    if c.author <> c.owner and not public.can_view_as(c.author, c.owner) then
      return null;
    end if;
    select coalesce(p.display_name, p.username) into who from public.profiles p where p.user_id = new.user_id;
    perform public.push_enqueue(c.author, 'comment',
      coalesce(new.emoji, '👍') || ' ' || public.push_text(c.author, 'creact', coalesce(who, '?')),
      left(regexp_replace(c.body, '\s+', ' ', 'g'), 140),
      case when c.author = c.owner then '#/session/' || c.session_id else '#/fsession/' || c.owner || '/' || c.session_id end,
      'cl:' || new.user_id || ':' || new.comment_id);
  exception when others then
    raise warning 'comment_like_notify: %', sqlerrm;
  end;
  return null;
end $$;
drop trigger if exists comment_likes_notify on public.comment_likes;
create trigger comment_likes_notify after insert on public.comment_likes
  for each row execute function public.comment_like_notify();

-- 7. Nieuwe reactie: eigenaar en aangesprokene zoals altijd, nu ook iedereen die al meepraatte ("thread")
create or replace function public.comments_notify() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  who text;
  oname text;
  snippet text := left(regexp_replace(new.body, '\s+', ' ', 'g'), 140);
  r record;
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
  begin
    select coalesce(p.display_name, p.username) into oname from public.profiles p where p.user_id = new.owner;
    for r in
      select distinct c.author as uid from public.comments c
      where c.owner = new.owner and c.session_id = new.session_id and c.id <> new.id
        and c.author <> new.author and c.author <> new.owner and c.author is distinct from new.reply_to
      limit 20
    loop
      if public.can_view_as(r.uid, new.owner) then
        perform public.push_enqueue(r.uid, 'thread',
          case when new.author = new.owner then public.push_text(r.uid, 'thread_own', who)
               else public.push_thread_text(r.uid, who, coalesce(oname, '?')) end,
          snippet, '#/fsession/' || new.owner || '/' || new.session_id, null);
      end if;
    end loop;
  exception when others then
    raise warning 'comments_notify thread: %', sqlerrm;
  end;
  return null;
end $$;

-- 8. Updatemelding: de Edge Function kijkt elke 10 minuten naar de live versie en roept push_announce aan
alter table public.push_config add column if not exists last_version text;
alter table public.push_config add column if not exists version_checked_at timestamptz;
update public.push_config set last_version = '1.25.0' where id = 1 and last_version is null;

create or replace function public.push_announce(p_version text, p_nl text, p_en text) returns int
language plpgsql volatile security definer set search_path = '' as $$
declare
  r record;
  n int := 0;
  en boolean;
begin
  if coalesce(p_version, '') !~ '^[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}$' then
    raise exception 'announce: ongeldige versie' using errcode = '22023';
  end if;
  update public.push_config set last_version = p_version where id = 1;
  for r in select distinct s.user_id from public.push_subs s loop
    en := coalesce((select s.prefs ->> 'lang' from public.push_subs s where s.user_id = r.user_id order by s.created_at desc limit 1), 'nl') = 'en';
    perform public.push_enqueue(r.user_id, 'update',
      case when en then 'Gymbie ' || p_version || ' is here' else 'Gymbie ' || p_version || ' is er' end,
      left(coalesce(case when en then p_en else p_nl end, ''), 200), '#/', 'u:' || p_version);
    n := n + 1;
  end loop;
  return n;
end $$;

-- 9. Rechten
revoke all on function public.push_subscribe(text, text, text, jsonb) from public, anon;
grant execute on function public.push_subscribe(text, text, text, jsonb) to authenticated;
revoke all on function public.push_text(uuid, text, text) from public, anon, authenticated;
revoke all on function public.push_thread_text(uuid, text, text) from public, anon, authenticated;
revoke all on function public.workout_alerts_mine() from public, anon;
revoke all on function public.workout_alert_set(uuid, boolean) from public, anon;
grant execute on function public.workout_alerts_mine() to authenticated;
grant execute on function public.workout_alert_set(uuid, boolean) to authenticated;
revoke all on function public.workout_notify() from public, anon, authenticated;
revoke all on function public.comment_like_notify() from public, anon, authenticated;
revoke all on function public.comments_notify() from public, anon, authenticated;
revoke all on function public.push_announce(text, text, text) from public, anon, authenticated;

-- 10. Planner: zelfde als in social.sql, maar roept de Edge Function ook aan als de laatste versiecheck
--     meer dan 10 minuten geleden is (anders draait de updatecheck alleen als er toevallig een melding klaarstaat)
select cron.unschedule(j.jobid) from cron.job j where j.jobname = 'gymbie-push';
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
      or exists (select 1 from public.push_queue q where q.sent_at is null)
      or c.version_checked_at is null or c.version_checked_at < now() - interval '10 minutes');
$job$);

notify pgrst, 'reload schema';
