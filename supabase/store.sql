-- Gymbie: klaar voor de Garmin-winkel (1.34.0)
-- Uitvoeren in Supabase → SQL Editor, na watch.sql, watch-live.sql, social.sql en notify.sql. Opnieuw uitvoeren kan geen kwaad.
-- Onderaan staat een zelftest die zichzelf terugdraait. Gaat daar iets mis, dan wordt niets van dit bestand bewaard.
--
-- 1. Horloge koppelen kan nu met elk account, niet alleen met accounts in watch_testers. Wel moet je eerst toestemming
--    geven dat je horloge trainingen en hartslag naar Gymbie stuurt (watch_links.consent_at).
-- 2. Reacties melden: iedereen die een reactie kan zien, kan hem melden. De melding staat in comment_reports,
--    te bekijken in Supabase → Table Editor. Beheerders (gymbie_admins) krijgen een pushmelding zonder de tekst erin.

-- ======================================================================
-- 1. Horloge koppelen voor iedereen
-- ======================================================================
alter table public.watch_links add column if not exists consent_at timestamptz;

-- Meer codes tegelijk (was 50). Met 500 codes van 6 cijfers en 10 pogingen per uur blijft gokken kansloos.
create or replace function public.watch_start(p_version int default 1) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  k text := encode(extensions.gen_random_bytes(24), 'hex');
  c text;
begin
  delete from public.watch_codes p where p.expires_at < now();
  if (select count(*) from public.watch_codes) >= 500 then
    return jsonb_build_object('state', 'busy');
  end if;
  for i in 1..10 loop
    c := lpad(((('x' || encode(extensions.gen_random_bytes(4), 'hex'))::bit(32)::bigint) % 1000000)::text, 6, '0');
    insert into public.watch_codes (code, key_hash)
      values (c, encode(extensions.digest(k, 'sha256'), 'hex'))
      on conflict do nothing;
    if found then
      return jsonb_build_object('state', 'waiting', 'code', c, 'key', k);
    end if;
  end loop;
  return jsonb_build_object('state', 'busy');
end $$;

-- Code bevestigen (ingelogd). p_ok = toestemming; zonder toestemming gebeurt er niets en blijft de code geldig.
drop function if exists public.watch_confirm(text);
create or replace function public.watch_confirm(p_code text, p_ok boolean default false) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  me uuid := auth.uid();
  n int;
  h text;
begin
  if me is null then raise exception 'not logged in' using errcode = '28000'; end if;
  if not coalesce(p_ok, false) then return jsonb_build_object('state', 'need_ok'); end if;
  insert into public.watch_links (user_id) values (me) on conflict do nothing;
  update public.watch_links b
    set tries = case when b.tries_from < now() - interval '1 hour' then 1 else b.tries + 1 end,
        tries_from = case when b.tries_from < now() - interval '1 hour' then now() else b.tries_from end
    where b.user_id = me
    returning b.tries into n;
  if n > 10 then return jsonb_build_object('state', 'too_often'); end if;

  delete from public.watch_codes p
    where p.code = regexp_replace(coalesce(p_code, ''), '\D', '', 'g') and p.expires_at > now()
    returning p.key_hash into h;
  if h is null then return jsonb_build_object('state', 'unknown_code'); end if;

  update public.watch_links b
    set key_hash = h, paired_at = now(), consent_at = now(), last_seen = null, rev = null, days = null, pages = null, plan_at = null, tries = 0
    where b.user_id = me;
  return jsonb_build_object('state', 'paired');
end $$;

-- Stand van de koppeling. open = iedereen mag koppelen (Gymbie van vóór 1.34.0 kijkt alleen naar allowed).
create or replace function public.watch_status() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  me uuid := auth.uid();
  l public.watch_links%rowtype;
begin
  if me is null then raise exception 'not logged in' using errcode = '28000'; end if;
  select * into l from public.watch_links x where x.user_id = me and x.key_hash is not null;
  return jsonb_build_object(
    'allowed', exists (select 1 from public.watch_testers x where x.user_id = me), 'open', true,
    'paired', l.user_id is not null, 'last_seen', l.last_seen, 'rev', l.rev);
end $$;

