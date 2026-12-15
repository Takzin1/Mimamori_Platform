begin;

insert into public.mimamori_orgs(id, name, org_type, staff_key, admin_key) values
  ('reg-a', 'A', 'municipality', 'unused-staff', 'unused-admin'),
  ('reg-b', 'B', 'municipality', 'unused-staff', 'unused-admin');
insert into public.regulatory_members(org_id, user_id, role) values
  ('reg-a', '00000000-0000-0000-0000-000000000001', 'reviewer'),
  ('reg-a', '00000000-0000-0000-0000-000000000003', 'staff'),
  ('reg-b', '00000000-0000-0000-0000-000000000002', 'reviewer');

do $test$
begin
  if has_table_privilege('authenticated', 'public.regulatory_workspaces', 'select')
    or has_table_privilege('anon', 'public.regulatory_members', 'select')
    or has_function_privilege('authenticated', 'public.commit_regulatory(text,uuid,integer,jsonb,jsonb)', 'execute')
    or has_table_privilege('service_role', 'public.regulatory_events', 'update')
    or has_table_privilege('service_role', 'public.regulatory_events', 'delete')
    or has_table_privilege('service_role', 'public.regulatory_events', 'insert')
  then raise exception 'unexpected privilege'; end if;
end;
$test$;

set local role service_role;
do $test$
declare
  a uuid := '00000000-0000-0000-0000-000000000001';
  b uuid := '00000000-0000-0000-0000-000000000002';
  staff uuid := '00000000-0000-0000-0000-000000000003';
  event jsonb := jsonb_build_object('actor', a, 'action', 'upload', 'previous_hash', null,
    'event_hash', repeat('a',64));
begin
  if not public.commit_regulatory('reg-a', a, 0, '{"test": "initial"}', event)
    then raise exception 'first commit failed'; end if;
  if public.commit_regulatory('reg-a', a, 0, '{"test": "stale"}', event)
    then raise exception 'stale commit accepted'; end if;

  begin
    perform public.commit_regulatory('reg-a', b, 1, '{}', event || jsonb_build_object('actor', b));
    raise exception 'cross-tenant commit accepted';
  exception when insufficient_privilege then null;
  end;

  begin
    perform public.commit_regulatory('reg-a', staff, 1, '{}', event || jsonb_build_object('actor', staff));
    raise exception 'staff upload accepted';
  exception when insufficient_privilege then null;
  end;

  begin
    perform public.commit_regulatory('reg-a', a, 1, '{}', event);
    raise exception 'audit head mismatch accepted';
  exception when raise_exception then
    if sqlerrm <> 'regulatory_audit_head_mismatch' then raise; end if;
  end;

  begin
    perform public.commit_regulatory('reg-a', a, 1, '{}', event ||
      jsonb_build_object('previous_hash', repeat('a',64), 'event_hash', 'invalid'));
    raise exception 'invalid audit event accepted';
  exception when check_violation then null;
  end;

  if (select count(*) from public.regulatory_events where org_id = 'reg-a') <> 1
     or (select revision from public.regulatory_workspaces where org_id = 'reg-a') <> 1
     or (select state->>'test' from public.regulatory_workspaces where org_id = 'reg-a') <> 'initial'
     or exists(select 1 from public.regulatory_workspaces where org_id = 'reg-b')
  then raise exception 'unexpected state after rejected transactions'; end if;
end;
$test$;
rollback;
