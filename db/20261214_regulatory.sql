begin;

create table public.regulatory_members (
  org_id text not null references public.mimamori_orgs(id),
  user_id uuid not null,
  role text not null check (role in ('staff', 'reviewer')),
  primary key (org_id, user_id)
);

create table public.regulatory_workspaces (
  org_id text primary key references public.mimamori_orgs(id),
  revision integer not null check (revision between 1 and 5000),
  audit_head text not null check (audit_head ~ '^[a-f0-9]{64}$'),
  state jsonb not null check (jsonb_typeof(state) = 'object' and octet_length(state::text) <= 24000000)
);

create table public.regulatory_events (
  org_id text not null references public.mimamori_orgs(id),
  revision integer not null check (revision between 1 and 5000),
  event jsonb not null check (jsonb_typeof(event) = 'object'),
  primary key (org_id, revision)
);

alter table public.regulatory_members enable row level security;
alter table public.regulatory_workspaces enable row level security;
alter table public.regulatory_events enable row level security;

revoke all on public.regulatory_members, public.regulatory_workspaces, public.regulatory_events
  from public, anon, authenticated, service_role;
grant select on public.regulatory_members, public.regulatory_workspaces, public.regulatory_events to service_role;
create policy regulatory_members_service_read on public.regulatory_members for select to service_role using (true);
create policy regulatory_workspaces_service_read on public.regulatory_workspaces for select to service_role using (true);
create policy regulatory_events_service_read on public.regulatory_events for select to service_role using (true);

-- All state mutations and their evidence share one transaction. The security-definer
-- function is available only to the existing trusted backend credential.
create function public.commit_regulatory(
  p_org text, p_actor uuid, p_revision integer, p_state jsonb, p_event jsonb
) returns boolean
language plpgsql security definer set search_path = ''
as $$
declare
  v_role text;
  v_revision integer;
  v_head text;
begin
  select role into v_role from public.regulatory_members
    where org_id = p_org and user_id = p_actor for share;
  if v_role is null or (p_event->>'actor') is distinct from p_actor::text
    or (p_event->>'action') is null
    or ((p_event->>'action') = any(array['ingest', 'upload', 'review', 'apply', 'rollback']) and v_role <> 'reviewer')
  then
    raise exception 'regulatory_forbidden' using errcode = '42501';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('regulatory:' || p_org, 0));
  select revision, audit_head into v_revision, v_head
    from public.regulatory_workspaces where org_id = p_org;
  if coalesce(v_revision, 0) <> p_revision then return false; end if;
  if (p_event->>'previous_hash') is distinct from v_head then
    raise exception 'regulatory_audit_head_mismatch';
  end if;
  if p_revision >= 5000 or octet_length(p_state::text) > 24000000 then
    raise exception 'regulatory_quota';
  end if;

  insert into public.regulatory_workspaces(org_id, revision, audit_head, state)
    values (p_org, p_revision + 1, p_event->>'event_hash', p_state)
    on conflict (org_id) do update set revision = excluded.revision, audit_head = excluded.audit_head, state = excluded.state;
  insert into public.regulatory_events(org_id, revision, event)
    values (p_org, p_revision + 1, p_event);
  return true;
end;
$$;

revoke all on function public.commit_regulatory(text, uuid, integer, jsonb, jsonb) from public, anon, authenticated;
grant execute on function public.commit_regulatory(text, uuid, integer, jsonb, jsonb) to service_role;
commit;
