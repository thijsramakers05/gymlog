-- Gymbie: samen trainen op telefoon en horloge (1.31.0)
-- Uitvoeren in Supabase → SQL Editor, na watch.sql. Opnieuw uitvoeren kan geen kwaad.
-- Onderaan staat een zelftest die zichzelf terugdraait. Gaat daar iets mis, dan wordt niets van dit bestand bewaard.
--
-- Werking:
--  - Per gebruiker is er hoogstens één lopende training (watch_live). Die bestaat uit losse vakjes (watch_live_keys):
--      w          kop: workout, naam, gym, begintijd
--      x:<id>     een oefening (plek, oefening, stap, rust, materiaal, station); 0 = weggehaald
--      s:<id>     een set [oefening, plek, soort, gram, herhalingen, plusjes, tijd gedaan]; 0 = weggehaald
--      r          rusttimer [eindtijd, totaal]; 0 = geen
--      f          afgerond {b: wie, g: 1 = weggegooid}
--  - Een toestel stuurt alleen de vakjes die het veranderde, met de tijd erbij, en krijgt terug wat het andere
--    toestel sinds de vorige keer veranderde (volgnummer n). Bij hetzelfde vakje telt de laatste wijziging.
--    Uitzondering: een gedane set die het ene toestel nog niet kende, kan het niet weghalen.
--  - Het horloge gebruikt zijn eigen sleutel (watch_live), Gymbie de gewone login (watch_live_me).
--  - Een afgeronde workout van het horloge komt net als eerst in het postvak (watch_sync) en rondt de training af.
--  - watch_lib: oefeningen om op het horloge naar te wisselen.

-- 1. De lopende training
create table if not exists public.watch_live (
  user_id uuid primary key references auth.users (id) on delete cascade,
  lid text not null,
  status text not null default 'on' check (status in ('on', 'done', 'gone')),
  n bigint not null default 0,
  started_at timestamptz not null default now(),
  changed_at timestamptz not null default now(),
  seen_phone timestamptz,
  seen_watch timestamptz,
  ms int
);
create table if not exists public.watch_live_keys (
  user_id uuid not null references public.watch_live (user_id) on delete cascade,
  key text not null,
  t bigint not null,
  n bigint not null,
  v jsonb not null,
  primary key (user_id, key)
);
alter table public.watch_live enable row level security;
alter table public.watch_live_keys enable row level security;
revoke all on public.watch_live from public, anon, authenticated;
revoke all on public.watch_live_keys from public, anon, authenticated;

-- 2. Oefeningen om naar te wisselen, klaargezet door Gymbie
alter table public.watch_links add column if not exists lib_rev text;
alter table public.watch_links add column if not exists lib_pages jsonb;

-- 3. Eén stap: wijzigingen verwerken en teruggeven wat er nieuw is. Alleen aan te roepen door de functies hieronder.
-- p: l = training, c = tot welk volgnummer dit toestel alles heeft, k = wijzigingen {vakje: [tijd, waarde]},
--    b = 1 beginnen, f = 1 ook als er al een andere loopt, ms = hoe lang het vorige verzoek duurde
create or replace function public.watch_live_step(p_user uuid, p_side text, p jsonb) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  l public.watch_live%rowtype;
  want text := nullif(p ->> 'l', '');
  cur bigint := greatest(coalesce((p ->> 'c')::bigint, 0), 0);
  clock bigint := floor(extract(epoch from now()))::bigint;
  fresh boolean;
  before bigint;
  last bigint;
  room int := case when p_side = 'w' then 2600 else 200000 end;
  size int := 0;
  more boolean := false;
  quiet boolean := false;
  refused text[] := '{}';
  outk jsonb := '{}'::jsonb;
  k text; e jsonb; tt bigint; old bigint;
  r record;
  res jsonb;