-- Ontkoppelen trekt ook de toestemming in
create or replace function public.watch_revoke() returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
begin
  if auth.uid() is null then raise exception 'not logged in' using errcode = '28000'; end if;
  update public.watch_links b
    set key_hash = null, paired_at = null, consent_at = null, last_seen = null, rev = null, days = null, pages = null, plan_at = null
    where b.user_id = auth.uid();
  return jsonb_build_object('state', 'revoked');
end $$;

-- ======================================================================
-- 2. Reacties melden
-- ======================================================================
-- Wie een pushmelding krijgt als er iets gemeld is
create table if not exists public.gymbie_admins (
  user_id uuid primary key references auth.users (id) on delete cascade,
  added_at timestamptz not null default now()
);

-- De tekst wordt meebewaard, want de schrijver kan de reactie daarna nog wijzigen of weghalen. Na 180 dagen weg.
create table if not exists public.comment_reports (
  id bigint generated always as identity primary key,
  created_at timestamptz not null default now(),
  reason text not null check (reason in ('rude', 'spam', 'unsafe', 'other')),
  body text not null,
  comment_id bigint references public.comments (id) on delete set null,
  author uuid references auth.users (id) on delete set null,
  reporter uuid references auth.users (id) on delete set null,
  owner uuid references auth.users (id) on delete set null,
  session_id text,
  handled boolean not null default false,
  unique (reporter, comment_id)
);
alter table public.gymbie_admins enable row level security;
alter table public.comment_reports enable row level security;
revoke all on public.gymbie_admins from public, anon, authenticated;
revoke all on public.comment_reports from public, anon, authenticated;

create or replace function public.comment_report(p_id bigint, p_reason text default 'other') returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  me uuid := auth.uid();
  c record;
  a record;
  en boolean;
begin
  if me is null then raise exception 'not logged in' using errcode = '28000'; end if;
  if coalesce(p_reason, '') not in ('rude', 'spam', 'unsafe', 'other') then
    raise exception 'report: onbekende reden' using errcode = '22023';
  end if;
  select x.id, x.owner, x.session_id, x.author, x.body into c from public.comments x where x.id = p_id;
  if not found then return jsonb_build_object('state', 'gone'); end if;
  if not public.session_open(c.owner, c.session_id) then
    raise exception 'report: geen toegang' using errcode = '42501';
  end if;
  if c.author = me then return jsonb_build_object('state', 'own'); end if;
  if exists (select 1 from public.comment_reports r where r.reporter = me and r.comment_id = p_id) then
    return jsonb_build_object('state', 'reported');
  end if;
  if (select count(*) from public.comment_reports r where r.reporter = me and r.created_at > now() - interval '1 day') >= 20 then
    raise exception 'report: te vaak' using errcode = '54000';
  end if;

  insert into public.comment_reports (reason, body, comment_id, author, reporter, owner, session_id)
    values (p_reason, c.body, c.id, c.author, me, c.owner, c.session_id) on conflict do nothing;
  for a in select x.user_id from public.gymbie_admins x loop
    select coalesce((select s.prefs ->> 'lang' from public.push_subs s where s.user_id = a.user_id order by s.created_at desc limit 1), 'nl') = 'en' into en;
    perform public.push_enqueue(a.user_id, 'comment',
      case when en then '🚩 A comment was reported' else '🚩 Er is een reactie gemeld' end,
      case when en then 'See comment_reports in Supabase' else 'Kijk in Supabase bij comment_reports' end,
      '#/', 'report:' || c.id);
  end loop;
  return jsonb_build_object('state', 'reported');
end $$;

-- Eén keer per nacht: meldingen van meer dan 180 dagen oud wissen (zo staat het ook in privacy.html)
select cron.unschedule(j.jobid) from cron.job j where j.jobname = 'gymbie-report-cleanup';
select cron.schedule('gymbie-report-cleanup', '27 3 * * *', $job$
  delete from public.comment_reports where created_at < now() - interval '180 days';
$job$);

