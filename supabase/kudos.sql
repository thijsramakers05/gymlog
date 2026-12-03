-- Gymbie: kudos (duimpje) op workouts van vrienden, zoals in Strava.
-- Uitvoeren in Supabase → SQL Editor, na friends.sql. Opnieuw uitvoeren kan geen kwaad.
-- Geven en intrekken kan alleen via give_kudos(); lezen via de functies hieronder.

-- 1. Tabel
create table if not exists public.kudos (
  giver      uuid not null default auth.uid() references auth.users (id) on delete cascade,
  owner      uuid not null references auth.users (id) on delete cascade,
  session_id text not null check (char_length(session_id) between 1 and 100),
  created_at timestamptz not null default now(),
  primary key (owner, session_id, giver),
  check (giver <> owner)
);
create index if not exists kudos_giver on public.kudos (giver);
create index if not exists kudos_owner_time on public.kudos (owner, created_at desc);

-- 2. Beveiliging: alleen je eigen gegeven/ontvangen kudos zijn direct leesbaar, schrijven niet
alter table public.kudos enable row level security;
drop policy if exists "kudos: lezen" on public.kudos;
create policy "kudos: lezen" on public.kudos
  for select to authenticated using (giver = (select auth.uid()) or owner = (select auth.uid()));
revoke all on public.kudos from anon, authenticated;
grant select on public.kudos to authenticated;

-- 3. Kudos geven (p_on = true) of intrekken (p_on = false)
create or replace function public.give_kudos(p_owner uuid, p_session text, p_on boolean default true) returns boolean
language plpgsql volatile security definer set search_path = '' as $$
declare
  me uuid := auth.uid();
begin
  if me is null or p_owner is null or p_owner = me then
    return false;
  end if;
  if not coalesce(p_on, true) then
    delete from public.kudos k where k.owner = p_owner and k.session_id = p_session and k.giver = me;
    return false;
  end if;
  -- Alleen bij vrienden die hun workouts delen, en alleen op een bestaande workout
  if not public.can_view(p_owner, 'session') then
    raise exception 'kudos: geen toegang' using errcode = '42501';
  end if;
  if not exists (
    select 1 from public.records r
    where r.user_id = p_owner and r.kind = 'session' and r.id = p_session and not r.deleted and r.data is not null
  ) then
    raise exception 'kudos: workout niet gevonden' using errcode = 'P0002';
  end if;
  insert into public.kudos (giver, owner, session_id) values (me, p_owner, p_session) on conflict do nothing;
  return true;
end $$;

-- 4. Kudos op een reeks workouts: aantal, of jij er een gaf, en namen (alleen van je vrienden, nooit van jezelf)
create or replace function public.kudos_summary(p_owners uuid[], p_ids text[])
returns table (owner uuid, session_id text, n int, mine boolean, names text[])
language sql stable security definer set search_path = '' as $$
  select k.owner, k.session_id, count(*)::int,
    coalesce(bool_or(k.giver = auth.uid()), false),
    coalesce(array_agg(coalesce(p.display_name, p.username) order by k.created_at desc)
      filter (where p.user_id is not null and k.giver <> auth.uid() and (k.owner = auth.uid() or public.is_friend(k.giver))), '{}')
  from (select distinct q.o, q.sid from unnest(p_owners, p_ids) with ordinality as q(o, sid, ord) where q.ord <= 300) q
  join public.kudos k on k.owner = q.o and k.session_id = q.sid
  left join public.profiles p on p.user_id = k.giver
  where q.o = auth.uid() or public.can_view(q.o, 'session')
  group by k.owner, k.session_id;
$$;

-- 5. Kudos die jij kreeg (nieuwste eerst)
create or replace function public.kudos_received(lim int default 50)
returns table (giver uuid, username text, display_name text, session_id text, created_at timestamptz)
language sql stable security definer set search_path = '' as $$
  select k.giver, p.username, p.display_name, k.session_id, k.created_at
  from public.kudos k
  left join public.profiles p on p.user_id = k.giver
  where k.owner = auth.uid()
  order by k.created_at desc
  limit least(greatest(coalesce(lim, 50), 1), 300);
$$;

-- 6. Rechten
revoke all on function public.give_kudos(uuid, text, boolean) from public, anon;
revoke all on function public.kudos_summary(uuid[], text[]) from public, anon;
revoke all on function public.kudos_received(int) from public, anon;
grant execute on function public.give_kudos(uuid, text, boolean) to authenticated;
grant execute on function public.kudos_summary(uuid[], text[]) to authenticated;
grant execute on function public.kudos_received(int) to authenticated;