begin
  if jsonb_typeof(p) is distinct from 'object' or (want is not null and want !~ '^[A-Za-z0-9-]{4,34}$') then
    raise exception 'watch: ongeldig verzoek' using errcode = '22023';
  end if;
  select * into l from public.watch_live x where x.user_id = p_user for update;
  fresh := l.user_id is not null and l.status = 'on' and l.changed_at > now() - interval '4 hours';

  -- Alleen kijken of er iets loopt
  if want is null then
    if not fresh then return jsonb_build_object('s', 'none'); end if;
    return jsonb_build_object('s', 'on', 'l', l.lid,
      'w', (select x.v from public.watch_live_keys x where x.user_id = p_user and x.key = 'w'));
  end if;

  if p ->> 'b' = '1' and l.lid is distinct from want then
    if fresh and coalesce(p ->> 'f', '') <> '1' then
      return jsonb_build_object('s', 'other', 'l', l.lid,
        'w', (select x.v from public.watch_live_keys x where x.user_id = p_user and x.key = 'w'));
    end if;
    delete from public.watch_live_keys x where x.user_id = p_user;
    insert into public.watch_live as x (user_id, lid) values (p_user, want)
      on conflict (user_id) do update set lid = want, status = 'on', n = 0, started_at = now(), changed_at = now(),
        seen_phone = null, seen_watch = null, ms = null;
    select * into l from public.watch_live x where x.user_id = p_user for update;
  end if;
  if l.lid is distinct from want then return jsonb_build_object('s', 'none'); end if;

  -- Wijzigingen verwerken
  before := l.n;
  if jsonb_typeof(p -> 'k') = 'object' then
    if octet_length((p -> 'k')::text) > 150000 then raise exception 'watch: te groot' using errcode = '22023'; end if;
    for k, e in select x.key, x.value from jsonb_each(p -> 'k') x loop
      if k !~ '^(w|r|f|[xs]:[A-Za-z0-9_-]{1,80})$' or jsonb_typeof(e) <> 'array' or jsonb_array_length(e) <> 2
         or octet_length((e -> 1)::text) > 2000 then
        raise exception 'watch: ongeldig vakje' using errcode = '22023';
      end if;
      -- Een klok die voorloopt mag niet alles blijven winnen
      tt := least((e ->> 0)::bigint, clock + 2);
      select x.t into old from public.watch_live_keys x where x.user_id = p_user and x.key = k;
      if old is null and (select count(*) from public.watch_live_keys x where x.user_id = p_user) >= 900 then
        raise exception 'watch: te veel vakjes' using errcode = '22023';
      end if;
      if old is not null and tt < old then
        refused := refused || k;
        continue;
      end if;
      -- Weggehaald, maar op het andere toestel intussen gedaan (dat wist dit toestel nog niet): gedaan werk blijft staan
      if e -> 1 = '0'::jsonb and k ~ '^[xs]:' and exists (
          select 1 from public.watch_live_keys x
          where x.user_id = p_user and x.n > cur and x.n <= before and x.key like 's:%' and jsonb_typeof(x.v) = 'array'
            and coalesce(x.v ->> 6, '0') <> '0' and (x.key = k or (k like 'x:%' and x.v ->> 0 = substr(k, 3)))) then
        update public.watch_live_keys x set t = tt where x.user_id = p_user and x.key = k;
        refused := refused || k;
        continue;
      end if;
      l.n := l.n + 1;
      insert into public.watch_live_keys as x (user_id, key, t, n, v) values (p_user, k, tt, l.n, e -> 1)
        on conflict (user_id, key) do update set t = excluded.t, n = excluded.n, v = excluded.v;
      if k = 'f' and l.status = 'on' and jsonb_typeof(e -> 1) = 'object' then
        l.status := case when e -> 1 ->> 'g' = '1' then 'gone' else 'done' end;
      end if;
      if k in ('r', 'f') or (k like 's:%' and jsonb_typeof(e -> 1) = 'array' and coalesce(e -> 1 ->> 6, '0') <> '0') then quiet := true; end if;
    end loop;
  end if;

  -- Staat Gymbie op de telefoon stil, dan kloppen de wekkers daar niet meer: geen "te lange pauze" terwijl je op je horloge logt
  if quiet and p_side = 'w' and (l.seen_phone is null or l.seen_phone < now() - interval '10 seconds') then
    delete from public.push_timers x where x.user_id = p_user and x.kind in ('rest', 'pause', 'doom');
  end if;

  update public.watch_live x set n = l.n, status = l.status,
      changed_at = case when l.n > before then now() else x.changed_at end,
      seen_phone = case when p_side = 'p' then now() else x.seen_phone end,
      seen_watch = case when p_side = 'w' then now() else x.seen_watch end,
      ms = case when p_side = 'w' and p ->> 'ms' ~ '^\d{1,5}$' then (p ->> 'ms')::int else x.ms end
    where x.user_id = p_user
    returning * into l;

  -- Wat is er nieuw voor dit toestel (niet wat het net zelf stuurde: dat heeft een nummer boven "before")
  last := cur;
  for r in select x.key, x.t, x.n, x.v from public.watch_live_keys x
      where x.user_id = p_user and ((x.n > cur and x.n <= before) or x.key = any (refused)) order by x.n loop
    size := size + octet_length(r.v::text) + length(r.key) + 20;
    if size > room and outk <> '{}'::jsonb then more := true; exit; end if;
    outk := outk || jsonb_build_object(r.key, jsonb_build_array(r.t, r.v));
    last := greatest(last, r.n);
  end loop;

  res := jsonb_build_object('s', l.status, 'l', l.lid, 'n', case when more then last else l.n end, 'k', outk,
    'p', case when p_side = 'p' and l.seen_watch > now() - interval '45 seconds' then 1
              when p_side = 'w' and l.seen_phone > now() - interval '15 seconds' then 1 else 0 end);
  if more then res := res || '{"m": 1}'::jsonb; end if;
  if p_side = 'p' and l.ms is not null then res := res || jsonb_build_object('ms', l.ms); end if;
  return res;