-- ======================================================================
-- 3. Rechten
-- ======================================================================
revoke all on function public.watch_start(int) from public, anon, authenticated;
revoke all on function public.watch_confirm(text, boolean) from public, anon, authenticated;
revoke all on function public.watch_status() from public, anon, authenticated;
revoke all on function public.watch_revoke() from public, anon, authenticated;
revoke all on function public.comment_report(bigint, text) from public, anon, authenticated;
grant execute on function public.watch_start(int) to anon, authenticated;
grant execute on function public.watch_confirm(text, boolean) to authenticated;
grant execute on function public.watch_status() to authenticated;
grant execute on function public.watch_revoke() to authenticated;
grant execute on function public.comment_report(bigint, text) to authenticated;

-- Beheerder: het account dat de horloge-app testte. Alleen als dat er precies één is, anders zelf een rij toevoegen.
insert into public.gymbie_admins (user_id)
  select x.user_id from public.watch_testers x where (select count(*) from public.watch_testers) = 1
  on conflict do nothing;

-- ======================================================================
-- 4. Zelftest met vier nepgebruikers. Alles binnen het binnenste blok wordt teruggedraaid.
-- ======================================================================
do $$
declare
  u1 uuid := gen_random_uuid();  -- eigenaar van de workout
  u2 uuid := gen_random_uuid();  -- schreef de reactie
  u3 uuid := gen_random_uuid();  -- vreemde
  u4 uuid := gen_random_uuid();  -- beheerder
  a jsonb; b jsonb; r jsonb; k text;
  c1 bigint; c2 bigint; n int;
  ok int := 0; total int := 0; fails text := '';
