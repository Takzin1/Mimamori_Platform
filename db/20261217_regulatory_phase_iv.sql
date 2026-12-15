begin;
create table public.regulatory_queue_v4 (
  org_id text not null references public.mimamori_orgs(id),
  run_id text not null,
  candidate_id text not null,
  document_id text not null,
  decision text not null check (decision in ('CONFIRMED','OUT_OF_SCOPE','ON_HOLD')),
  revision integer not null check (revision > 0),
  changed_at timestamptz not null,
  primary key (org_id, run_id, candidate_id)
);
alter table public.regulatory_queue_v4 enable row level security;
revoke all on public.regulatory_queue_v4 from public, anon, authenticated, service_role;

create function public.regulatory_queue_read_v4(p_org text,p_actor uuid,p_run text)
returns jsonb language plpgsql security definer set search_path = '' as $$
begin
  if not exists(select 1 from public.regulatory_members where org_id=p_org and user_id=p_actor)
    then raise exception 'regulatory_forbidden' using errcode='42501'; end if;
  return (select coalesce(jsonb_agg(jsonb_build_object('candidateId',q.candidate_id,
      'decision',q.decision,'at',q.changed_at,'revision',q.revision) order by q.candidate_id), '[]')
    from public.regulatory_queue_v4 q join public.regulatory_document_grants g
      on g.org_id=q.org_id and g.document_id=q.document_id and g.user_id=p_actor
    where q.org_id=p_org and q.run_id=p_run);
end $$;

create function public.regulatory_queue_decide_v4(p_org text,p_actor uuid,p_revision integer,p_decision_revision integer,p_event jsonb)
returns boolean language plpgsql security definer set search_path = '' as $$
declare
  v_role text;
  v_state jsonb;
  v_head text;
  v_revision integer;
  v_run jsonb;
  v_item jsonb;
  v_document text;
  v_grant text;
  v_run_id text := p_event#>>'{detail,runId}';
  v_candidate_id text := p_event#>>'{detail,candidateId}';
  v_decision text := p_event#>>'{detail,decision}';
  v_item_revision integer;
begin
  select role into v_role from public.regulatory_members where org_id=p_org and user_id=p_actor for share;
  if v_role is null or v_role not in ('editor','staff','reviewer') or
    (p_event->>'actor') is distinct from p_actor::text or
    (p_event->>'action') is distinct from 'candidate_decide' or v_decision is null or
    v_decision not in ('CONFIRMED','OUT_OF_SCOPE','ON_HOLD') or
    coalesce(p_event->>'event_hash','') !~ '^[0-9a-f]{64}$' or
    p_decision_revision is null or p_decision_revision < 0
    then raise exception 'regulatory_forbidden' using errcode='42501'; end if;

  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('regulatory:' || p_org, 0));
  select state,revision,audit_head into v_state,v_revision,v_head from public.regulatory_workspaces where org_id=p_org;
  if v_revision is distinct from p_revision or (p_event->>'previous_hash') is distinct from v_head then return false; end if;
  if v_revision >= 5000 then raise exception 'regulatory_quota'; end if;

  select value into v_run from jsonb_array_elements(v_state->'runs') where value->>'id'=v_run_id;
  select value into v_item from jsonb_array_elements(v_run#>'{recovery,candidates}') where value->>'id'=v_candidate_id;
  v_document := v_item->>'documentId';
  perform 1 from public.regulatory_document_grants where org_id=p_org and user_id=p_actor for share;
  select access into v_grant from public.regulatory_document_grants where org_id=p_org and user_id=p_actor and document_id=v_document;
  if v_item is null or v_grant is distinct from (case when v_role='reviewer' then 'approve' else 'edit' end)
    or exists(select 1 from jsonb_array_elements(v_run->'corpus') x where not exists(
      select 1 from public.regulatory_document_grants g where g.org_id=p_org and g.user_id=p_actor and g.document_id=x->>'documentId'))
    then raise exception 'regulatory_forbidden' using errcode='42501'; end if;

  if (select value->>'document_version' from jsonb_array_elements(v_state->'documents') with ordinality
    where value->>'document_id'=v_document order by ordinality desc limit 1) is distinct from (v_item->>'version') then return false; end if;
  select revision into v_item_revision from public.regulatory_queue_v4
    where org_id=p_org and run_id=v_run_id and candidate_id=v_candidate_id;
  if coalesce(v_item_revision,0) <> p_decision_revision then return false; end if;

  insert into public.regulatory_queue_v4 values
    (p_org,v_run_id,v_candidate_id,v_document,v_decision,v_revision+1,(p_event->>'timestamp')::timestamptz)
    on conflict (org_id,run_id,candidate_id) do update set
      decision=excluded.decision,revision=excluded.revision,changed_at=excluded.changed_at;
  update public.regulatory_workspaces set revision=v_revision+1,audit_head=p_event->>'event_hash' where org_id=p_org;
  insert into public.regulatory_events(org_id,revision,event) values(p_org,v_revision+1,p_event);
  return true;
end $$;

revoke all on function public.regulatory_queue_read_v4(text,uuid,text),
  public.regulatory_queue_decide_v4(text,uuid,integer,integer,jsonb) from public,anon,authenticated;
grant execute on function public.regulatory_queue_read_v4(text,uuid,text),
  public.regulatory_queue_decide_v4(text,uuid,integer,integer,jsonb) to service_role;
alter table public.regulatory_review_metrics_v3 drop constraint regulatory_review_metrics_v3_event_check;
alter table public.regulatory_review_metrics_v3 add constraint regulatory_review_metrics_v3_event_check check
  (event in ('ANALYSIS_START','ANALYSIS_RESULT','PROPOSAL_DISPLAY','CITATION_OPEN','EDIT','APPROVE','REJECT','REANALYZE','EXPORT',
    'AMENDMENT_REVIEW','IMPACT_SEARCH','PROPOSAL_REVIEW','CITATION_REVIEW','MANUAL_REVIEW','UNNEEDED'));
create function public.regulatory_review_export_v4(p_org text,p_actor uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
begin
  if not exists(select 1 from public.regulatory_members where org_id=p_org and user_id=p_actor)
    then raise exception 'regulatory_forbidden' using errcode='42501'; end if;
  return (select coalesce(jsonb_agg(jsonb_build_object('category',event,'samples',samples,
    'activeMs',active_ms,'candidates',candidates) order by event),'[]') from (
      select event,count(*) samples,coalesce(sum(duration_ms) filter (where event in
        ('AMENDMENT_REVIEW','IMPACT_SEARCH','PROPOSAL_REVIEW','CITATION_REVIEW','MANUAL_REVIEW')),0) active_ms,
        coalesce(sum(candidate_count),0) candidates
      from public.regulatory_review_metrics_v3 where org_id=p_org and user_id=p_actor and
        recorded_at >= statement_timestamp() - interval '90 days' group by event
    ) totals);
end $$;
revoke all on function public.regulatory_review_export_v4(text,uuid) from public,anon,authenticated;
grant execute on function public.regulatory_review_export_v4(text,uuid) to service_role;
commit;
