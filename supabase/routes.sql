-- Gymbie: routes van buitentrainingen uit Garmin (1.33.0)
-- Uitvoeren in Supabase → SQL Editor, na garmin.sql en hide.sql. Opnieuw uitvoeren kan geen kwaad.
-- Onderaan staat een zelftest die zichzelf terugdraait. Gaat daar iets mis, dan wordt niets van dit bestand bewaard.
--
-- Werking:
--  - De iPhone-opdracht vraagt na het afleveren van de trainingen welke routes Gymbie nog mist (garmin_route_next),
--    haalt die bestanden bij Garmin en levert ze af (garmin_route_drop). Hoogstens 3 per keer.
--  - Het bestand staat hier alleen tot Gymbie de route eruit heeft gelezen; daarna wordt het gewist.
--  - Vrienden zien een route alleen als de eigenaar dat zelf aanzet: profiles.share -> 'route' = "trim" (zonder begin- en
--    eindpunt) of "full" (helemaal). Ontbreekt dat, dan ziet niemand anders iets. Per training gaat data.hide.route voor.

-- 1. Aan of uit, en het postvak voor routebestanden. Ontkoppelen (rij in garmin_codes weg) wist ook dit postvak.
alter table public.garmin_codes add column if not exists routes boolean not null default true;

create table if not exists public.garmin_routes (
  user_id uuid not null references public.garmin_codes (user_id) on delete cascade,
  garmin_id text not null,
  asked int not null default 0,
  asked_at timestamptz,
  file bytea,
  got_at timestamptz,
  note text,
  done_at timestamptz,
  created_at timestamptz not null default now(),
  primary key (user_id, garmin_id)
);
alter table public.garmin_routes enable row level security;
revoke all on public.garmin_routes from anon, authenticated;

-- 2. Hulpjes (alleen voor intern gebruik)
-- Van wie is de ophaalcode in de header?
create or replace function public.garmin_who() returns uuid
language plpgsql stable security definer set search_path = '' as $$
declare
  hdr json := coalesce(nullif(current_setting('request.headers', true), ''), '{}')::json;
  code text := btrim(coalesce(hdr ->> 'x-gymbie-code', ''));
  who uuid;
begin
  if length(code) < 10 or length(code) > 100 then
    raise exception 'Gymbie: ophaalcode ontbreekt' using errcode = '28000';
  end if;
  select g.user_id into who from public.garmin_codes g
    where g.code_hash = encode(extensions.digest(upper(code), 'sha256'), 'hex');
  if who is null then raise exception 'Gymbie: onbekende ophaalcode' using errcode = '28000'; end if;
  return who;
end $$;

-- Getal van 4 bytes, laagste eerst (zo staat het in zip- en .fit-bestanden)
create or replace function public.route_le32(b bytea, i int) returns bigint
language sql immutable set search_path = '' as $$
  select get_byte(b, i)::bigint + get_byte(b, i + 1) * 256::bigint + get_byte(b, i + 2) * 65536::bigint + get_byte(b, i + 3) * 16777216::bigint;
$$;

-- Is dit een heel bestand? Een zip (zoals Garmin hem geeft) of een los .fit-bestand; de lengte moet precies kloppen.
create or replace function public.route_file_ok(b bytea) returns boolean
language plpgsql immutable set search_path = '' as $$
declare
  n int := coalesce(octet_length(b), 0);
  e int := n - 22;
begin
  if n < 60 then return false; end if;
  if substring(b from 1 for 4) = '\x504b0304'::bytea then
    return substring(b from e + 1 for 4) = '\x504b0506'::bytea
      and public.route_le32(b, e + 12) + public.route_le32(b, e + 16) = e;
  end if;
  if substring(b from 9 for 4) = '\x2e464954'::bytea then
    return get_byte(b, 0) + public.route_le32(b, 4) + 2 = n;
  end if;
  return false;
end $$;

-- 3. Welke routes mist Gymbie nog? Antwoord: 'Gymbie OK: <nummer> <nummer> …' of 'Gymbie OK: geen'.
--    Alleen trainingen buiten (hardlopen, fietsen, open water) die in Gymbie staan, of die van de laatste 3 dagen zijn.
--    Dezelfde route wordt hoogstens 5 keer gevraagd, met minstens 10 minuten ertussen.
create or replace function public.garmin_route_next(jsonb) returns text
language plpgsql volatile security definer set search_path = '' as $$
declare
  who uuid := public.garmin_who();
  ids text[];
