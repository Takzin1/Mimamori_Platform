-- Production-readiness hardening: one-time confirmations, consent approval, immutable audit log
begin;

-- Canonical clean installs do not execute the legacy db/migrations.sql because its
-- historical "alerts" table name collides with the current alert-suppression table.
create table if not exists public.crisis_state (
  id bigserial primary key,
  active boolean not null default false,
  label text,
  region text,
  activated_by text,
  activated_at timestamptz,
  deactivated_at timestamptz,
  created_at timestamptz not null default now()
);

insert into public.crisis_state (active)
select false
where not exists (select 1 from public.crisis_state);

alter table public.crisis_state enable row level security;
revoke all on table public.crisis_state from anon, authenticated;
grant select, insert, update, delete on table public.crisis_state to service_role;

do $$
declare
  sequence_name text := pg_get_serial_sequence('public.crisis_state', 'id');
begin
  if sequence_name is not null then
    execute format('grant usage, select on sequence %s to service_role', sequence_name);
  end if;
end;
$$;

create table if not exists public.confirmations (
  id bigserial primary key,
  senior_user_id text not null,
  family_user_id text not null,
  confirmed_at timestamptz not null default now()
);

create table if not exists public.mimamori_confirmation_tokens (
  id bigserial primary key,
  token_hash text unique not null,
  senior_user_id text not null,
  family_user_id text not null,
  expires_at timestamptz not null,
  consumed_at timestamptz,
  created_at timestamptz not null default now()
);

create index if not exists mimamori_confirmation_tokens_expiry_idx
  on public.mimamori_confirmation_tokens (expires_at)
  where consumed_at is null;

alter table public.confirmations enable row level security;
alter table public.mimamori_confirmation_tokens enable row level security;
revoke all on table public.confirmations, public.mimamori_confirmation_tokens
  from anon, authenticated;
grant select, insert on table public.confirmations to service_role;
grant select, insert, update, delete on table public.mimamori_confirmation_tokens to service_role;

do $$
declare
  sequence_name text;
begin
  foreach sequence_name in array array[
    pg_get_serial_sequence('public.confirmations', 'id'),
    pg_get_serial_sequence('public.mimamori_confirmation_tokens', 'id')
  ]
  loop
    if sequence_name is not null then
      execute format('grant usage, select on sequence %s to service_role', sequence_name);
    end if;
  end loop;
end;
$$;

alter table public.mimamori_consents
  drop constraint if exists mimamori_consents_status_check;
alter table public.mimamori_consents
  add constraint mimamori_consents_status_check
  check (status in ('pending','active','revoked'));

alter table public.mimamori_consents
  drop constraint if exists mimamori_consents_senior_user_id_org_id_status_key;
create unique index if not exists mimamori_consents_one_live_idx
  on public.mimamori_consents (senior_user_id, org_id)
  where status in ('pending','active');

create or replace function public.issue_confirmation_token(
  p_token_hash text,
  p_senior_user_id text,
  p_family_user_id text,
  p_expires_at timestamptz
)
returns bigint
language plpgsql
set search_path = public
as $$
declare
  v_id bigint;
begin
  if p_token_hash !~ '^[a-f0-9]{64}$' then
    raise exception 'invalid_token_hash';
  end if;
  if p_expires_at <= now() or p_expires_at > now() + interval '25 hours' then
    raise exception 'invalid_expiry';
  end if;
  perform 1 from public.family_links
   where senior_user_id = p_senior_user_id
     and family_user_id = p_family_user_id;
  if not found then
    raise exception 'family_link_not_found';
  end if;

  insert into public.mimamori_confirmation_tokens (
    token_hash, senior_user_id, family_user_id, expires_at
  ) values (
    p_token_hash, p_senior_user_id, p_family_user_id, p_expires_at
  )
  on conflict (token_hash) do update
    set expires_at = excluded.expires_at
  returning id into v_id;
  return v_id;
end;
$$;

create or replace function public.consume_confirmation_token(
  p_token_hash text,
  p_senior_user_id text,
  p_family_user_id text
)
returns jsonb
language plpgsql
set search_path = public
as $$
declare
  v_token public.mimamori_confirmation_tokens%rowtype;
begin
  select * into v_token
    from public.mimamori_confirmation_tokens
   where token_hash = p_token_hash
     and senior_user_id = p_senior_user_id
     and family_user_id = p_family_user_id
   for update;

  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;
  if v_token.consumed_at is not null then
    return jsonb_build_object('ok', false, 'reason', 'already_consumed');
  end if;
  if v_token.expires_at <= now() then
    return jsonb_build_object('ok', false, 'reason', 'expired');
  end if;

  perform 1 from public.family_links
   where senior_user_id = p_senior_user_id
     and family_user_id = p_family_user_id;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'family_link_not_found');
  end if;

  update public.mimamori_confirmation_tokens
     set consumed_at = now()
   where id = v_token.id;

  insert into public.confirmations (senior_user_id, family_user_id)
  values (p_senior_user_id, p_family_user_id);

  return jsonb_build_object('ok', true);
end;
$$;

create or replace function public.activate_proxy_consent(
  p_consent_id bigint,
  p_senior_user_id text
)
returns boolean
language plpgsql
set search_path = public
as $$
declare
  v_id bigint;
begin
  update public.mimamori_consents
     set status = 'active'
   where id = p_consent_id
     and senior_user_id = p_senior_user_id
     and granted_relation = 'proxy'
     and status = 'pending'
  returning id into v_id;
  return v_id is not null;
end;
$$;

revoke execute on function public.issue_confirmation_token(text,text,text,timestamptz)
  from public, anon, authenticated;
revoke execute on function public.consume_confirmation_token(text,text,text)
  from public, anon, authenticated;
revoke execute on function public.activate_proxy_consent(bigint,text)
  from public, anon, authenticated;
grant execute on function public.issue_confirmation_token(text,text,text,timestamptz) to service_role;
grant execute on function public.consume_confirmation_token(text,text,text) to service_role;
grant execute on function public.activate_proxy_consent(bigint,text) to service_role;

revoke update, delete on table public.mimamori_audit_logs from service_role;

commit;
