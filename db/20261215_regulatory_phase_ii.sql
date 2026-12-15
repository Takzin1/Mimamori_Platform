begin;

alter table public.regulatory_members drop constraint regulatory_members_role_check;
alter table public.regulatory_members add constraint regulatory_members_role_check
  check (role in ('viewer', 'staff', 'editor', 'reviewer'));

create table public.regulatory_document_grants (
  org_id text not null,
  user_id uuid not null,
  document_id text not null check (document_id ~ '^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$'),
  access text not null check (access in ('view', 'edit', 'approve')),
  primary key (org_id, user_id, document_id),
  foreign key (org_id, user_id) references public.regulatory_members(org_id, user_id) on delete cascade
);
create table public.regulatory_rate (
  org_id text not null,
  user_id uuid not null,
  minute timestamptz not null,
  requests integer not null check (requests >= 1),
  primary key (org_id, user_id),
  foreign key (org_id, user_id) references public.regulatory_members(org_id, user_id) on delete cascade
);
alter table public.regulatory_document_grants enable row level security;
alter table public.regulatory_rate enable row level security;
revoke all on public.regulatory_document_grants, public.regulatory_rate
  from public, anon, authenticated, service_role;
revoke all on public.regulatory_members, public.regulatory_workspaces, public.regulatory_events from service_role;
revoke execute on function public.commit_regulatory(text, uuid, integer, jsonb, jsonb) from service_role;

-- Trusted backend only. End-user identity is verified against Supabase Auth before invoking.
-- Membership, document rights, rate accounting and snapshot are read together.
create function public.regulatory_read_v2(p_org text, p_actor uuid, p_project boolean default false)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_role text;
  v_count integer;
  v_minute timestamptz := date_trunc('minute', statement_timestamp());
  v_snapshot jsonb;
  v_grants jsonb;
