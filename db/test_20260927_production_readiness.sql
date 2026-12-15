-- Disposable CI behavioral test for production-readiness invariants.
begin;

insert into public.users (line_user_id, display_name, role)
values
  ('prd-senior', 'PRD Senior', 'senior'),
  ('prd-family', 'PRD Family', 'family');

insert into public.family_links (senior_user_id, family_user_id)
values ('prd-senior', 'prd-family');

insert into public.mimamori_orgs (id, name, org_type, staff_key, admin_key)
values ('prd-org', 'PRD Org', 'shakyo', 'prd-staff-key', 'prd-admin-key');

select public.issue_confirmation_token(
  repeat('a', 64),
  'prd-senior',
  'prd-family',
  now() + interval '1 hour'
);

do $$
declare
  v_first jsonb;
  v_second jsonb;
  v_count integer;
begin
  v_first := public.consume_confirmation_token(
    repeat('a', 64), 'prd-senior', 'prd-family'
  );
  v_second := public.consume_confirmation_token(
    repeat('a', 64), 'prd-senior', 'prd-family'
  );
  select count(*) into v_count
    from public.confirmations
   where senior_user_id = 'prd-senior'
     and family_user_id = 'prd-family';

  if coalesce((v_first->>'ok')::boolean, false) is distinct from true then
    raise exception 'first confirmation consume must succeed: %', v_first;
  end if;
  if coalesce((v_second->>'ok')::boolean, false) is distinct from false then
    raise exception 'second confirmation consume must be rejected: %', v_second;
  end if;
  if v_count <> 1 then
    raise exception 'confirmation must be recorded exactly once, got %', v_count;
  end if;
end
$$;

insert into public.mimamori_consents (
  senior_user_id, org_id, granted_by, granted_relation, status
)
values (
  'prd-senior', 'prd-org', 'prd-family', 'proxy', 'pending'
);

do $$
declare
  v_id bigint;
  v_active integer;
begin
  select id into v_id
    from public.mimamori_consents
   where senior_user_id = 'prd-senior'
     and org_id = 'prd-org'
     and status = 'pending';

  if not public.activate_proxy_consent(v_id, 'prd-senior') then
    raise exception 'proxy consent activation must succeed for the senior';
  end if;

  select count(*) into v_active
    from public.mimamori_consents
   where senior_user_id = 'prd-senior'
     and org_id = 'prd-org'
     and status = 'active';

  if v_active <> 1 then
    raise exception 'expected exactly one active consent, got %', v_active;
  end if;
end
$$;

do $$
begin
  if not has_table_privilege('service_role', 'public.crisis_state', 'SELECT') then
    raise exception 'service_role must read crisis_state';
  end if;
  if not has_table_privilege('service_role', 'public.crisis_state', 'INSERT') then
    raise exception 'service_role must write crisis_state';
  end if;
  if has_table_privilege('anon', 'public.crisis_state', 'SELECT') then
    raise exception 'anon must not read crisis_state';
  end if;
  if has_table_privilege('service_role', 'public.mimamori_audit_logs', 'UPDATE') then
    raise exception 'service_role must not update audit evidence';
  end if;
  if has_table_privilege('service_role', 'public.mimamori_audit_logs', 'DELETE') then
    raise exception 'service_role must not delete audit evidence';
  end if;
  if not has_table_privilege('service_role', 'public.mimamori_audit_logs', 'INSERT') then
    raise exception 'service_role must retain audit insert privilege';
  end if;
end
$$;

rollback;
