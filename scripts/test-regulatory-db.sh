#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
pg_container="mimamori-pg17-$(date +%s)-$$"
docker run --rm -d --name "$pg_container" -e POSTGRES_PASSWORD=synthetic-only -e POSTGRES_DB=mimamori_ci postgres:17 >/dev/null
race_results=$(mktemp -d)
trap 'docker stop "$pg_container" >/dev/null 2>&1 || true; rm -r "$race_results"' EXIT
for attempt in {1..30}; do
  if docker exec "$pg_container" pg_isready -h 127.0.0.1 -U postgres -d mimamori_ci >/dev/null 2>&1; then break; fi
  if [[ $attempt == 30 ]]; then docker logs "$pg_container"; exit 1; fi
  sleep 1
done
docker exec "$pg_container" postgres --version
psql_test() {
  docker exec -i "$pg_container" psql -U postgres -d mimamori_ci -v ON_ERROR_STOP=1 -X -q "$@"
}
psql_test -c 'create role anon nologin; create role authenticated nologin; create role service_role nologin;'
for file in supabase-schema.sql db/migrations_v1.9.sql db/20260731_aws_snow_ai.sql db/20260927_atomic_invariants.sql   db/20260927_production_readiness.sql db/20261214_regulatory.sql   db/test_20260927_atomic_invariants.sql db/test_20260927_production_readiness.sql db/test_20261214_regulatory.sql   db/20261215_regulatory_phase_ii.sql db/test_20261215_regulatory_phase_ii.sql   db/20261216_regulatory_phase_iii.sql db/test_20261216_regulatory_phase_iii.sql db/20261217_regulatory_phase_iv.sql db/test_20261217_regulatory_phase_iv.sql; do
  psql_test < "$file"
  printf 'PASS %s\n' "$file"
done
psql_test <<'SQL'
insert into public.mimamori_orgs(id,name,org_type,staff_key,admin_key)
values ('rg-v3-race','race','municipality','unused','unused');
insert into public.regulatory_members (org_id,user_id,role)
values ('rg-v3-race','00000000-0000-0000-0000-000000000321','editor');
insert into public.regulatory_document_grants (org_id,user_id,document_id,access)
values ('rg-v3-race','00000000-0000-0000-0000-000000000321','doc','edit');
insert into public.regulatory_workspaces (org_id,revision,audit_head,state)
values ('rg-v3-race',1,repeat('b',64),
  '{"documents":[{"document_id":"doc","document_version":"v1","parser_version":"p1",
    "segments":[{"segment_id":"s1","content_hash":"c1"}]}]}');
SQL
index_worker() {
  psql_test -At <<'SQL'
begin;
set local role service_role;
select public.regulatory_index_save_v3('rg-v3-race','00000000-0000-0000-0000-000000000321',
 '[{"documentId":"doc","documentVersion":"v1","parser":"p1","model":"m1",
    "segments":[{"segmentId":"s1","hash":"c1"}]}]');
-- Keep the first transaction open so the other worker must wait on its lock.
select pg_sleep(0.3);
commit;
SQL
}
index_worker > "$race_results/first" &
first_worker=$!
index_worker > "$race_results/second" &
second_worker=$!
wait "$first_worker"
wait "$second_worker"
[[ $(sed '/^$/d' "$race_results/first" "$race_results/second" | sort) == $'0\n1' ]]
printf 'PASS parallel workers publish one snapshot\n'
