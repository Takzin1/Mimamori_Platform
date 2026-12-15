-- db/test_20260927_atomic_invariants.sql
-- Behavioral smoke test for atomic pairing + organization case invariants.
-- Intended for disposable CI databases only.

begin;

insert into public.users (line_user_id, display_name, role)
values
  ('ci-senior', 'CI Senior', 'senior'),
  ('ci-family', 'CI Family', 'family');

select public.issue_legacy_invite(
  'ABC123',
  'ci-senior',
  now() + interval '1 hour'
);

select public.issue_legacy_invite(
  'DEF456',
  'ci-senior',
  now() + interval '1 hour'
);

do $$
declare
  v_unused integer;
  v_old_used boolean;
begin
  select count(*) into v_unused
  from public.invite_codes
  where senior_user_id = 'ci-senior'
    and is_used = false;

  select is_used into v_old_used
  from public.invite_codes
  where code = 'ABC123';

  if v_unused <> 1 then
    raise exception 'expected exactly one unused invite, got %', v_unused;
  end if;
  if v_old_used is distinct from true then
    raise exception 'expected prior invite to be invalidated';
  end if;
end
$$;

select * from public.accept_legacy_pairing('DEF456', 'ci-family');

do $$
declare
  v_links integer;
  v_used boolean;
begin
  select count(*) into v_links
  from public.family_links
  where (senior_user_id = 'ci-senior' and family_user_id = 'ci-family')
     or (senior_user_id = 'ci-family' and family_user_id = 'ci-senior');

  select is_used into v_used
  from public.invite_codes
  where code = 'DEF456';

  if v_links <> 2 then
    raise exception 'expected two directional family links, got %', v_links;
  end if;
  if v_used is distinct from true then
    raise exception 'expected consumed invite';
  end if;
end
$$;

insert into public.mimamori_orgs (id, name, org_type, staff_key, admin_key)
values ('ci-org', 'CI Org', 'shakyo', 'ci-staff-key', 'ci-admin-key');

insert into public.mimamori_consents (
  senior_user_id,
  org_id,
  granted_by,
  granted_relation,
  status
)
values (
  'ci-senior',
  'ci-org',
  'ci-senior',
  'self',
  'active'
);

create temporary table ci_case_results (
  case_id bigint,
  created boolean
);

insert into ci_case_results
select * from public.open_org_case_atomic('ci-org', 'ci-senior', 'CI Staff');

insert into ci_case_results
select * from public.open_org_case_atomic('ci-org', 'ci-senior', 'CI Staff');

do $$
declare
  v_created integer;
  v_reused integer;
  v_distinct_ids integer;
begin
  select count(*) filter (where created), count(*) filter (where not created),
         count(distinct case_id)
  into v_created, v_reused, v_distinct_ids
  from ci_case_results;

  if v_created <> 1 or v_reused <> 1 or v_distinct_ids <> 1 then
    raise exception
      'case invariant mismatch: created %, reused %, distinct ids %',
      v_created, v_reused, v_distinct_ids;
  end if;
end
$$;

do $$
begin
  begin
    insert into public.mimamori_cases (org_id, senior_user_id, opened_by)
    values ('ci-org', 'ci-senior', 'Direct duplicate');
    raise exception 'expected open-case unique violation';
  exception
    when unique_violation then
      null;
  end;
end
$$;

update public.mimamori_consents
set status = 'revoked',
    revoked_at = now()
where org_id = 'ci-org'
  and senior_user_id = 'ci-senior'
  and status = 'active';

do $$
begin
  begin
    perform *
    from public.open_org_case_atomic('ci-org', 'ci-senior', 'CI Staff');
    raise exception 'expected no_active_consent';
  exception
    when raise_exception then
      if sqlerrm <> 'no_active_consent' then
        raise;
      end if;
  end;
end
$$;

rollback;