begin
  begin
    insert into auth.users (id, instance_id, aud, role, email)
      select u, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 's' || i || '@selftest.invalid'
      from unnest(array[u1, u2, u3, u4]) with ordinality as x(u, i);
    delete from public.watch_codes;
    delete from public.gymbie_admins;

    -- Ruim boven de oude grens van 50 codes
    for i in 1..60 loop a := public.watch_start(1); end loop;
    k := a ->> 'key';
    total := total + 1;
    if a ->> 'state' = 'waiting' and a ->> 'code' ~ '^\d{6}$' and length(k) = 48 then ok := ok + 1; else fails := fails || ' start'; end if;

    -- Zonder login niet bevestigen, en de oude vorm bestaat niet meer
    perform set_config('request.jwt.claims', '', true);
    total := total + 1;
    begin perform public.watch_confirm(a ->> 'code', true); fails := fails || ' zonderlogin';
    exception when invalid_authorization_specification then
      if to_regprocedure('public.watch_confirm(text)') is null then ok := ok + 1; else fails := fails || ' oudevorm'; end if;
    end;

    -- Zonder toestemming gebeurt er niets
    perform set_config('request.jwt.claims', json_build_object('sub', u1, 'role', 'authenticated')::text, true);
    total := total + 1;
    if public.watch_confirm(a ->> 'code') ->> 'state' = 'need_ok' and public.watch_confirm(a ->> 'code', null) ->> 'state' = 'need_ok'
       and public.watch_sync(k) ->> 'state' = 'waiting' and public.watch_status() ->> 'paired' = 'false' then ok := ok + 1; else fails := fails || ' toestemming'; end if;

    -- Met toestemming wel, ook voor wie geen tester is
    r := public.watch_status();
    b := public.watch_confirm(a ->> 'code', true);
    total := total + 1;
    if r ->> 'allowed' = 'false' and r ->> 'open' = 'true' and b ->> 'state' = 'paired' and public.watch_sync(k) ->> 'state' = 'paired'
       and public.watch_status() ->> 'paired' = 'true'
       and (select x.consent_at is not null from public.watch_links x where x.user_id = u1) then ok := ok + 1; else fails := fails || ' koppelen'; end if;

    -- Ontkoppelen trekt de toestemming in
    perform public.watch_revoke();
    total := total + 1;
    if public.watch_sync(k) ->> 'state' = 'unknown' and (select x.consent_at is null from public.watch_links x where x.user_id = u1)
      then ok := ok + 1; else fails := fails || ' intrekken'; end if;

    -- Te vaak gokken
    for i in 1..11 loop r := public.watch_confirm('abc', true); end loop;
    total := total + 1;
    if r ->> 'state' = 'too_often' then ok := ok + 1; else fails := fails || ' gokken'; end if;

    -- Reacties: u2 schrijft onder een workout van u1
    insert into public.gymbie_admins (user_id) values (u4);
    insert into public.push_subs (user_id, endpoint, p256dh, auth) values (u4, 'https://web.push.apple.com/selftest-' || u4, 'x', 'x');
    insert into public.records (user_id, kind, id, data) values (u1, 'session', 'st1', '{"name":"Push"}');
    insert into public.comments (owner, session_id, author, body) values (u1, 'st1', u2, 'lelijke tekst') returning id into c1;
    insert into public.comments (owner, session_id, author, body) values (u1, 'st1', u1, 'eigen tekst') returning id into c2;

    -- Melden bewaart de tekst, en twee keer melden blijft één melding
    r := public.comment_report(c1, 'rude');
    b := public.comment_report(c1, 'spam');
    select count(*) into n from public.comment_reports x where x.comment_id = c1 and x.reporter = u1 and x.author = u2 and x.body = 'lelijke tekst' and x.reason = 'rude';
    total := total + 1;
    if r ->> 'state' = 'reported' and b ->> 'state' = 'reported' and n = 1
       and (select count(*) from public.comment_reports x where x.reporter = u1) = 1 then ok := ok + 1; else fails := fails || ' melden'; end if;

    -- De beheerder krijgt één melding, zonder de tekst erin
    total := total + 1;
    if (select count(*) from public.push_queue q where q.user_id = u4 and q.dkey = 'report:' || c1 and q.title || q.body not like '%lelijke%') = 1
      then ok := ok + 1; else fails := fails || ' beheerder'; end if;

    -- Eigen reactie, onbekende reactie en onbekende reden
    total := total + 1;
    begin
      if public.comment_report(c2) ->> 'state' = 'own' and public.comment_report(-1) ->> 'state' = 'gone' then
        perform public.comment_report(c1, 'zomaar');
      end if;
      fails := fails || ' reden';
    exception when invalid_parameter_value then ok := ok + 1; end;

    -- Een vreemde kan niets melden
    perform set_config('request.jwt.claims', json_build_object('sub', u3, 'role', 'authenticated')::text, true);
    total := total + 1;
    begin perform public.comment_report(c1, 'rude'); fails := fails || ' vreemde';
    exception when insufficient_privilege then ok := ok + 1; end;

    -- De melding blijft staan als de reactie of het account weg is
    delete from public.comments x where x.id = c1;
    delete from auth.users x where x.id = u2;
    total := total + 1;
    if (select count(*) from public.comment_reports x where x.reporter = u1 and x.body = 'lelijke tekst' and x.comment_id is null and x.author is null) = 1
      then ok := ok + 1; else fails := fails || ' bewaren'; end if;

    -- Rechten
    total := total + 1;
    if has_function_privilege('anon', 'public.watch_start(int)', 'execute')
       and has_function_privilege('authenticated', 'public.watch_confirm(text, boolean)', 'execute')
       and has_function_privilege('authenticated', 'public.comment_report(bigint, text)', 'execute')
       and not has_function_privilege('anon', 'public.watch_confirm(text, boolean)', 'execute')
       and not has_function_privilege('anon', 'public.watch_status()', 'execute')
       and not has_function_privilege('anon', 'public.watch_revoke()', 'execute')
       and not has_function_privilege('anon', 'public.comment_report(bigint, text)', 'execute')
       and not has_table_privilege('anon', 'public.comment_reports', 'select')
       and not has_table_privilege('authenticated', 'public.comment_reports', 'select')
       and not has_table_privilege('authenticated', 'public.gymbie_admins', 'select')
       and not has_table_privilege('authenticated', 'public.gymbie_admins', 'insert')
      then ok := ok + 1; else fails := fails || ' rechten'; end if;

    raise exception using errcode = 'GYM01', message = 'terugdraaien';
  exception when sqlstate 'GYM01' then null;
  end;
  if ok <> total then
    raise exception 'Zelftest mislukt (% van % goed):%. Er is niets bewaard.', ok, total, fails;
  end if;
  perform set_config('gymbie.store', ok || ' van ' || total, false);
end $$;

notify pgrst, 'reload schema';

select 'Klaar voor de winkel. Zelftest: ' || current_setting('gymbie.store') || ' goed. Beheerders voor meldingen: '
  || (select count(*) from public.gymbie_admins) as resultaat;
