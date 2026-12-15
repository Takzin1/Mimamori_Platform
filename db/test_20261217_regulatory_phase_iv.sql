begin;
insert into public.mimamori_orgs(id,name,org_type,staff_key,admin_key)
values ('rg-v4-a','fixture','municipality','unused','unused'),('rg-v4-b','fixture','municipality','unused','unused');
insert into public.regulatory_members(org_id,user_id,role) values
 ('rg-v4-a','00000000-0000-0000-0000-000000000401','reviewer'),
 ('rg-v4-a','00000000-0000-0000-0000-000000000402','viewer'),
 ('rg-v4-b','00000000-0000-0000-0000-000000000403','reviewer');
insert into public.regulatory_document_grants(org_id,user_id,document_id,access) values
 ('rg-v4-a','00000000-0000-0000-0000-000000000401','manual','approve');
insert into public.regulatory_workspaces(org_id,revision,audit_head,state)
values ('rg-v4-a',1,repeat('a',64),
  '{"regulations":[],"documents":[{"document_id":"manual","document_version":"v1"}],
    "proposals":[],"runs":[{"id":"run","corpus":[{"documentId":"manual"}],
      "recovery":{"candidates":[{"id":"candidate","documentId":"manual","version":"v1","tier":2}]}}]}');
set local role service_role;
do $test$
declare
  reviewer uuid := '00000000-0000-0000-0000-000000000401';
  viewer uuid := '00000000-0000-0000-0000-000000000402';
  other_org uuid := '00000000-0000-0000-0000-000000000403';
  event jsonb := jsonb_build_object('actor',reviewer::text,'action','candidate_decide','previous_hash',repeat('a',64),
    'event_hash',repeat('b',64),'timestamp','2026-12-15T00:00:00Z',
    'detail',jsonb_build_object('candidateId','candidate','runId','run','decision','ON_HOLD'));
begin
  if has_table_privilege('service_role','public.regulatory_queue_v4','select')
    or has_function_privilege('authenticated','public.regulatory_queue_decide_v4(text,uuid,integer,integer,jsonb)','execute')
    then raise exception 'permissions'; end if;
  begin
    perform public.regulatory_queue_read_v4('rg-v4-a',other_org,'run');
    raise exception 'other tenant could read'; exception when insufficient_privilege then null;
  end;
  begin
    perform public.regulatory_queue_decide_v4('rg-v4-a',viewer,1,0,jsonb_set(event,'{actor}',to_jsonb(viewer)));
    raise exception 'viewer could write'; exception when insufficient_privilege then null;
  end;
  if not public.regulatory_queue_decide_v4('rg-v4-a',reviewer,1,0,event) then raise exception 'reviewer could not write'; end if;
  if public.regulatory_queue_decide_v4('rg-v4-a',reviewer,1,0,event) then raise exception 'stale workspace accepted'; end if;
  if public.regulatory_queue_decide_v4('rg-v4-a',reviewer,2,0,jsonb_set(event,'{previous_hash}',to_jsonb(repeat('b',64))))
    then raise exception 'stale candidate revision accepted'; end if;
  if public.regulatory_queue_read_v4('rg-v4-a',viewer,'run') <> '[]' or
    public.regulatory_queue_read_v4('rg-v4-a',reviewer,'run')#>>'{0,decision}' <> 'ON_HOLD'
    then raise exception 'read scope'; end if;
end $test$;
reset role;
do $test$
begin
  if (select audit_head from public.regulatory_workspaces where org_id='rg-v4-a') <> repeat('b',64)
    or not exists(select 1 from public.regulatory_events where org_id='rg-v4-a' and revision=2 and event->>'action'='candidate_decide')
    then raise exception 'audit update not atomic'; end if;
end $test$;
rollback;
