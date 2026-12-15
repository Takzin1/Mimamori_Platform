begin;
create table public.regulatory_index_v3 (
  org_id text not null references public.mimamori_orgs(id),
  document_id text not null,
  document_version text not null,
  model text not null check (length(model) between 1 and 80),
  payload jsonb not null check (jsonb_typeof(payload) = 'object' and octet_length(payload::text) <= 1500000),
  primary key (org_id, document_id, model)
);
alter table public.regulatory_index_v3 enable row level security;
revoke all on public.regulatory_index_v3 from public, anon, authenticated, service_role;

create function public.regulatory_index_load_v3(p_org text, p_actor uuid, p_model text)
returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  if not exists(select 1 from public.regulatory_members where org_id=p_org and user_id=p_actor)
    then raise exception 'regulatory_forbidden' using errcode='42501'; end if;
  return (select coalesce(jsonb_agg(x.payload order by x.document_id), '[]')
    from public.regulatory_index_v3 x
    join public.regulatory_document_grants g on g.org_id=x.org_id and g.document_id=x.document_id and g.user_id=p_actor
    where x.org_id=p_org and x.model=p_model);
end $$;

create function public.regulatory_index_save_v3(p_org text, p_actor uuid, p_payload jsonb)
returns integer
language plpgsql security definer set search_path = '' as $$
declare
  v_role text;
  v_state jsonb;
  v_index jsonb;
  v_doc jsonb;
  v_written integer := 0;
  v_changed integer;
begin
  select role into v_role from public.regulatory_members where org_id=p_org and user_id=p_actor for share;
  if v_role is null or v_role not in ('staff','editor','reviewer')
    then raise exception 'regulatory_forbidden' using errcode='42501'; end if;
  if jsonb_typeof(p_payload) is distinct from 'array' or jsonb_array_length(p_payload)>100
      or octet_length(p_payload::text)>12000000 then raise exception 'regulatory_index_limit'; end if;
  -- Same lock as workflow commits. A worker cannot replace an index for a newer revision.
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('regulatory:' || p_org, 0));
  perform 1 from public.regulatory_document_grants where org_id=p_org and user_id=p_actor for share;
  select state into v_state from public.regulatory_workspaces where org_id=p_org;
  for v_index in select value from jsonb_array_elements(p_payload) loop
    if not exists(select 1 from public.regulatory_document_grants where org_id=p_org and user_id=p_actor
      and document_id=v_index->>'documentId') then raise exception 'regulatory_forbidden' using errcode='42501'; end if;
    select d into v_doc from jsonb_array_elements(v_state->'documents') with ordinality t(d,n)
      where d->>'document_id'=v_index->>'documentId' order by n desc limit 1;
    if v_doc is null or (v_doc->>'document_version') is distinct from (v_index->>'documentVersion') then continue; end if;
    if coalesce(v_doc->>'parser_version','business-doc/1') is distinct from (v_index->>'parser')
      or jsonb_typeof(v_index->'segments') is distinct from 'array'
      or (select count(*) from jsonb_array_elements(v_index->'segments')) <>
         (select count(*) from jsonb_array_elements(v_doc->'segments'))
      or (select count(distinct x->>'segmentId') from jsonb_array_elements(v_index->'segments') x) <>
         (select count(*) from jsonb_array_elements(v_doc->'segments'))
      or exists(select 1 from jsonb_array_elements(v_index->'segments') x where not exists(
        select 1 from jsonb_array_elements(v_doc->'segments') y
        where (y->>'segment_id')=(x->>'segmentId') and (y->>'content_hash')=(x->>'hash')))
      then raise exception 'regulatory_index_mismatch'; end if;
    insert into public.regulatory_index_v3 as old(org_id,document_id,document_version,model,payload)
      values(p_org,v_index->>'documentId',v_index->>'documentVersion',v_index->>'model',v_index)
      on conflict(org_id,document_id,model) do update set document_version=excluded.document_version,payload=excluded.payload
      where old.payload is distinct from excluded.payload;
    get diagnostics v_changed = row_count;
    v_written := v_written + v_changed;
    delete from public.regulatory_index_v3 where org_id=p_org and document_id=v_index->>'documentId'
      and model<>v_index->>'model';
  end loop;
  return v_written;
end $$;
revoke all on function public.regulatory_index_load_v3(text,uuid,text),public.regulatory_index_save_v3(text,uuid,jsonb)
  from public,anon,authenticated;
grant execute on function public.regulatory_index_load_v3(text,uuid,text),public.regulatory_index_save_v3(text,uuid,jsonb) to service_role;

create table public.regulatory_review_metrics_v3 (
  org_id text not null,
  user_id uuid not null,
  event_id uuid not null,
  session_id uuid not null,
  event text not null check (event in ('ANALYSIS_START','ANALYSIS_RESULT','PROPOSAL_DISPLAY','CITATION_OPEN','EDIT','APPROVE','REJECT','REANALYZE','EXPORT')),
  recorded_at timestamptz not null default statement_timestamp(),
  duration_ms integer check (duration_ms between 0 and 180000),
  candidate_count integer check (candidate_count between 0 and 6000),
  primary key(org_id,user_id,event_id),
  foreign key(org_id,user_id) references public.regulatory_members(org_id,user_id) on delete cascade
);
alter table public.regulatory_review_metrics_v3 enable row level security;
revoke all on public.regulatory_review_metrics_v3 from public,anon,authenticated,service_role;

create function public.regulatory_review_metrics_v3(p_org text,p_actor uuid,p_event jsonb default null)
returns jsonb language plpgsql security definer set search_path='' as $$
begin
  if not exists(select 1 from public.regulatory_members where org_id=p_org and user_id=p_actor)
    then raise exception 'regulatory_forbidden' using errcode='42501'; end if;
  if p_event is not null then
    if p_event->'consent' is distinct from 'true'::jsonb then raise exception 'regulatory_consent_required'; end if;
    delete from public.regulatory_review_metrics_v3 where org_id=p_org and user_id=p_actor
      and recorded_at < statement_timestamp()-interval '90 days';
    insert into public.regulatory_review_metrics_v3(org_id,user_id,event_id,session_id,event,duration_ms,candidate_count)
      values(p_org,p_actor,(p_event->>'eventId')::uuid,(p_event->>'sessionId')::uuid,p_event->>'event',
        (p_event->>'durationMs')::integer,(p_event->>'candidateCount')::integer)
      on conflict do nothing;
    return '{"saved":true}'::jsonb;
  end if;
  return (
    with own as (
      select * from public.regulatory_review_metrics_v3 where org_id=p_org and user_id=p_actor
        and recorded_at >= statement_timestamp()-interval '90 days'
    ), sessions as (
      select min(recorded_at) filter(where event in ('ANALYSIS_START','REANALYZE')) as started,
        max(recorded_at) filter(where event='EXPORT') as finished from own group by session_id
    )
    select jsonb_build_object('samples',count(*),'edits',count(*) filter(where event='EDIT'),
      'candidates',coalesce(sum(candidate_count),0),'measuredOperationMs',coalesce(sum(duration_ms),0),
      'completedSessions',(select count(*) from sessions where finished>=started),
      'sessionElapsedMs',(select coalesce(sum(extract(epoch from finished-started)*1000),0)
        from sessions where finished>=started)) from own
  );
end $$;
revoke all on function public.regulatory_review_metrics_v3(text,uuid,jsonb) from public,anon,authenticated;
grant execute on function public.regulatory_review_metrics_v3(text,uuid,jsonb) to service_role;
commit;