end $$;

-- 4. Horloge
create or replace function public.watch_live(p_key text, p jsonb) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  u uuid;
begin
  update public.watch_links x set last_seen = now()
    where x.key_hash = encode(extensions.digest(coalesce(p_key, ''), 'sha256'), 'hex') returning x.user_id into u;
  if u is null then return jsonb_build_object('state', 'unknown'); end if;
  return jsonb_build_object('state', 'paired') || public.watch_live_step(u, 'w', p);
end $$;

-- 5. Gymbie (ingelogd, met een gekoppeld horloge)
create or replace function public.watch_live_me(p jsonb) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  me uuid := auth.uid();
begin
  if me is null then raise exception 'not logged in' using errcode = '28000'; end if;
  if not exists (select 1 from public.watch_links x where x.user_id = me and x.key_hash is not null) then
    return jsonb_build_object('state', 'not_paired');
  end if;
  return jsonb_build_object('state', 'paired') || public.watch_live_step(me, 'p', p);
end $$;

-- 6. Oefeningen om naar te wisselen: Gymbie zet ze klaar, het horloge haalt ze in stukken op
create or replace function public.watch_lib_set(p_rev text, p_pages jsonb) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
begin
  if auth.uid() is null then raise exception 'not logged in' using errcode = '28000'; end if;
  if coalesce(p_rev, '') !~ '^[A-Za-z0-9.]{1,40}$' or jsonb_typeof(p_pages) is distinct from 'array' then
    raise exception 'watch: ongeldige lijst' using errcode = '22023';
  end if;
  if jsonb_array_length(p_pages) > 20 or octet_length(p_pages::text) > 60000 then
    raise exception 'watch: lijst te groot' using errcode = '22023';
  end if;
  update public.watch_links x set lib_rev = p_rev, lib_pages = p_pages where x.user_id = auth.uid() and x.key_hash is not null;
  return jsonb_build_object('state', case when found then 'set' else 'not_paired' end);
end $$;

create or replace function public.watch_lib(p_key text, p_rev text default '', p_page int default 0) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  l public.watch_links%rowtype;
  pg int := greatest(coalesce(p_page, 0), 0);
