begin;
insert into public.mimamori_orgs(id, name, org_type, staff_key, admin_key)
  values ('phase-ii-a', 'A', 'municipality', 'unused', 'unused'),
         ('phase-ii-b', 'B', 'municipality', 'unused', 'unused');
insert into public.regulatory_members(org_id, user_id, role) values
 ('phase-ii-a','00000000-0000-0000-0000-000000000001','editor'),
 ('phase-ii-a','00000000-0000-0000-0000-000000000002','reviewer'),
 ('phase-ii-a','00000000-0000-0000-0000-000000000003','viewer'),
 ('phase-ii-b','00000000-0000-0000-0000-000000000004','reviewer');
insert into public.regulatory_document_grants(org_id,user_id,document_id,access)
  values ('phase-ii-a','00000000-0000-0000-0000-000000000002','test-doc','approve');

do $test$
begin
  if has_table_privilege('authenticated','public.regulatory_document_grants','select') or
     has_table_privilege('service_role','public.regulatory_workspaces','select') or
     has_table_privilege('service_role','public.regulatory_events','insert') or
     has_function_privilege('authenticated','public.regulatory_read_v2(text,uuid,boolean)','execute') or
     has_function_privilege('service_role','public.commit_regulatory(text,uuid,integer,jsonb,jsonb)','execute')
  then raise exception 'unexpected privilege'; end if;
end
$test$;

set local role service_role;
do $test$
declare
  org text := 'phase-ii-a';
  ed uuid := '00000000-0000-0000-0000-000000000001';
  ap uuid := '00000000-0000-0000-0000-000000000002';
  vw uuid := '00000000-0000-0000-0000-000000000003';
  other_org uuid := '00000000-0000-0000-0000-000000000004';
  st jsonb := '{"documents":[{"document_id":"test-doc","document_version":"v1"}],"regulations":[],"runs":[],"proposals":[]}';
  prop jsonb := '{"patch":{"document_id":"test-doc","document_version":"v1","proposal_id":"p"},"status":"PROPOSED","createdBy":"00000000-0000-0000-0000-000000000001"}';
  evt jsonb;
  attempt jsonb;
