-- db/verify_20260927_atomic_invariants.sql
-- Read-only verification after db/20260927_atomic_invariants.sql.

select
  to_regprocedure('public.issue_legacy_invite(text,text,timestamptz)') is not null
    as issue_legacy_invite_exists,
  to_regprocedure('public.accept_legacy_pairing(text,text)') is not null
    as accept_legacy_pairing_exists,
  to_regprocedure('public.open_org_case_atomic(text,text,text)') is not null
    as open_org_case_atomic_exists;

select
  indexname,
  indexdef
from pg_indexes
where schemaname = 'public'
  and indexname = 'mimamori_cases_one_open_per_subject_idx';

select
  has_function_privilege('service_role', 'public.issue_legacy_invite(text,text,timestamptz)', 'EXECUTE')
    as service_role_can_issue_invite,
  has_function_privilege('anon', 'public.issue_legacy_invite(text,text,timestamptz)', 'EXECUTE')
    as anon_can_issue_invite,
  has_function_privilege('authenticated', 'public.issue_legacy_invite(text,text,timestamptz)', 'EXECUTE')
    as authenticated_can_issue_invite,
  has_function_privilege('service_role', 'public.accept_legacy_pairing(text,text)', 'EXECUTE')
    as service_role_can_accept_pairing,
  has_function_privilege('anon', 'public.accept_legacy_pairing(text,text)', 'EXECUTE')
    as anon_can_accept_pairing,
  has_function_privilege('authenticated', 'public.accept_legacy_pairing(text,text)', 'EXECUTE')
    as authenticated_can_accept_pairing,
  has_function_privilege('service_role', 'public.open_org_case_atomic(text,text,text)', 'EXECUTE')
    as service_role_can_open_case,
  has_function_privilege('anon', 'public.open_org_case_atomic(text,text,text)', 'EXECUTE')
    as anon_can_open_case,
  has_function_privilege('authenticated', 'public.open_org_case_atomic(text,text,text)', 'EXECUTE')
    as authenticated_can_open_case;

select org_id, senior_user_id, count(*) as open_case_count
from public.mimamori_cases
where status not in ('resolved','false_alarm')
group by org_id, senior_user_id
having count(*) > 1;
