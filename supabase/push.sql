-- Gymbie: pushmeldingen (rusttimer voorbij, te lange pauze tussen sets, testmelding).
-- Uitvoeren in Supabase → SQL Editor, na setup.sql. Opnieuw uitvoeren kan geen kwaad.
--
-- Werking: de app zet per gebruiker "wekkers" (push_timers) via push_timers_set().
-- Elke 5 seconden kijkt pg_cron of er een wekker af is; alleen dan roept hij de
-- Edge Function "gymbie-push" aan. Die pakt de wekkers atomair op (push_claim_due),
-- versleutelt de melding en stuurt hem naar de pushdienst van het toestel (Apple e.d.).
-- De VAPID-sleutels maakt de Edge Function zelf aan en bewaart ze in push_config;
-- niemand hoeft ze te zien of te kopiëren.

create extension if not exists pg_cron;
create extension if not exists pg_net with schema extensions;

-- 1. Instellingen (één rij). Alleen voor de database zelf en de Edge Function.
create table if not exists public.push_config (
  id          int primary key default 1 check (id = 1),
  public_key  text,
  private_jwk jsonb,
  subject     text not null default 'https://gymbie.github.io/',
  cron_key    text not null default replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''),
  created_at  timestamptz not null default now()
);
insert into public.push_config (id) values (1) on conflict (id) do nothing;
alter table public.push_config enable row level security;
revoke all on public.push_config from anon, authenticated;

-- 2. Abonnementen: één per toestel (endpoint = adres bij de pushdienst)
create table if not exists public.push_subs (
  id         bigint generated always as identity primary key,
  user_id    uuid not null references auth.users (id) on delete cascade,
  endpoint   text not null unique,
  p256dh     text not null,
  auth       text not null,
  created_at timestamptz not null default now(),
  last_ok    timestamptz,
  fails      int not null default 0
);
create index if not exists push_subs_user on public.push_subs (user_id);
alter table public.push_subs enable row level security;
revoke all on public.push_subs from anon, authenticated;

-- 3. Wekkers: per gebruiker hooguit één per soort
create table if not exists public.push_timers (
  user_id uuid not null references auth.users (id) on delete cascade,
  kind    text not null check (kind in ('rest', 'pause', 'test')),
  due_at  timestamptz not null,
  title   text not null,
  body    text not null,
  primary key (user_id, kind)
);
create index if not exists push_timers_due on public.push_timers (due_at);
alter table public.push_timers enable row level security;
revoke all on public.push_timers from anon, authenticated;

-- 4. Publieke sleutel voor de app (nodig om je aan te melden voor meldingen)
create or replace function public.push_public_key() returns text
language sql stable security definer set search_path = '' as $$
  select c.public_key from public.push_config c where c.id = 1;
$$;

-- 5. Toestel aanmelden / afmelden
create or replace function public.push_subscribe(p_endpoint text, p_p256dh text, p_auth text) returns boolean
language plpgsql volatile security definer set search_path = '' as $$
declare
  me uuid := auth.uid();
begin
  if me is null then
    raise exception 'push: niet ingelogd' using errcode = '42501';
  end if;
  -- Alleen bekende pushdiensten (zo kan de server nooit naar een willekeurig adres sturen)
  if p_endpoint is null or char_length(p_endpoint) > 1000
     or p_endpoint !~ '^https://([a-z0-9-]+\.)*(push\.apple\.com|fcm\.googleapis\.com|push\.services\.mozilla\.com|notify\.windows\.com)(:443)?/' then
    raise exception 'push: onbekende pushdienst' using errcode = '22023';
  end if;
  if coalesce(p_p256dh, '') !~ '^[A-Za-z0-9_-]{86,87}=?$' or coalesce(p_auth, '') !~ '^[A-Za-z0-9_-]{21,22}(==)?$' then
    raise exception 'push: ongeldige sleutel' using errcode = '22023';
  end if;
  insert into public.push_subs (user_id, endpoint, p256dh, auth)
  values (me, p_endpoint, p_p256dh, p_auth)
  on conflict (endpoint) do update
    set user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth, created_at = now(), fails = 0;
  -- Hooguit 10 toestellen per account
  delete from public.push_subs s
  where s.user_id = me
    and s.id not in (select s2.id from public.push_subs s2 where s2.user_id = me order by s2.created_at desc, s2.id desc limit 10);
  return true;