begin
  evt := jsonb_build_object('actor',ed,'action','upload','event_hash',repeat('a',64));
  if not public.regulatory_commit_v2(org,ed,0,st,evt) then raise exception 'upload failed'; end if;
  if public.regulatory_read_v2(org,ed)#>>'{grants,test-doc}' <> 'edit' or
     public.regulatory_read_v2(org,ap)#>>'{grants,test-doc}' <> 'approve' or
     (public.regulatory_read_v2(org,vw)#>'{grants,test-doc}') is not null
  then raise exception 'unexpected ACL'; end if;
  if jsonb_array_length(public.regulatory_read_v2(org,vw,true)#>'{snapshot,state,documents}') <> 0
    or jsonb_array_length(public.regulatory_read_v2(org,ap,true)#>'{snapshot,state,documents}') <> 1
  then raise exception 'unscoped document projection'; end if;
  begin
    perform public.regulatory_read_v2(org,other_org);
    raise exception 'cross-tenant read';
  exception when insufficient_privilege then null; end;
  begin
    perform public.regulatory_commit_v2(org,vw,1,st,jsonb_build_object('actor',vw,'action','upload','previous_hash',repeat('a',64)));
    raise exception 'viewer uploaded';
  exception when insufficient_privilege then null; end;
  begin
    perform public.regulatory_commit_v2(org,ed,1,jsonb_set(st,'{runs}',
      '[{"corpus":[{"documentId":"other"}]}]'),jsonb_build_object('actor',ed,'action','analyze','previous_hash',repeat('a',64)));
    raise exception 'authorized an inaccessible analysis';
  exception when insufficient_privilege then null; end;
  st := jsonb_set(st,'{proposals}',jsonb_build_array(prop));
  evt := jsonb_build_object('actor',ed,'action','propose','previous_hash',repeat('a',64),'event_hash',repeat('b',64),
    'detail',jsonb_build_object('proposalId','p'));
  if not public.regulatory_commit_v2(org,ed,1,st,evt) then raise exception 'propose failed'; end if;
  if public.regulatory_commit_v2(org,ed,1,st,evt) then raise exception 'stale CAS written'; end if;
  begin
    perform public.regulatory_commit_v2(org,ap,2,jsonb_set(st,'{proposals,0,status}','"VERIFIED"'),
      jsonb_build_object('actor',ap,'action','apply','previous_hash',repeat('b',64),'detail',
      '{"proposalId":"p","verification":{"status":"VERIFIED"}}'::jsonb));
    raise exception 'unapproved apply accepted';
  exception when insufficient_privilege then null; end;
  begin
    perform public.regulatory_commit_v2(org,ed,2,jsonb_set(st,'{proposals,0,status}','"APPROVED"'),
      jsonb_build_object('actor',ed,'action','review','previous_hash',repeat('b',64),'detail','{"proposalId":"p","decision":"approve"}'::jsonb));
    raise exception 'editor approved';
  exception when insufficient_privilege then null; end;
  st := jsonb_set(st,'{proposals,0}',prop || jsonb_build_object('status','APPROVED','approvedHash',repeat('c',64)));
  evt := jsonb_build_object('actor',ap,'action','review','previous_hash',repeat('b',64),'event_hash',repeat('d',64),
    'detail',jsonb_build_object('proposalId','p','decision','approve','approvedHash',repeat('c',64)));
  if not public.regulatory_commit_v2(org,ap,2,st,evt) then raise exception 'approval failed'; end if;
  st := jsonb_set(jsonb_set(st,'{proposals,0,status}','"VERIFIED"'),'{proposals,0,appliedVersion}','"v2"');
  st := jsonb_set(st,'{documents}',(st->'documents') || '[{"document_id":"test-doc","document_version":"v2"}]');
  attempt := jsonb_build_object('actor',ap,'action','apply','previous_hash',repeat('d',64),'event_hash',repeat('e',64),
    'detail','{"proposalId":"p","verification":{"status":"VERIFIED"}}'::jsonb);
  if not public.regulatory_commit_v2(org,ap,3,st,attempt) then raise exception 'verified apply failed'; end if;
  if (select count(*) from public.regulatory_audit_v2(org,ap,4,0)) <> 4 then raise exception 'missing evidence'; end if;
  begin
    perform public.regulatory_audit_v2(org,ed,4,0);
    raise exception 'editor read audit';
  exception when insufficient_privilege then null; end;
  st := jsonb_set(st,'{analysisJobs}',jsonb_build_array(jsonb_build_object('id','j1','actorId',ed)));
  evt := jsonb_build_object('actor',ed,'action','analysis_queue','previous_hash',repeat('e',64),'event_hash',repeat('5',64));
  if not public.regulatory_commit_v2(org,ed,4,st,evt) then raise exception 'queue commit failed'; end if;
  st := jsonb_set(st,'{jobAttempts}','[{"jobId":"j1","status":"DONE"}]');
  st := jsonb_set(st,'{runs}','[{"corpus":[{"documentId":"test-doc"}]}]');
  attempt := jsonb_build_object('actor',ap,'action','analysis_job_run','previous_hash',repeat('5',64),'event_hash',repeat('6',64),
    'detail','{"status":"DONE"}'::jsonb);
  begin
    perform public.regulatory_commit_v2(org,ap,5,st,attempt);
    raise exception 'unowned job executed';
  exception when insufficient_privilege then null; end;
  if not public.regulatory_commit_v2(org,ed,5,st,attempt || jsonb_build_object('actor',ed))
    then raise exception 'owned job failed'; end if;

  for i in 1..88 loop perform public.regulatory_read_v2(org,vw); end loop;
  if public.regulatory_read_v2(org,vw)->>'limited' is distinct from 'true' then raise exception 'rate gate failed'; end if;
end
$test$;
rollback;