begin
  if not exists (select 1 from public.garmin_codes g where g.user_id = who and g.routes) then return 'Gymbie OK: geen'; end if;
  -- Bestanden die niemand heeft opgehaald
  delete from public.garmin_routes r where r.user_id = who and r.done_at is null and r.created_at < now() - interval '30 days';
  -- Eerst moet Gymbie lezen wat er al klaarstaat
  if (select count(*) from public.garmin_routes r where r.user_id = who and r.file is not null) >= 6 then return 'Gymbie OK: geen'; end if;

  with box as (
    select distinct on (e.a ->> 'activityId') e.a ->> 'activityId' as gid,
      lower(coalesce(e.a #>> '{activityType,typeKey}', '')) as tk,
      case when e.a ->> 'distance' ~ '^[0-9]{1,9}(\.[0-9]+)?$' then (e.a ->> 'distance')::numeric else 0 end as dist,
      case when e.a ->> 'beginTimestamp' ~ '^[0-9]{12,14}(\.[0-9]+)?$' then (e.a ->> 'beginTimestamp')::numeric else 0 end as st
    from public.garmin_inbox i
    cross join lateral jsonb_array_elements(case when jsonb_typeof(i.payload) = 'array' then i.payload else '[]'::jsonb end) as e(a)
    where i.user_id = who and i.kind = 'acts'
    order by e.a ->> 'activityId', i.id desc
  ), own as (
    select r.data ->> 'garminId' as gid, r.data ->> 'sport' as sport, bool_or(r.data ? 'route') as klaar,
      max(case when r.data ->> 'dist' ~ '^[0-9]{1,9}(\.[0-9]+)?$' then (r.data ->> 'dist')::numeric else 0 end) as dist
    from public.records r
    where r.user_id = who and r.kind = 'session' and not r.deleted and r.data ->> 'kind' = 'cardio' and r.data ? 'garminId'
    group by 1, 2
  ), cand as (
    select b.gid from box b
    where b.tk ~ '(run|cycl|bik|ride|open_water)' and b.tk !~ '(virtual|indoor|treadmill|spin|motor)' and b.dist > 500
      and (b.st > extract(epoch from now() - interval '3 days') * 1000 or exists (select 1 from own o where o.gid = b.gid))
    union
    select o.gid from own o
    where o.sport in ('run', 'bike') and o.dist > 500 and not exists (select 1 from box b where b.gid = o.gid)
  ), pick as (
    select c.gid from cand c
    left join public.garmin_routes r on r.user_id = who and r.garmin_id = c.gid
    where c.gid ~ '^[0-9]{6,20}$'
      and not exists (select 1 from own o where o.gid = c.gid and o.klaar)
      and (r.garmin_id is null or (r.done_at is null and r.file is null and r.asked < 5
           and (r.asked_at is null or r.asked_at < now() - interval '10 minutes')))
    order by coalesce(r.asked, 0), length(c.gid) desc, c.gid desc
    limit 3
  ), put as (
    insert into public.garmin_routes as t (user_id, garmin_id, asked, asked_at)
      select who, p.gid, 1, now() from pick p
      on conflict (user_id, garmin_id) do update set asked = t.asked + 1, asked_at = now()
      returning t.garmin_id
  )
  select array_agg(put.garmin_id order by length(put.garmin_id) desc, put.garmin_id desc) into ids from put;
  return 'Gymbie OK: ' || coalesce(array_to_string(ids, ' '), 'geen');
end $$;

-- 4. Routebestand afleveren: de body is het bestand zelf (Content-Type: application/octet-stream), het nummer van de
--    training staat in de header x-gymbie-route. Alleen nummers waar Gymbie zelf om vroeg.
--    Geen fout gooien als het bestand niet klopt: dan zou de aantekening daarover ook worden teruggedraaid.
create or replace function public.garmin_route_drop(bytea) returns text
language plpgsql volatile security definer set search_path = '' as $$
declare
  who uuid := public.garmin_who();
  gid text := btrim(coalesce((coalesce(nullif(current_setting('request.headers', true), ''), '{}')::json) ->> 'x-gymbie-route', ''));
  n int := coalesce(octet_length($1), 0);
  r public.garmin_routes;
  wat text;
begin
  if gid !~ '^[0-9]{6,20}$' then raise exception 'Gymbie: nummer van de training ontbreekt' using errcode = '22023'; end if;
  select * into r from public.garmin_routes x where x.user_id = who and x.garmin_id = gid for update;
  if r.garmin_id is null or r.asked = 0 or r.done_at is not null then return 'Gymbie OK: deze route is niet nodig'; end if;
  if n > 8 * 1024 * 1024 then
    update public.garmin_routes x set done_at = now(), note = 'te groot: ' || n || ' bytes' where x.user_id = who and x.garmin_id = gid;
    return 'Gymbie OK: bestand te groot';
  end if;
  if public.route_file_ok($1) then
    update public.garmin_routes x set file = $1, got_at = now(), note = null where x.user_id = who and x.garmin_id = gid;
    return 'Gymbie OK: route heel ontvangen, ' || round(n / 1024.0) || ' KB';
  end if;
  wat := n || ' bytes, begint met ' || coalesce(nullif(left(encode(substring($1 from 1 for 60), 'escape'), 90), ''), 'niets');
  update public.garmin_routes x set note = wat, done_at = case when x.asked >= 3 then now() end where x.user_id = who and x.garmin_id = gid;
  return 'Gymbie: geen heel routebestand (' || wat || ')';
end $$;

-- 5. Voor de app (ingelogd): bestanden lezen, afvinken, aan/uit
create or replace function public.garmin_route_files() returns table (garmin_id text, file text)
language sql stable security definer set search_path = '' as $$
  select r.garmin_id, translate(encode(r.file, 'base64'), E'\n', '')
  from public.garmin_routes r
  where r.user_id = auth.uid() and r.file is not null
  order by length(r.garmin_id) desc, r.garmin_id desc
  limit 2;
$$;

create or replace function public.garmin_route_done(p_id text) returns void
language sql volatile security definer set search_path = '' as $$
  update public.garmin_routes r set file = null, note = null, done_at = now() where r.user_id = auth.uid() and r.garmin_id = p_id;
$$;

create or replace function public.garmin_routes_set(p_on boolean) returns void
language plpgsql volatile security definer set search_path = '' as $$
begin
  if auth.uid() is null then raise exception 'not logged in' using errcode = '28000'; end if;
  update public.garmin_codes g set routes = coalesce(p_on, false) where g.user_id = auth.uid();
  if not coalesce(p_on, false) then delete from public.garmin_routes r where r.user_id = auth.uid() and r.done_at is null; end if;
end $$;

create or replace function public.garmin_routes_status() returns table (is_on boolean, waiting int, last_got timestamptz)
language sql stable security definer set search_path = '' as $$
  select g.routes,
    (select count(*)::int from public.garmin_routes r where r.user_id = g.user_id and r.file is not null),
    (select max(r.got_at) from public.garmin_routes r where r.user_id = g.user_id)
  from public.garmin_codes g where g.user_id = auth.uid();
$$;

-- 6. De training zoals een vriend hem mag zien (zelfde functie staat in hide.sql: houd ze gelijk).
--    De route gaat alleen mee als de eigenaar dat aanzette, en nooit als de afstand verborgen is (die is uit de lijn te meten).
create or replace function public.strip_hidden(d jsonb, share jsonb) returns jsonb
language plpgsql immutable set search_path = '' as $$
declare
  p boolean := public.stat_hidden(d, share, 'pace');
  ds boolean := public.stat_hidden(d, share, 'dist');
  h boolean := public.stat_hidden(d, share, 'hr');
  c boolean := public.stat_hidden(d, share, 'kcal');
  keep text[] := array['id', 'kind', 'sport', 'name', 'start', 'gymId', 'templateId', 'items', 'feel', 'note', 'imported', 'src'];
  rs text := case when share ->> 'route' in ('trim', 'full') then share ->> 'route' end;
  rh jsonb := d -> 'hide' -> 'route';
  line jsonb;
  r jsonb;
begin
  if d ->> 'kind' is distinct from 'cardio' then return d; end if;
  rs := case when ds or rh = 'true'::jsonb then null when rh = 'false'::jsonb then coalesce(rs, 'trim') else rs end;
  line := case rs when 'full' then d -> 'route' when 'trim' then d -> 'routeCut' end;
  if not (p or ds or h or c) then
    r := d - array['hide', 'route', 'routeCut'];
  else
    if not p then keep := keep || array['end', 'testPace']; end if;
    if not ds then keep := keep || array['dist']; end if;
    if not p and not ds then keep := keep || array['goal', 'ep']; end if;
    if not h then keep := keep || array['hr', 'hrMax']; end if;
    if not c then keep := keep || array['kcal']; end if;
    select coalesce(jsonb_object_agg(e.key, e.value), '{}'::jsonb) into r from jsonb_each(d) e where e.key = any (keep);
    if p then r := r || jsonb_build_object('end', d -> 'start'); end if;
  end if;
  if jsonb_typeof(line) = 'string' then r := r || jsonb_build_object('route', line); end if;
  return r;
end $$;

-- 7. Rechten
revoke all on function public.garmin_who() from public, anon, authenticated;
revoke all on function public.route_le32(bytea, int) from public, anon, authenticated;
revoke all on function public.route_file_ok(bytea) from public, anon, authenticated;
revoke all on function public.strip_hidden(jsonb, jsonb) from public, anon, authenticated;
revoke all on function public.garmin_route_next(jsonb) from public;
revoke all on function public.garmin_route_drop(bytea) from public;
revoke all on function public.garmin_route_files() from public, anon;
revoke all on function public.garmin_route_done(text) from public, anon;
revoke all on function public.garmin_routes_set(boolean) from public, anon;
revoke all on function public.garmin_routes_status() from public, anon;
grant execute on function public.garmin_route_next(jsonb) to anon, authenticated;
grant execute on function public.garmin_route_drop(bytea) to anon, authenticated;
grant execute on function public.garmin_route_files() to authenticated;
grant execute on function public.garmin_route_done(text) to authenticated;
grant execute on function public.garmin_routes_set(boolean) to authenticated;
grant execute on function public.garmin_routes_status() to authenticated;

-- 8. Zelftest met twee nepgebruikers: u1 traint, u2 is een vriend. Alles in het binnenste blok wordt teruggedraaid.
do $$
declare
  u1 uuid := gen_random_uuid();
  u2 uuid := gen_random_uuid();
  nu bigint := (floor(extract(epoch from now())) * 1000)::bigint;
  zip bytea := '\x504b0304'::bytea || decode(repeat('00', 66), 'hex') || '\x504b0102'::bytea || decode(repeat('00', 42), 'hex')
    || '\x504b05060000000001000100'::bytea || '\x2e000000'::bytea || '\x46000000'::bytea || '\x0000'::bytea;
  fit bytea := '\x0e200000'::bytea || '\x40000000'::bytea || '\x2e464954'::bytea || decode(repeat('00', 68), 'hex');
  c1 text; a text; b text; run jsonb; d jsonb; e jsonb; n int;
  ok int := 0; total int := 0; fails text := '';
begin
  begin
    insert into auth.users (id, instance_id, aud, role, email) values
      (u1, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'r1@selftest.invalid'),
      (u2, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'r2@selftest.invalid');
    insert into public.profiles (user_id, username) values
      (u1, 'zt_' || left(replace(u1::text, '-', ''), 12)), (u2, 'zt_' || left(replace(u2::text, '-', ''), 12));
    insert into public.friendships (requester, addressee, status, accepted_at) values (u1, u2, 'accepted', now());
    perform set_config('request.jwt.claims', json_build_object('sub', u1, 'role', 'authenticated')::text, true);
    c1 := public.garmin_code_new();
    perform set_config('request.headers', json_build_object('x-gymbie-code', c1, 'x-gymbie-kind', 'acts')::text, true);

    -- Een heel bestand is een zip of .fit waarvan de lengte precies klopt
    total := total + 1;
    if public.route_file_ok(zip) and public.route_file_ok(fit) and not public.route_file_ok(substring(zip from 1 for 137)) and not public.route_file_ok(zip || '\x00'::bytea)
       and not public.route_file_ok(substring(zip from 1 for 40) || substring(zip from 42)) and not public.route_file_ok(substring(fit from 1 for 40) || substring(fit from 42))
       and not public.route_file_ok(fit || '\x00'::bytea) and not public.route_file_ok('\x'::bytea) and not public.route_file_ok(null)
       and not public.route_file_ok(convert_to('{"message":"Not Found"}' || repeat(' ', 80), 'utf8')) then ok := ok + 1; else fails := fails || ' heel'; end if;

    -- Trainingen afleveren: buiten en nieuw telt; binnen, virtueel, kracht, te kort en oud (niet in Gymbie) niet
    a := public.garmin_drop(jsonb_build_object('gymbie', jsonb_build_array(
      jsonb_build_object('activityId', 90000000011, 'beginTimestamp', nu - 3600000, 'distance', 4641.86, 'startLatitude', 1.5, 'activityType', '{"typeKey": "running"}'::jsonb),
      jsonb_build_object('activityId', 90000000012, 'beginTimestamp', nu - 3600000, 'distance', 30300, 'activityType', '{"typeKey": "virtual_ride"}'::jsonb),
      jsonb_build_object('activityId', 90000000013, 'beginTimestamp', nu - 3600000, 'distance', 9000, 'activityType', '{"typeKey": "indoor_cycling"}'::jsonb),
      jsonb_build_object('activityId', 90000000014, 'beginTimestamp', nu - 3600000, 'activityType', '{"typeKey": "strength_training"}'::jsonb),
      jsonb_build_object('activityId', 90000000015, 'beginTimestamp', nu - 3600000, 'distance', 120, 'activityType', '{"typeKey": "running"}'::jsonb),
      jsonb_build_object('activityId', 90000000001, 'beginTimestamp', nu - 86400000 * 9::bigint, 'distance', 5000, 'activityType', '{"typeKey": "running"}'::jsonb),
      jsonb_build_object('activityId', 90000000002, 'beginTimestamp', nu - 86400000 * 9::bigint, 'distance', 22000, 'activityType', '{"typeKey": "road_biking"}'::jsonb))));
    insert into public.records (user_id, kind, id, data) values
      (u1, 'session', 's2', jsonb_build_object('id', 's2', 'kind', 'cardio', 'sport', 'bike', 'garminId', '90000000002', 'dist', 22000, 'start', nu - 86400000 * 9::bigint, 'end', nu - 86400000 * 9::bigint + 1)),
      (u1, 'session', 's3', jsonb_build_object('id', 's3', 'kind', 'cardio', 'sport', 'run', 'garminId', '80000000003', 'dist', 6000, 'start', nu - 86400000 * 30::bigint, 'end', nu - 86400000 * 30::bigint + 1)),
      (u1, 'session', 's4', jsonb_build_object('id', 's4', 'kind', 'cardio', 'sport', 'run', 'garminId', '80000000004', 'dist', 6000, 'route', 'abc', 'start', 1, 'end', 2)),
      (u1, 'session', 's5', jsonb_build_object('id', 's5', 'kind', 'cardio', 'sport', 'swim', 'garminId', '80000000005', 'dist', 1000, 'start', 1, 'end', 2));
    a := public.garmin_route_next('{}'::jsonb);
    b := public.garmin_route_next('{}'::jsonb);
    total := total + 1;
    if a = 'Gymbie OK: 90000000011 90000000002 80000000003' and b = 'Gymbie OK: geen' then ok := ok + 1; else fails := fails || ' vraag(' || a || ' / ' || b || ')'; end if;

    -- Afleveren: heel bestand bewaard, byte voor byte terug te lezen; kapot bestand niet; ongevraagd nummer niet
    perform set_config('request.headers', json_build_object('x-gymbie-code', lower(c1), 'x-gymbie-route', '90000000011')::text, true);
    a := public.garmin_route_drop(zip);
    select decode(f.file, 'base64') = zip into b from public.garmin_route_files() f where f.garmin_id = '90000000011';
    total := total + 1;
    if a like 'Gymbie OK: route heel ontvangen%' and b = 'true' then ok := ok + 1; else fails := fails || ' heen(' || a || ')'; end if;
    perform set_config('request.headers', json_build_object('x-gymbie-code', c1, 'x-gymbie-route', '90000000002')::text, true);
    a := public.garmin_route_drop(convert_to('{"message":"Not Found"}', 'utf8'));
    select r.note into b from public.garmin_routes r where r.user_id = u1 and r.garmin_id = '90000000002' and r.file is null and r.done_at is null;
    total := total + 1;
    if a not like '%Gymbie OK%' and a like '%23 bytes%Not Found%' and b like '23 bytes%' then ok := ok + 1; else fails := fails || ' kapot(' || a || ')'; end if;
    perform set_config('request.headers', json_build_object('x-gymbie-code', c1, 'x-gymbie-route', '70000000001')::text, true);
    a := public.garmin_route_drop(zip);
    total := total + 1;
    if a = 'Gymbie OK: deze route is niet nodig' and not exists (select 1 from public.garmin_routes r where r.garmin_id = '70000000001') then ok := ok + 1; else fails := fails || ' ongevraagd'; end if;

    -- Opnieuw vragen na 10 minuten, hoogstens 5 keer; wat binnen of klaar is niet meer
    update public.garmin_routes r set asked_at = now() - interval '11 minutes' where r.user_id = u1;
    a := public.garmin_route_next('{}'::jsonb);
    update public.garmin_routes r set asked_at = now() - interval '11 minutes', asked = 5 where r.user_id = u1;
    b := public.garmin_route_next('{}'::jsonb);
    total := total + 1;
    if a = 'Gymbie OK: 90000000002 80000000003' and b = 'Gymbie OK: geen' then ok := ok + 1; else fails := fails || ' opnieuw(' || a || ' / ' || b || ')'; end if;

    -- Afvinken wist het bestand en het komt niet terug
    perform public.garmin_route_done('90000000011');
    update public.garmin_routes r set asked = 1 where r.user_id = u1;
    a := public.garmin_route_next('{}'::jsonb);
    select count(*) into n from public.garmin_routes r where r.user_id = u1 and r.file is not null;
    total := total + 1;
    if n = 0 and a not like '%90000000011%' then ok := ok + 1; else fails := fails || ' afvinken(' || a || ')'; end if;

    -- Uit: niets meer vragen
    perform public.garmin_routes_set(false);
    update public.garmin_routes r set asked_at = null where r.user_id = u1;
    a := public.garmin_route_next('{}'::jsonb);
    total := total + 1;
    if a = 'Gymbie OK: geen' and (select s.is_on from public.garmin_routes_status() s) = false then ok := ok + 1; else fails := fails || ' uit'; end if;
    perform public.garmin_routes_set(true);

    -- Verkeerde of geen code
    n := 0;
    perform set_config('request.headers', json_build_object('x-gymbie-code', 'GYM-000000000000000000000000', 'x-gymbie-route', '90000000011')::text, true);
    begin perform public.garmin_route_drop(zip); exception when sqlstate '28000' then n := n + 1; end;
    begin perform public.garmin_route_next('{}'::jsonb); exception when sqlstate '28000' then n := n + 1; end;
    perform set_config('request.headers', '{}', true);
    begin perform public.garmin_route_drop(zip); exception when sqlstate '28000' then n := n + 1; end;
    total := total + 1;
    if n = 3 then ok := ok + 1; else fails := fails || ' code'; end if;

    -- Vrienden: niets gekozen = geen route
    run := jsonb_build_object('id', 's1', 'kind', 'cardio', 'sport', 'run', 'name', 'Rondje', 'start', nu - 9000000, 'end', nu - 7000000, 'items', '[]'::jsonb, 'dist', 4641, 'hr', 150, 'garminId', '90000000011');
    insert into public.records (user_id, kind, id, data) values (u1, 'session', 's1', run || '{"route": "HELELIJN", "routeCut": "KORTELIJN"}'::jsonb);
    perform set_config('request.jwt.claims', json_build_object('sub', u2, 'role', 'authenticated')::text, true);
    select x.data into d from public.friend_data(u1, array['session']) x where x.id = 's1';
    select x.data into e from public.friend_feed(30) x where x.id = 's1';
    total := total + 1;
    if d = run and e = run then ok := ok + 1; else fails := fails || ' vriend-uit'; end if;
    -- Zonder begin en eind: alleen de korte lijn. Helemaal: de hele lijn.
    update public.profiles p set share = p.share || '{"route": "trim"}'::jsonb where p.user_id = u1;
    select x.data into d from public.friend_data(u1, array['session']) x where x.id = 's1';
    update public.profiles p set share = p.share || '{"route": "full"}'::jsonb where p.user_id = u1;
    select x.data into e from public.friend_feed(30) x where x.id = 's1';
    total := total + 1;
    if d = run || '{"route": "KORTELIJN"}'::jsonb and e = run || '{"route": "HELELIJN"}'::jsonb then ok := ok + 1; else fails := fails || ' vriend-aan'; end if;
    -- Slotje op deze training, of de afstand verborgen: geen route. Hartslag verborgen: route blijft.
    update public.records r set data = r.data || '{"hide": {"route": true}}'::jsonb where r.user_id = u1 and r.id = 's1';
    select x.data into d from public.friend_data(u1, array['session']) x where x.id = 's1';
    update public.records r set data = r.data || '{"hide": {"dist": true}}'::jsonb where r.user_id = u1 and r.id = 's1';
    select x.data into e from public.friend_data(u1, array['session']) x where x.id = 's1';
    total := total + 1;
    if d = run and e::text !~ '(HELELIJN|KORTELIJN|4641)' then ok := ok + 1; else fails := fails || ' vriend-slot'; end if;
    update public.records r set data = r.data || '{"hide": {"hr": true}}'::jsonb where r.user_id = u1 and r.id = 's1';
    select x.data into d from public.friend_data(u1, array['session']) x where x.id = 's1';
    update public.profiles p set share = p.share - 'route' where p.user_id = u1;
    update public.records r set data = r.data || '{"hide": {"route": false}}'::jsonb where r.user_id = u1 and r.id = 's1';
    select x.data into e from public.friend_data(u1, array['session']) x where x.id = 's1';
    total := total + 1;
    if d ->> 'route' = 'HELELIJN' and not d ? 'hr' and not d ? 'routeCut' and e ->> 'route' = 'KORTELIJN' then ok := ok + 1; else fails := fails || ' vriend-los'; end if;

    -- Een vriend kan niet bij het postvak, en ontkoppelen wist het
    n := (select count(*) from public.garmin_route_files()) + (select count(*) from public.garmin_routes_status());
    perform set_config('request.jwt.claims', json_build_object('sub', u1, 'role', 'authenticated')::text, true);
    perform public.garmin_code_revoke();
    total := total + 1;
    if n = 0 and not exists (select 1 from public.garmin_routes r where r.user_id = u1) then ok := ok + 1; else fails := fails || ' postvak'; end if;

    -- Rechten
    total := total + 1;
    if has_function_privilege('anon', 'public.garmin_route_next(jsonb)', 'execute') and has_function_privilege('anon', 'public.garmin_route_drop(bytea)', 'execute')
       and has_function_privilege('authenticated', 'public.garmin_route_files()', 'execute') and has_function_privilege('authenticated', 'public.garmin_route_done(text)', 'execute')
       and not has_function_privilege('anon', 'public.garmin_route_files()', 'execute') and not has_function_privilege('anon', 'public.garmin_route_done(text)', 'execute')
       and not has_function_privilege('anon', 'public.garmin_routes_set(boolean)', 'execute') and not has_function_privilege('authenticated', 'public.garmin_who()', 'execute')
       and not has_function_privilege('authenticated', 'public.strip_hidden(jsonb, jsonb)', 'execute')
       and not has_table_privilege('anon', 'public.garmin_routes', 'select') and not has_table_privilege('authenticated', 'public.garmin_routes', 'select')
      then ok := ok + 1; else fails := fails || ' rechten'; end if;

    raise exception using errcode = 'GYM01', message = 'terugdraaien';
  exception when sqlstate 'GYM01' then null;
  end;
  if ok <> total then
    raise exception 'Zelftest mislukt (% van % goed):%. Er is niets bewaard.', ok, total, fails;
  end if;
  perform set_config('gymbie.routes', ok || ' van ' || total, false);
end $$;

notify pgrst, 'reload schema';

select 'Routes klaar. Zelftest: ' || current_setting('gymbie.routes') || ' goed.' as resultaat;