begin
  select * into l from public.watch_links x where x.key_hash = encode(extensions.digest(coalesce(p_key, ''), 'sha256'), 'hex');
  if not found then return jsonb_build_object('state', 'unknown'); end if;
  if l.lib_rev is null or l.lib_rev = coalesce(p_rev, '') then
    return jsonb_build_object('state', 'paired', 'rev', coalesce(l.lib_rev, ''), 'n', 0);
  end if;
  return jsonb_build_object('state', 'paired', 'rev', l.lib_rev, 'n', jsonb_array_length(l.lib_pages), 'page', pg,
    'x', coalesce(l.lib_pages -> pg, '[]'::jsonb));
end $$;

-- 7. Horloge: workout afleveren en het plan ophalen (uit watch.sql). Nieuw: hoort de workout bij de lopende
-- training (lid), dan is die daarmee afgerond. z = 1 is een tussenstand nadat de app onverwacht stopte.
create or replace function public.watch_sync(p_key text, p_rev text default '', p_page int default 0, p_workout jsonb default null) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  h text := encode(extensions.digest(coalesce(p_key, ''), 'sha256'), 'hex');
  l public.watch_links%rowtype;
  w text;
  r jsonb;
  pg int := greatest(coalesce(p_page, 0), 0);
  nn bigint;
begin
  select * into l from public.watch_links x where x.key_hash = h;
  if not found then
    if exists (select 1 from public.watch_codes p where p.key_hash = h and p.expires_at > now()) then
      return jsonb_build_object('state', 'waiting');
    end if;
    return jsonb_build_object('state', 'unknown');
  end if;
  update public.watch_links x set last_seen = now() where x.user_id = l.user_id;
  r := jsonb_build_object('state', 'paired', 'rev', coalesce(l.rev, ''));

  if jsonb_typeof(p_workout) = 'object' then
    w := p_workout ->> 'id';
    if coalesce(w, '') !~ '^[A-Za-z0-9-]{4,40}$' or jsonb_typeof(p_workout -> 'x') is distinct from 'array'
       or octet_length(p_workout::text) > 40000 then
      return r || jsonb_build_object('error', 'workout');
    end if;
    if not exists (select 1 from public.watch_inbox b where b.user_id = l.user_id and b.wid = w) then
      if (select count(*) from public.watch_inbox b where b.user_id = l.user_id and b.done_at is null) >= 50 then
        return r || jsonb_build_object('error', 'full');
      end if;
      insert into public.watch_inbox (user_id, wid, payload) values (l.user_id, w, p_workout) on conflict do nothing;
    end if;
    if coalesce(p_workout ->> 'z', '') <> '1' then
      update public.watch_live x set status = 'done', n = x.n + 1, changed_at = now(), seen_watch = now()
        where x.user_id = l.user_id and x.lid = p_workout ->> 'lid' and x.status = 'on' returning x.n into nn;
      if nn is not null then
        insert into public.watch_live_keys as x (user_id, key, t, n, v)
          values (l.user_id, 'f', floor(extract(epoch from now()))::bigint, nn, '{"b": "w"}')
          on conflict (user_id, key) do update set t = excluded.t, n = excluded.n, v = excluded.v;
        delete from public.push_timers x where x.user_id = l.user_id and x.kind in ('rest', 'pause', 'doom');
      end if;
    end if;
    return r || jsonb_build_object('saved', w);
  end if;

  if l.rev is null or l.rev = coalesce(p_rev, '') then
    return r || jsonb_build_object('n', 0);
  end if;
  r := r || jsonb_build_object('n', jsonb_array_length(l.pages), 'page', pg, 'w', coalesce(l.pages -> pg, '[]'::jsonb));
  if pg = 0 then r := r || jsonb_build_object('d', l.days); end if;
  return r;
end $$;