end $$;

create or replace function public.push_unsubscribe(p_endpoint text) returns void
language plpgsql volatile security definer set search_path = '' as $$
declare
  me uuid := auth.uid();
begin
  if me is null then
    return;
  end if;
  delete from public.push_subs s where s.user_id = me and s.endpoint = p_endpoint;
  if not exists (select 1 from public.push_subs s where s.user_id = me) then
    delete from public.push_timers t where t.user_id = me;
  end if;
end $$;

-- 6. Wekkers zetten of wissen.
-- p = {"rest": {"in": 90, "title": "...", "body": "..."}, "pause": null, ...}
-- object = (opnieuw) zetten over "in" seconden; null = wissen; soort niet genoemd = laten staan.
-- Geeft false terug als dit account geen aangemeld toestel heeft (dan wordt er niets gezet).
drop function if exists public.push_timers_set(jsonb);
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
    if k not in ('rest', 'pause', 'test') then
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

-- 7. Voor de Edge Function: afgelopen wekkers ophalen én meteen weghalen (nooit dubbel).
-- 2 seconden speling: staat de app open, dan heeft die de rusttimer zelf al afgehandeld en gewist.
create or replace function public.push_claim_due(p_limit int default 200)
returns table (uid uuid, kind text, title text, body text)
language sql volatile security definer set search_path = '' as $$
  with due as (
    select t.user_id, t.kind
    from public.push_timers t
    where t.due_at <= clock_timestamp() - interval '2 seconds'
    order by t.due_at
    limit least(greatest(coalesce(p_limit, 200), 1), 1000)
    for update skip locked
  )
  delete from public.push_timers t
  using due d
  where t.user_id = d.user_id and t.kind = d.kind
  returning t.user_id, t.kind, t.title, t.body;
$$;

-- 8. Rechten
revoke all on function public.push_public_key() from public, anon;
revoke all on function public.push_subscribe(text, text, text) from public, anon;
revoke all on function public.push_unsubscribe(text) from public, anon;
revoke all on function public.push_timers_set(jsonb) from public, anon;
revoke all on function public.push_claim_due(int) from public, anon, authenticated;
grant execute on function public.push_public_key() to authenticated;
grant execute on function public.push_subscribe(text, text, text) to authenticated;
grant execute on function public.push_unsubscribe(text) to authenticated;
grant execute on function public.push_timers_set(jsonb) to authenticated;

-- 9. Planner: elke 5 seconden; roept de Edge Function alleen aan als er echt iets af is.
-- De geheime cron_key gaat mee als header en verlaat de database verder nooit.
select cron.unschedule(j.jobid) from cron.job j where j.jobname in ('gymbie-push', 'gymbie-push-cleanup');
select cron.schedule('gymbie-push', '5 seconds', $job$
  select net.http_post(
    url := 'https://fmnwgjmzfbdbnjvujciw.supabase.co/functions/v1/gymbie-push',
    body := '{}'::jsonb,
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-gymbie-cron', c.cron_key),
    timeout_milliseconds := 15000
  )
  from public.push_config c
  where c.id = 1 and c.public_key is not null
    and exists (select 1 from public.push_timers t where t.due_at <= now() - interval '2 seconds');
$job$);
-- Elk uur opruimen: vergeten wekkers en het logboek van de planner
select cron.schedule('gymbie-push-cleanup', '7 * * * *', $job$
  delete from public.push_timers where due_at < now() - interval '1 hour';
  delete from cron.job_run_details where end_time < now() - interval '1 day';
$job$);
