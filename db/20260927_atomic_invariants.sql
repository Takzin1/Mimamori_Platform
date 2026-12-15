-- db/20260927_atomic_invariants.sql
-- Atomicity hardening for legacy pairing and support-organization case opening.
-- Apply manually in Supabase SQL Editor after confirming a backup.
-- Safe rollout order:
--   1) Merge/deploy application code (it falls back when these RPCs are absent)
--   2) Run this migration
--   3) Run db/verify_20260927_atomic_invariants.sql
--
-- This migration is transactional. If duplicate open cases already exist, it aborts
-- before creating the unique invariant so an operator can resolve them explicitly.

begin;

-- Prevent concurrent writers from creating a duplicate while we validate/create
-- the partial unique index.
lock table public.mimamori_cases in share row exclusive mode;

do $$
begin
  if exists (
    select 1
    from public.mimamori_cases
    where status not in ('resolved','false_alarm')
    group by org_id, senior_user_id
    having count(*) > 1
  ) then
    raise exception
      using
        errcode = '23505',
        message = 'duplicate_open_cases_exist',
        hint = 'Resolve duplicate open mimamori_cases rows before rerunning this migration.';
  end if;
end
$$;

create unique index if not exists mimamori_cases_one_open_per_subject_idx
  on public.mimamori_cases (org_id, senior_user_id)
  where status not in ('resolved','false_alarm');

-- Atomically invalidate prior unused codes and issue exactly one current code.
-- Locking the senior's users row serializes concurrent issuance for the same person.
create or replace function public.issue_legacy_invite(
  p_code text,
  p_senior_user_id text,
  p_expires_at timestamptz
)
returns void
language plpgsql
security definer
set search_path = public
as $issue$
declare
  v_code text;
begin
  v_code := upper(trim(coalesce(p_code, '')));

  if length(v_code) = 0 or length(v_code) > 64 then
    raise exception using errcode = '22023', message = 'invalid_invite_code';
  end if;
  if p_senior_user_id is null
     or length(p_senior_user_id) = 0
     or length(p_senior_user_id) > 128 then
    raise exception using errcode = '22023', message = 'invalid_senior_user_id';
  end if;
  if p_expires_at is null or p_expires_at <= now() then
    raise exception using errcode = '22023', message = 'invalid_expiry';
  end if;

  perform 1
  from public.users u
  where u.line_user_id = p_senior_user_id
  for update;

  if not found then
    raise exception using errcode = 'P0001', message = 'senior_user_not_found';
  end if;

  update public.invite_codes
  set is_used = true
  where senior_user_id = p_senior_user_id
    and is_used = false;

  insert into public.invite_codes (
    code,
    senior_user_id,
    expires_at,
    is_used
  )
  values (
    v_code,
    p_senior_user_id,
    p_expires_at,
    false
  );
end
$issue$;

revoke all on function public.issue_legacy_invite(text, text, timestamptz)
  from public, anon, authenticated;
grant execute on function public.issue_legacy_invite(text, text, timestamptz)
  to service_role;

-- Atomically consume a legacy six-digit invite, create both relationship rows,
-- and update the display roles. Any failure rolls back the invite consumption.
create or replace function public.accept_legacy_pairing(
  p_code text,
  p_family_user_id text
)
returns table (paired_senior_user_id text)
language plpgsql
security definer
set search_path = public
as $accept$
declare
  v_code text;
  v_senior_user_id text;
begin
  v_code := upper(trim(coalesce(p_code, '')));

  if length(v_code) = 0 or length(v_code) > 64 then
    raise exception using errcode = '22023', message = 'invalid_invite_code';
  end if;

  if p_family_user_id is null
     or length(p_family_user_id) = 0
     or length(p_family_user_id) > 128 then
    raise exception using errcode = '22023', message = 'invalid_family_user_id';
  end if;

  select ic.senior_user_id
    into v_senior_user_id
  from public.invite_codes ic
  where ic.code = v_code
    and ic.is_used = false
    and ic.expires_at > now()
  for update;

  if v_senior_user_id is null then
    raise exception using errcode = 'P0001', message = 'invite_unavailable';
  end if;

  if v_senior_user_id = p_family_user_id then
    raise exception using errcode = 'P0001', message = 'self_pairing_forbidden';
  end if;

  update public.invite_codes
  set is_used = true
  where code = v_code
    and is_used = false;

  if not found then
    raise exception using errcode = 'P0001', message = 'invite_unavailable';
  end if;

  insert into public.family_links (senior_user_id, family_user_id)
  values
    (v_senior_user_id, p_family_user_id),
    (p_family_user_id, v_senior_user_id)
  on conflict (senior_user_id, family_user_id) do nothing;

  update public.users
  set role = 'senior'
  where line_user_id = v_senior_user_id;

  update public.users
  set role = 'family'
  where line_user_id = p_family_user_id;

  return query select v_senior_user_id;
end
$accept$;

revoke all on function public.accept_legacy_pairing(text, text) from public, anon, authenticated;
grant execute on function public.accept_legacy_pairing(text, text) to service_role;

-- Enforce consent and the one-open-case invariant in the same DB transaction.
-- Existing open cases are returned with created=false rather than creating a duplicate.
create or replace function public.open_org_case_atomic(
  p_org_id text,
  p_senior_user_id text,
  p_opened_by text
)
returns table (case_id bigint, created boolean)
language plpgsql
security definer
set search_path = public
as $case$
declare
  v_case_id bigint;
begin
  if p_org_id is null or length(p_org_id) = 0 or length(p_org_id) > 128 then
    raise exception using errcode = '22023', message = 'invalid_org_id';
  end if;
  if p_senior_user_id is null
     or length(p_senior_user_id) = 0
     or length(p_senior_user_id) > 128 then
    raise exception using errcode = '22023', message = 'invalid_senior_user_id';
  end if;
  if p_opened_by is null or length(trim(p_opened_by)) = 0 or length(p_opened_by) > 100 then
    raise exception using errcode = '22023', message = 'invalid_opened_by';
  end if;

  perform 1
  from public.mimamori_consents c
  where c.org_id = p_org_id
    and c.senior_user_id = p_senior_user_id
    and c.status = 'active'
  for share;

  if not found then
    raise exception using errcode = 'P0001', message = 'no_active_consent';
  end if;

  insert into public.mimamori_cases (
    org_id,
    senior_user_id,
    opened_by
  )
  values (
    p_org_id,
    p_senior_user_id,
    trim(p_opened_by)
  )
  on conflict (org_id, senior_user_id)
    where status not in ('resolved','false_alarm')
  do nothing
  returning id into v_case_id;

  if v_case_id is not null then
    return query select v_case_id, true;
    return;
  end if;

  select c.id
    into v_case_id
  from public.mimamori_cases c
  where c.org_id = p_org_id
    and c.senior_user_id = p_senior_user_id
    and c.status not in ('resolved','false_alarm')
  order by c.updated_at desc
  limit 1;

  if v_case_id is null then
    raise exception using errcode = 'P0001', message = 'open_case_conflict_without_row';
  end if;

  return query select v_case_id, false;
end
$case$;

revoke all on function public.open_org_case_atomic(text, text, text) from public, anon, authenticated;
grant execute on function public.open_org_case_atomic(text, text, text) to service_role;

commit;