-- 8. Rechten
revoke all on function public.watch_live_step(uuid, text, jsonb) from public, anon, authenticated;
revoke all on function public.watch_live(text, jsonb) from public, anon, authenticated;
revoke all on function public.watch_live_me(jsonb) from public, anon, authenticated;
revoke all on function public.watch_lib_set(text, jsonb) from public, anon, authenticated;
revoke all on function public.watch_lib(text, text, int) from public, anon, authenticated;
revoke all on function public.watch_sync(text, text, int, jsonb) from public, anon, authenticated;
grant execute on function public.watch_live(text, jsonb) to anon, authenticated;
grant execute on function public.watch_lib(text, text, int) to anon, authenticated;
grant execute on function public.watch_sync(text, text, int, jsonb) to anon, authenticated;
grant execute on function public.watch_live_me(jsonb) to authenticated;
grant execute on function public.watch_lib_set(text, jsonb) to authenticated;

-- 9. Zelftest met twee nepgebruikers. Alles binnen het binnenste blok wordt teruggedraaid.
do $$
declare
  u1 uuid := gen_random_uuid();
  u2 uuid := gen_random_uuid();
  k1 text := 'zelftest-' || gen_random_uuid();
  k2 text := 'zelftest-' || gen_random_uuid();
  r jsonb; b jsonb; big jsonb := '{}'; c bigint; n int; pages int;
  ts bigint := floor(extract(epoch from now()))::bigint;
  ok int := 0; total int := 0; fails text := '';
