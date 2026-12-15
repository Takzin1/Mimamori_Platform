begin;
insert into public.mimamori_orgs(id,name,org_type,staff_key,admin_key)
values('rg-v3-a','a','municipality','unused','unused'),('rg-v3-b','b','municipality','unused','unused')
on conflict do nothing;
insert into public.regulatory_members(org_id,user_id,role) values
 ('rg-v3-a','00000000-0000-0000-0000-000000000301','editor'),
 ('rg-v3-a','00000000-0000-0000-0000-000000000302','viewer'),
 ('rg-v3-b','00000000-0000-0000-0000-000000000303','reviewer');
insert into public.regulatory_document_grants(org_id,user_id,document_id,access)
values ('rg-v3-a','00000000-0000-0000-0000-000000000301','doc','edit');
insert into public.regulatory_workspaces(org_id,revision,audit_head,state) values
('rg-v3-a',1,repeat('b',64),
 '{"regulations":[],"runs":[],"proposals":[],"documents":[{"document_id":"doc","document_version":"v1","parser_version":"p1",
   "segments":[{"segment_id":"s1","content_hash":"c1"},{"segment_id":"s2","content_hash":"c2"}]}]}');
set local role service_role;
do $test$
declare
  ed uuid := '00000000-0000-0000-0000-000000000301';
  view_only uuid := '00000000-0000-0000-0000-000000000302';
  other uuid := '00000000-0000-0000-0000-000000000303';
  v1 jsonb := '[{"documentId":"doc","documentVersion":"v1","parser":"p1","model":"m1",
    "segments":[{"segmentId":"s1","hash":"c1"},{"segmentId":"s2","hash":"c2"}]}]';
  event jsonb := '{"eventId":"00000000-0000-0000-0000-000000000311","sessionId":"00000000-0000-0000-0000-000000000312",
    "event":"EDIT","consent":true,"durationMs":123}';
begin
  if has_table_privilege('service_role','public.regulatory_index_v3','select') or
     has_table_privilege('authenticated','public.regulatory_review_metrics_v3','select') or
     has_function_privilege('authenticated','public.regulatory_index_load_v3(text,uuid,text)','execute')
  then raise exception 'index privilege'; end if;
  if public.regulatory_index_save_v3('rg-v3-a',ed,v1) <> 1 then raise exception 'initial index'; end if;
  if public.regulatory_index_save_v3('rg-v3-a',ed,v1) <> 0 then raise exception 'idempotent write'; end if;
  if jsonb_array_length(public.regulatory_index_load_v3('rg-v3-a',ed,'m1')) <> 1
    or public.regulatory_index_load_v3('rg-v3-a',ed,'m2') <> '[]'
    or public.regulatory_index_load_v3('rg-v3-a',view_only,'m1') <> '[]'
  then raise exception 'scoped load'; end if;
  begin perform public.regulatory_index_load_v3('rg-v3-a',other,'m1');
    raise exception 'cross-tenant index read'; exception when insufficient_privilege then null; end;
  begin perform public.regulatory_index_save_v3('rg-v3-a',view_only,v1);
    raise exception 'viewer index write'; exception when insufficient_privilege then null; end;
  perform public.regulatory_review_metrics_v3('rg-v3-a',ed,event);
  perform public.regulatory_review_metrics_v3('rg-v3-a',ed,event);
  if public.regulatory_review_metrics_v3('rg-v3-a',ed)->>'measuredOperationMs' <> '123'
    or public.regulatory_review_metrics_v3('rg-v3-a',view_only)->>'samples' <> '0'
  then raise exception 'telemetry scope or deduplication'; end if;
  begin perform public.regulatory_review_metrics_v3('rg-v3-a',ed,event-'consent');
    raise exception 'consent bypass'; exception when raise_exception then
      if sqlerrm <> 'regulatory_consent_required' then raise; end if;
  end;
end $test$;
reset role;
update public.regulatory_workspaces set state=jsonb_set(state,'{documents}',state->'documents' ||
  '[{"document_id":"doc","document_version":"v2","parser_version":"p1","segments":[{"segment_id":"s1","content_hash":"c1"}]}]'::jsonb)
where org_id='rg-v3-a';
set local role service_role;
do $test$
declare
  ed uuid := '00000000-0000-0000-0000-000000000301';
  old jsonb := '[{"documentId":"doc","documentVersion":"v1","parser":"p1","model":"m1",
    "segments":[{"segmentId":"s1","hash":"c1"},{"segmentId":"s2","hash":"c2"}]}]';
  fresh jsonb := '[{"documentId":"doc","documentVersion":"v2","parser":"p1","model":"m1","segments":[{"segmentId":"s1","hash":"c1"}]}]';
begin
  if public.regulatory_index_save_v3('rg-v3-a',ed,fresh) <> 1 then raise exception 'v2 worker failed'; end if;
  if public.regulatory_index_save_v3('rg-v3-a',ed,old) <> 0 then raise exception 'delayed v1 worker was accepted'; end if;
  if public.regulatory_index_load_v3('rg-v3-a',ed,'m1') is distinct from fresh then raise exception 'deleted segment survived'; end if;
end $test$;
rollback;