begin
  select role into v_role from public.regulatory_members where org_id = p_org and user_id = p_actor for share;
  if v_role is null then raise exception 'regulatory_forbidden' using errcode = '42501'; end if;
  insert into public.regulatory_rate as r(org_id, user_id, minute, requests) values (p_org, p_actor, v_minute, 1)
    on conflict (org_id, user_id) do update
    set requests = case when r.minute = excluded.minute then r.requests + 1 else 1 end, minute = excluded.minute
    where r.minute <> excluded.minute or r.requests < 90
    returning requests into v_count;
  if v_count is null then return '{"limited":true}'::jsonb; end if;
  select coalesce(jsonb_object_agg(document_id, access), '{}') into v_grants
    from public.regulatory_document_grants where org_id = p_org and user_id = p_actor;
  select jsonb_build_object('state', state, 'revision', revision, 'head', audit_head) into v_snapshot
    from public.regulatory_workspaces where org_id = p_org;
  if p_project and v_snapshot is not null then
    v_snapshot := jsonb_set(v_snapshot, '{state,documents}', (
      select coalesce(jsonb_agg(x order by ord), '[]')
      from jsonb_array_elements(v_snapshot#>'{state,documents}') with ordinality d(x,ord)
      where v_grants ? (x->>'document_id')));
    v_snapshot := jsonb_set(v_snapshot, '{state,proposals}', (
      select coalesce(jsonb_agg(x order by ord), '[]')
      from jsonb_array_elements(v_snapshot#>'{state,proposals}') with ordinality d(x,ord)
      where v_grants ? (x#>>'{patch,document_id}')));
  end if;
  return jsonb_build_object('role', v_role, 'grants', v_grants, 'snapshot', v_snapshot);
end;
$$;

create function public.regulatory_audit_v2(p_org text, p_actor uuid, p_revision integer, p_offset integer)
returns table (revision integer, event jsonb)
language plpgsql security definer set search_path = ''
as $$
begin
  if not exists(select 1 from public.regulatory_members where org_id = p_org and user_id = p_actor and role = 'reviewer')
    then raise exception 'regulatory_forbidden' using errcode = '42501'; end if;
  return query select a.revision, a.event from public.regulatory_events a
    where a.org_id = p_org and a.revision <= p_revision and a.revision > p_offset
    order by a.revision limit 100;
end;
$$;

create function public.regulatory_commit_v2(p_org text, p_actor uuid, p_revision integer, p_state jsonb, p_event jsonb)
returns boolean
language plpgsql security definer set search_path = ''
as $$
declare
  v_role text;
  v_action text := p_event->>'action';
  v_decision text := p_event#>>'{detail,decision}';
  v_old jsonb;
  v_revision integer;
  v_head text;
  v_document text;
  v_access text;
  v_required text;
  v_name text;
  v_previous jsonb;
  v_next jsonb;
  v_item jsonb;
  v_proposed jsonb;
  v_current_version text;
  v_delta integer;
  v_proposal_id text := p_event#>>'{detail,proposalId}';
begin
  select role into v_role from public.regulatory_members
    where org_id = p_org and user_id = p_actor for share;
  if v_role is null or (p_event->>'actor') is distinct from p_actor::text or v_action is null
    or v_action not in ('upload','ingest','analyze','propose','review','apply','rollback','command.error','dependency','temporal_record','monitor_register','monitor_poll','analysis_queue','analysis_job_run')
    or (v_action in ('ingest','apply','rollback','dependency','temporal_record','monitor_register','monitor_poll') and v_role <> 'reviewer')
    or (v_action in ('upload','propose') and v_role not in ('staff','editor'))
    or (v_action in ('analyze','analysis_queue','analysis_job_run') and v_role = 'viewer')
    or (v_action = 'review' and (
         v_decision is null or v_decision not in ('edit','hold','reject','approve') or
         (v_decision = 'edit' and v_role not in ('staff','editor')) or
         (v_decision <> 'edit' and v_role <> 'reviewer')))
  then raise exception 'regulatory_forbidden' using errcode = '42501'; end if;

  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('regulatory:' || p_org, 0));
  select state, revision, audit_head into v_old, v_revision, v_head
    from public.regulatory_workspaces where org_id = p_org;
  if coalesce(v_revision, 0) <> p_revision then return false; end if;
  if (p_event->>'previous_hash') is distinct from v_head then raise exception 'regulatory_audit_head_mismatch'; end if;
  if p_revision >= 5000 or octet_length(p_state::text) > 24000000 then raise exception 'regulatory_quota'; end if;
  -- Lock current grants against revocation during the mutation.
  perform 1 from public.regulatory_document_grants where org_id = p_org and user_id = p_actor for share;

  v_old := coalesce(v_old, '{"regulations":[],"documents":[],"runs":[],"proposals":[],"dependencies":[],"temporalRecords":[]}'::jsonb);
  if jsonb_typeof(p_state) is distinct from 'object'
    or jsonb_typeof(p_state->'regulations') is distinct from 'array'
    or jsonb_typeof(p_state->'documents') is distinct from 'array'
    or jsonb_typeof(p_state->'runs') is distinct from 'array'
    or jsonb_typeof(p_state->'proposals') is distinct from 'array'
    or exists(select 1 from jsonb_object_keys(p_state) k where k not in ('regulations','documents','runs','proposals','dependencies','temporalRecords','watches','observations','analysisJobs','jobAttempts'))
    then raise exception 'regulatory_forbidden' using errcode = '42501'; end if;
  foreach v_name in array array['regulations','documents','runs','proposals','dependencies','temporalRecords','watches','observations','analysisJobs','jobAttempts'] loop
    v_previous := coalesce(v_old->v_name, '[]');
    v_next := coalesce(p_state->v_name, '[]');
    v_delta := jsonb_array_length(v_next) - jsonb_array_length(v_previous);
    if v_name = 'proposals' and v_action in ('propose','review','apply','rollback') then
      if v_delta <> (case when v_action = 'propose' then 1 else 0 end)
        or (select count(*) from jsonb_array_elements(v_next) x where x#>>'{patch,proposal_id}' = v_proposal_id) <> 1
        or (select coalesce(jsonb_agg(x order by ord), '[]') from jsonb_array_elements(v_next) with ordinality a(x,ord)
              where x#>>'{patch,proposal_id}' is distinct from v_proposal_id)
           is distinct from
           (select coalesce(jsonb_agg(x order by ord), '[]') from jsonb_array_elements(v_previous) with ordinality a(x,ord)
              where x#>>'{patch,proposal_id}' is distinct from v_proposal_id)
      then raise exception 'regulatory_forbidden' using errcode = '42501'; end if;
      select x into v_item from jsonb_array_elements(case when v_action = 'propose' then v_next else v_previous end) x
        where x#>>'{patch,proposal_id}' = v_proposal_id;
      v_document := v_item#>>'{patch,document_id}';
      if not exists(select 1 from jsonb_array_elements(v_next) x where x#>>'{patch,proposal_id}' = v_proposal_id
          and x#>>'{patch,document_id}' = v_document) then raise exception 'regulatory_forbidden' using errcode = '42501'; end if;
      v_required := case when v_action = 'propose' or v_decision = 'edit' then 'edit' else 'approve' end;
      select x into v_proposed from jsonb_array_elements(v_next) x where x#>>'{patch,proposal_id}' = v_proposal_id;
      if (v_action = 'propose' and ((v_proposed->>'createdBy') is distinct from p_actor::text or
          v_proposed->>'status' not in ('PROPOSED','REVIEW_REQUIRED') or v_proposed ? 'approvedHash'))
        or (v_action = 'review' and (
          coalesce(v_item->>'status','') not in ('PROPOSED','REVIEW_REQUIRED')
          or coalesce(v_proposed->>'status','') <> (case v_decision when 'approve' then 'APPROVED'
            when 'reject' then 'REJECTED' else 'REVIEW_REQUIRED' end)
          or (v_decision = 'approve' and (p_actor::text in (coalesce(v_item->>'createdBy',''), coalesce(v_item->>'editedBy',''))
            or coalesce(v_proposed->>'approvedHash','') !~ '^[a-f0-9]{64}$'
            or (v_proposed->>'approvedHash') is distinct from (p_event#>>'{detail,approvedHash}')))
          or ((v_proposed->>'createdBy') is distinct from (v_item->>'createdBy'))
          or (v_decision = 'edit' and (v_proposed->>'editedBy') is distinct from p_actor::text)
          or (v_decision <> 'edit' and (v_item->'patch') is distinct from (v_proposed->'patch'))
          or (v_decision = 'edit' and ((v_item->'patch') - 'proposed_text'::text) is distinct from ((v_proposed->'patch') - 'proposed_text'::text))))
        or (v_action = 'apply' and (coalesce(v_item->>'status','') <> 'APPROVED'
          or coalesce(v_item->>'approvedHash','') !~ '^[a-f0-9]{64}$'
          or (v_item->>'approvedHash') is distinct from (v_proposed->>'approvedHash')
          or (v_item->'patch') is distinct from (v_proposed->'patch')
          or coalesce(v_proposed->>'status','') not in ('VERIFIED','CONFLICT')
          or (v_proposed->>'status' = 'VERIFIED' and coalesce(p_event#>>'{detail,verification,status}','') not in ('VERIFIED','WARNING'))))
        or (v_action = 'rollback' and (coalesce(v_item->>'status','') <> 'VERIFIED'
          or (v_proposed->>'status') is distinct from 'ROLLED_BACK'
          or (v_item->'patch') is distinct from (v_proposed->'patch')))
      then raise exception 'regulatory_forbidden' using errcode = '42501'; end if;
    elsif v_name = 'runs' and v_action = 'analysis_job_run' then
      if v_delta <> (case when p_event#>>'{detail,status}' = 'DONE' then 1 else 0 end)
        or exists(select 1 from jsonb_array_elements(v_previous) with ordinality a(x,ord)
          where (v_next->((ord-1)::int)) is distinct from x)
        then raise exception 'regulatory_forbidden' using errcode = '42501'; end if;
    elsif v_name = 'regulations' and v_action = 'monitor_poll' then
      if v_delta < 0 or v_delta > 2 or exists(
        select 1 from jsonb_array_elements(v_previous) with ordinality a(x,ord)
        where (v_next->((ord-1)::int)) is distinct from x)
        then raise exception 'regulatory_forbidden' using errcode = '42501'; end if;
    elsif (v_name = 'analysisJobs' and v_action = 'analysis_queue') or (v_name = 'jobAttempts' and v_action = 'analysis_job_run')
       or (v_name = 'watches' and v_action = 'monitor_register') or (v_name = 'observations' and v_action = 'monitor_poll')
       or (v_name = 'regulations' and v_action = 'ingest') or (v_name = 'runs' and v_action = 'analyze')
       or (v_name = 'documents' and v_action in ('upload','apply','rollback')) or (v_name = 'dependencies' and v_action = 'dependency')
       or (v_name = 'temporalRecords' and v_action = 'temporal_record') then
      if v_delta not in (0, 1) or (v_delta = 0 and not (v_action = 'apply' and p_event#>>'{detail,status}' = 'CONFLICT'))
        or exists(select 1 from jsonb_array_elements(v_previous) with ordinality a(x,ord)
                  where (v_next->((ord-1)::int)) is distinct from x)
        then raise exception 'regulatory_forbidden' using errcode = '42501'; end if;
    elsif v_next is distinct from v_previous then raise exception 'regulatory_forbidden' using errcode = '42501';
    end if;
  end loop;

  if v_action = 'analysis_queue' and (p_state#>>'{analysisJobs,-1,actorId}') is distinct from p_actor::text
    then raise exception 'regulatory_forbidden' using errcode = '42501'; end if;
  if v_action = 'analysis_job_run' and not exists(
    select 1 from jsonb_array_elements(p_state->'analysisJobs') x where x->>'id' = p_state#>>'{jobAttempts,-1,jobId}'
      and x->>'actorId' = p_actor::text)
    then raise exception 'regulatory_forbidden' using errcode = '42501'; end if;
  if (v_action = 'analyze' or (v_action = 'analysis_job_run' and p_event#>>'{detail,status}' = 'DONE')) and exists(
     select 1 from jsonb_array_elements(coalesce(p_state#>'{runs,-1,corpus}', '[]')) x
     where not exists(select 1 from public.regulatory_document_grants
       where org_id = p_org and user_id = p_actor and document_id = x->>'documentId'))
    then raise exception 'regulatory_forbidden' using errcode = '42501'; end if;
  if v_action = 'dependency' and exists (
     select 1 from jsonb_array_elements(jsonb_build_array(p_state#>'{dependencies,-1,from}', p_state#>'{dependencies,-1,to}')) x
     where x->>'kind' = 'document' and not exists(select 1 from public.regulatory_document_grants
       where org_id = p_org and user_id = p_actor and document_id = x->>'id' and access = 'approve'))
    then raise exception 'regulatory_forbidden' using errcode = '42501'; end if;
  if v_action = 'upload' then
    v_document := p_state#>>'{documents,-1,document_id}';
    if exists(select 1 from jsonb_array_elements(v_old->'documents') x where x->>'document_id' = v_document) then
      v_required := 'edit';
    else
      insert into public.regulatory_document_grants(org_id,user_id,document_id,access)
        values(p_org,p_actor,v_document,'edit') on conflict do nothing;
      v_required := 'edit';
    end if;
  end if;
  if v_action in ('apply','rollback') and jsonb_array_length(p_state->'documents') > jsonb_array_length(v_old->'documents')
    and (p_state#>>'{documents,-1,document_id}') is distinct from v_document
  then raise exception 'regulatory_forbidden' using errcode = '42501'; end if;
  if v_action in ('apply','rollback') then
    select x->>'document_version' into v_current_version from jsonb_array_elements(v_old->'documents')
      with ordinality a(x,ord) where x->>'document_id' = v_document order by ord desc limit 1;
    if (v_proposed->>'status' = 'VERIFIED' and (
          v_current_version is distinct from v_item#>>'{patch,document_version}' or
          (v_proposed->>'appliedVersion') is distinct from p_state#>>'{documents,-1,document_version}'))
       or (v_action = 'rollback' and v_current_version is distinct from v_item->>'appliedVersion')
    then raise exception 'regulatory_forbidden' using errcode = '42501'; end if;
  end if;
  if v_required is not null then
    select access into v_access from public.regulatory_document_grants
      where org_id = p_org and user_id = p_actor and document_id = v_document;
    if v_access is distinct from v_required then raise exception 'regulatory_forbidden' using errcode = '42501'; end if;
  end if;

  insert into public.regulatory_workspaces(org_id, revision, audit_head, state)
    values (p_org, p_revision + 1, p_event->>'event_hash', p_state)
    on conflict (org_id) do update set revision = excluded.revision, audit_head = excluded.audit_head, state = excluded.state;
  insert into public.regulatory_events(org_id, revision, event) values (p_org, p_revision + 1, p_event);
  return true;
end;
$$;
revoke all on function public.regulatory_read_v2(text,uuid,boolean), public.regulatory_audit_v2(text,uuid,integer,integer),
  public.regulatory_commit_v2(text,uuid,integer,jsonb,jsonb) from public, anon, authenticated;
grant execute on function public.regulatory_read_v2(text,uuid,boolean), public.regulatory_audit_v2(text,uuid,integer,integer),
  public.regulatory_commit_v2(text,uuid,integer,jsonb,jsonb) to service_role;
commit;