begin
  begin
    insert into auth.users (id, instance_id, aud, role, email) values
      (u1, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'v1@selftest.invalid'),
      (u2, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'v2@selftest.invalid');
    insert into public.watch_links (user_id, key_hash) values
      (u1, encode(extensions.digest(k1, 'sha256'), 'hex')), (u2, encode(extensions.digest(k2, 'sha256'), 'hex'));

    total := total + 1;
    if public.watch_live('onzin', '{}') = '{"state":"unknown"}' and public.watch_live(k1, '{}') = '{"state":"paired","s":"none"}'
      then ok := ok + 1; else fails := fails || ' kijken'; end if;

    perform set_config('request.jwt.claims', '', true);
    total := total + 1;
    begin perform public.watch_live_me('{}'); fails := fails || ' zonderlogin';
    exception when invalid_authorization_specification then ok := ok + 1; end;
    perform set_config('request.jwt.claims', json_build_object('sub', u1, 'role', 'authenticated')::text, true);

    -- Telefoon begint, horloge ziet het, doet mee en krijgt alles
    r := public.watch_live_me(jsonb_build_object('l', 'tel-1', 'b', 1, 'c', 0, 'k', jsonb_build_object(
      'w', jsonb_build_array(ts - 60, '{"n":"Push"}'::jsonb), 'x:a', jsonb_build_array(1, '{"p":1000,"n":"Bench"}'::jsonb),
      's:a_0', jsonb_build_array(1, '["a",1000,"n",60000,8,0,0]'::jsonb), 's:a_1', jsonb_build_array(1, '["a",2000,"n",60000,8,0,0]'::jsonb))));
    b := public.watch_live(k1, '{}');
    total := total + 1;
    if r ->> 's' = 'on' and (r ->> 'n')::int = 4 and r -> 'k' = '{}' and b ->> 'l' = 'tel-1' and b -> 'w' ->> 'n' = 'Push' then ok := ok + 1; else fails := fails || ' begin'; end if;
    r := public.watch_live(k1, '{"l":"tel-1","c":0,"ms":850}');
    total := total + 1;
    if (select count(*) from jsonb_object_keys(r -> 'k')) = 4 and r -> 'k' -> 's:a_1' = '[1, ["a",2000,"n",60000,8,0,0]]' and r ->> 'p' = '1' and (r ->> 'n')::int = 4
      then ok := ok + 1; else fails := fails || ' meedoen'; end if;

    -- Set op het horloge gaat naar de telefoon, en niet terug naar het horloge zelf
    b := public.watch_live(k1, jsonb_build_object('l', 'tel-1', 'c', 4, 'k', jsonb_build_object('s:a_0', jsonb_build_array(ts, '["a",1000,"n",62500,8,0,99]'::jsonb))));
    r := public.watch_live_me('{"l":"tel-1","c":4}');
    total := total + 1;
    if b -> 'k' = '{}' and (b ->> 'n')::int = 5 and r -> 'k' = jsonb_build_object('s:a_0', jsonb_build_array(ts, '["a",1000,"n",62500,8,0,99]'::jsonb))
       and r ->> 'ms' = '850' and r ->> 'p' = '1' then ok := ok + 1; else fails := fails || ' heen'; end if;

    -- Oudere wijziging verliest en krijgt de goede waarde terug, ook als die al eerder was gezien
    r := public.watch_live_me(jsonb_build_object('l', 'tel-1', 'c', 5, 'k', jsonb_build_object('s:a_0', jsonb_build_array(ts - 30, '["a",1000,"n",50000,5,0,0]'::jsonb))));
    total := total + 1;
    if r -> 'k' -> 's:a_0' -> 1 ->> 3 = '62500' and (r ->> 'n')::int = 5 then ok := ok + 1; else fails := fails || ' laatste'; end if;

    -- Een klok die ver voorloopt wint niet voor altijd
    perform public.watch_live(k1, jsonb_build_object('l', 'tel-1', 'c', 5, 'k', jsonb_build_object('r', jsonb_build_array(ts + 90000, '[5,5]'::jsonb))));
    r := public.watch_live_me(jsonb_build_object('l', 'tel-1', 'c', 5, 'k', jsonb_build_object('r', jsonb_build_array(ts + 2, '0'::jsonb))));
    total := total + 1;
    if (select x.v from public.watch_live_keys x where x.user_id = u1 and x.key = 'r') = '0' then ok := ok + 1; else fails := fails || ' klok'; end if;

    -- Telefoon haalt de oefening weg terwijl het horloge er net een set van deed: die set en de oefening blijven, de open set gaat weg.
    -- Kende de telefoon de gedane set al, dan mag het wel.
    r := public.watch_live_me('{"l":"tel-1","c":0}');
    c := (r ->> 'n')::bigint;
    perform public.watch_live(k1, jsonb_build_object('l', 'tel-1', 'c', c, 'k', jsonb_build_object('s:a_1', jsonb_build_array(ts, '["a",2000,"n",60000,9,0,99]'::jsonb))));
    b := jsonb_build_object('x:a', jsonb_build_array(ts + 1, '0'::jsonb), 's:a_0', jsonb_build_array(ts + 1, '0'::jsonb), 's:a_1', jsonb_build_array(ts + 1, '0'::jsonb));
    r := public.watch_live_me(jsonb_build_object('l', 'tel-1', 'c', c, 'k', b));
    select count(*) into n from public.watch_live_keys x where x.user_id = u1 and x.v = '0' and x.key in ('x:a', 's:a_0', 's:a_1');
    b := public.watch_live_me(jsonb_build_object('l', 'tel-1', 'c', (r ->> 'n')::bigint, 'k', b));
    total := total + 1;
    if n = 1 and r -> 'k' -> 's:a_1' -> 1 ->> 4 = '9' and r -> 'k' -> 'x:a' -> 1 ->> 'n' = 'Bench' and (r -> 'k' -> 's:a_1' ->> 0)::bigint = ts + 1
       and b -> 'k' = '{}' and (select count(*) from public.watch_live_keys x where x.user_id = u1 and x.v = '0' and x.key in ('x:a', 's:a_0', 's:a_1')) = 3
      then ok := ok + 1; else fails := fails || ' gedaanblijft'; end if;

    -- Tweede training: eerst vragen, met f = 1 vervangen. De oude bestaat dan niet meer.
    r := public.watch_live(k1, '{"l":"1797-22","b":1,"c":0}');
    b := public.watch_live(k1, '{"l":"1797-22","b":1,"f":1,"c":0,"k":{"w":[1,{"n":"Pull"}]}}');
    total := total + 1;
    if r ->> 's' = 'other' and r ->> 'l' = 'tel-1' and r -> 'w' ->> 'n' = 'Push' and b ->> 's' = 'on' and (b ->> 'n')::int = 1
       and public.watch_live_me('{"l":"tel-1","c":5}') ->> 's' = 'none' then ok := ok + 1; else fails := fails || ' andere'; end if;

    -- Grote training: het horloge krijgt hem in stukken, zonder iets te missen of dubbel
    for i in 1..120 loop big := big || jsonb_build_object('s:g_' || i, jsonb_build_array(1, jsonb_build_array('g', i, 'n', 60000, 8, 0, 0))); end loop;
    perform public.watch_live_me(jsonb_build_object('l', '1797-22', 'c', 1, 'k', big));
    c := 1; n := 0; pages := 0;
    loop
      r := public.watch_live(k1, jsonb_build_object('l', '1797-22', 'c', c));
      pages := pages + 1; n := n + (select count(*) from jsonb_object_keys(r -> 'k')); c := (r ->> 'n')::bigint;
      if octet_length(r::text) > 6000 then n := -999; end if;
      exit when r ->> 'm' is null or pages > 30;
    end loop;
    total := total + 1;
    if n = 120 and pages between 2 and 10 and c = 121 then ok := ok + 1; else fails := fails || ' stukken(' || n || ',' || pages || ')'; end if;

    -- Onzin wordt geweigerd
    total := total + 1;
    begin perform public.watch_live(k1, '{"l":"1797-22","k":{"foto":[1,1]}}'); fails := fails || ' onzin';
    exception when invalid_parameter_value then ok := ok + 1; end;

    -- Wekkers van de telefoon stoppen als je op je horloge logt en Gymbie op de telefoon stilstaat
    insert into public.push_timers (user_id, kind, due_at, title, body) values (u1, 'pause', now() + interval '1 hour', 'x', 'x') on conflict do nothing;
    perform public.watch_live(k1, jsonb_build_object('l', '1797-22', 'c', c, 'k', jsonb_build_object('s:g_1', jsonb_build_array(ts, '["g",1,"n",60000,8,0,99]'::jsonb))));
    select count(*) into n from public.push_timers x where x.user_id = u1;
    update public.watch_live x set seen_phone = now() - interval '1 minute' where x.user_id = u1;
    perform public.watch_live(k1, jsonb_build_object('l', '1797-22', 'c', c, 'k', jsonb_build_object('s:g_2', jsonb_build_array(ts, '["g",2,"n",60000,8,0,99]'::jsonb))));
    total := total + 1;
    if n = 1 and not exists (select 1 from public.push_timers x where x.user_id = u1) then ok := ok + 1; else fails := fails || ' wekkers'; end if;

    -- Tussenstand rondt niet af, de echte workout wel
    perform public.watch_sync(k1, '', 0, '{"id":"1797-22-r1","lid":"1797-22","z":1,"x":[]}');
    r := public.watch_live_me('{"l":"1797-22","c":0}');
    b := public.watch_sync(k1, '', 0, '{"id":"1797-22","lid":"1797-22","x":[]}');
    total := total + 1;
    if r ->> 's' = 'on' and b ->> 'saved' = '1797-22' and public.watch_live_me('{"l":"1797-22","c":0}') ->> 's' = 'done'
       and public.watch_live_me('{"l":"1797-22","c":0}') -> 'k' -> 'f' -> 1 ->> 'b' = 'w' and public.watch_live(k1, '{}') ->> 's' = 'none'
       and (select count(*) from public.watch_inbox_list()) = 2 then ok := ok + 1; else fails := fails || ' afronden'; end if;

    -- Weggooien op de telefoon
    perform public.watch_live_me('{"l":"tel-2","b":1,"c":0}');
    perform public.watch_live_me(jsonb_build_object('l', 'tel-2', 'c', 0, 'k', jsonb_build_object('f', jsonb_build_array(ts, '{"b":"p","g":1}'::jsonb))));
    total := total + 1;
    if public.watch_live(k1, '{"l":"tel-2","c":0}') ->> 's' = 'gone' then ok := ok + 1; else fails := fails || ' weggooien'; end if;

    -- Een ander ziet en verandert niets
    perform public.watch_live_me('{"l":"tel-3","b":1,"c":0,"k":{"w":[1,{"n":"Geheim"}]}}');
    perform set_config('request.jwt.claims', json_build_object('sub', u2, 'role', 'authenticated')::text, true);
    total := total + 1;
    if public.watch_live_me('{}') = '{"state":"paired","s":"none"}' and public.watch_live_me('{"l":"tel-3","c":0}') = '{"state":"paired","s":"none"}'
       and public.watch_live(k2, '{"l":"tel-3","c":0,"k":{"w":[1,1]}}') ->> 's' = 'none' then ok := ok + 1; else fails := fails || ' ander'; end if;
    perform set_config('request.jwt.claims', json_build_object('sub', u1, 'role', 'authenticated')::text, true);

    -- Vergeten training van gisteren telt niet meer mee
    update public.watch_live x set changed_at = now() - interval '5 hours' where x.user_id = u1;
    total := total + 1;
    if public.watch_live(k1, '{}') ->> 's' = 'none' and public.watch_live(k1, '{"l":"1798-1","b":1,"c":0}') ->> 's' = 'on' then ok := ok + 1; else fails := fails || ' vergeten'; end if;

    -- Oefeningen om naar te wisselen
    r := public.watch_lib_set('ab.1', '[[{"e":"x1"}],[{"e":"x2"}]]');
    total := total + 1;
    if r ->> 'state' = 'set' and public.watch_lib(k1, '', 1) = '{"state":"paired","rev":"ab.1","n":2,"page":1,"x":[{"e":"x2"}]}'
       and public.watch_lib(k1, 'ab.1', 0) ->> 'n' = '0' and public.watch_lib(k2, '', 0) ->> 'n' = '0' and public.watch_lib('onzin') ->> 'state' = 'unknown'
      then ok := ok + 1; else fails := fails || ' lijst'; end if;

    -- Niet meer gekoppeld
    perform public.watch_revoke();
    total := total + 1;
    if public.watch_live(k1, '{}') ->> 'state' = 'unknown' and public.watch_live_me('{}') ->> 'state' = 'not_paired' then ok := ok + 1; else fails := fails || ' ontkoppeld'; end if;

    -- Rechten
    total := total + 1;
    if has_function_privilege('anon', 'public.watch_live(text, jsonb)', 'execute')
       and has_function_privilege('anon', 'public.watch_sync(text, text, int, jsonb)', 'execute')
       and has_function_privilege('authenticated', 'public.watch_live_me(jsonb)', 'execute')
       and not has_function_privilege('anon', 'public.watch_live_me(jsonb)', 'execute')
       and not has_function_privilege('anon', 'public.watch_lib_set(text, jsonb)', 'execute')
       and not has_function_privilege('anon', 'public.watch_live_step(uuid, text, jsonb)', 'execute')
       and not has_function_privilege('authenticated', 'public.watch_live_step(uuid, text, jsonb)', 'execute')
       and not has_table_privilege('anon', 'public.watch_live', 'select')
       and not has_table_privilege('authenticated', 'public.watch_live', 'select')
       and not has_table_privilege('authenticated', 'public.watch_live_keys', 'select')
      then ok := ok + 1; else fails := fails || ' rechten'; end if;

    raise exception using errcode = 'GYM01', message = 'terugdraaien';
  exception when sqlstate 'GYM01' then null;
  end;
  if ok <> total then
    raise exception 'Zelftest mislukt (% van % goed):%. Er is niets bewaard.', ok, total, fails;
  end if;
  perform set_config('gymbie.live', ok || ' van ' || total, false);
end $$;

notify pgrst, 'reload schema';

select 'Samen trainen klaar. Zelftest: ' || current_setting('gymbie.live') || ' goed.' as resultaat;
