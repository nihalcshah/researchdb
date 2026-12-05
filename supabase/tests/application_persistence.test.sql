-- Checks local Supabase submission and row-level access with pgTAP.
-- All test accounts and writes are rolled back at the end.
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SET LOCAL search_path = extensions, public;
GRANT USAGE ON SCHEMA extensions TO anon, authenticated;

SELECT plan(19);

INSERT INTO auth.users (id, email) VALUES
  ('10000000-0000-4000-8000-000000000001', 'persistence-student@example.invalid'),
  ('10000000-0000-4000-8000-000000000002', 'persistence-lead@example.invalid'),
  ('10000000-0000-4000-8000-000000000003', 'persistence-other-student@example.invalid'),
  ('10000000-0000-4000-8000-000000000004', 'persistence-other-professor@example.invalid'),
  ('10000000-0000-4000-8000-000000000005', 'persistence-unlinked@example.invalid');

INSERT INTO researchdb.professor (professor_id, name, email, recruiting_status, department_name)
VALUES ('persistence-other-prof', 'Other Professor', 'other-prof@example.invalid', 'not_recruiting', 'Computer Science');

INSERT INTO researchdb.application_account (auth_user_id, student_pid, professor_id) VALUES
  ('10000000-0000-4000-8000-000000000001', 'demo-casey', NULL),
  ('10000000-0000-4000-8000-000000000002', NULL, 'demo-prof-1'),
  ('10000000-0000-4000-8000-000000000003', 'demo-blair', NULL),
  ('10000000-0000-4000-8000-000000000004', NULL, 'persistence-other-prof');

-- Build date-relative fixtures to test the inclusive deadline on any run date.
DO $$
DECLARE
  target_project bigint;
  opening bigint;
  today date := (CURRENT_TIMESTAMP AT TIME ZONE 'America/New_York')::date;
BEGIN
  SELECT project_id INTO STRICT target_project FROM researchdb.research_project
  WHERE project_title = 'Demo Qualification Matching';

  INSERT INTO researchdb.research_opening
    (opening_title, description, opening_status, work_mode, no_of_positions, hours_per_week,
     application_deadline, project_id)
  VALUES ('Persistence open', 'Test through the inclusive deadline', 'open', 'Remote', 1, 1, today, target_project)
    RETURNING opening_id INTO opening;
  PERFORM set_config('researchdb.test_opening', opening::text, true);

  INSERT INTO researchdb.research_opening
    (opening_title, description, opening_status, work_mode, no_of_positions, hours_per_week,
     application_deadline, project_id)
  VALUES ('Persistence closed', 'Closed fixture', 'closed', 'Remote', 1, 1, today + 1, target_project)
    RETURNING opening_id INTO opening;
  PERFORM set_config('researchdb.test_closed', opening::text, true);

  INSERT INTO researchdb.research_opening
    (opening_title, description, opening_status, work_mode, no_of_positions, hours_per_week,
     application_deadline, project_id)
  VALUES ('Persistence expired', 'Expired fixture', 'open', 'Remote', 1, 1, today - 1, target_project)
    RETURNING opening_id INTO opening;
  PERFORM set_config('researchdb.test_expired', opening::text, true);
END;
$$;

-- Exercise the API with the same roles and request claims used by PostgREST.
SET LOCAL ROLE anon;
SELECT throws_ok('SELECT * FROM api.viewer', '42501', NULL, 'Anonymous users cannot read the API');
SELECT throws_ok('SELECT api.submit_application(1, ''anonymous'')', '42501', NULL, 'Anonymous users cannot submit');
RESET ROLE;

SET LOCAL ROLE authenticated;
SET LOCAL "request.jwt.claim.sub" = '10000000-0000-4000-8000-000000000005';
SELECT is((SELECT count(*) FROM api.viewer), 0::bigint, 'An unlinked user has no role');
SELECT throws_ok('SELECT api.submit_application(1, ''unlinked'')', '42501', NULL, 'Unlinked users cannot submit');

SET LOCAL "request.jwt.claim.sub" = '10000000-0000-4000-8000-000000000001';
SELECT is((SELECT role FROM api.viewer), 'student', 'Linked students get the student workspace');
SELECT is((SELECT count(*) FROM api.openings WHERE opening_title LIKE 'Persistence %'), 1::bigint,
  'Browsing includes today and excludes closed and expired openings');
SELECT throws_ok(
  $$SELECT api.submit_application(current_setting('researchdb.test_opening')::bigint, E' \t\n')$$,
  '22023', 'Enter a statement of interest.', 'Whitespace-only statements are rejected');
SELECT throws_ok(
  $$SELECT api.submit_application(current_setting('researchdb.test_closed')::bigint, 'Test')$$,
  'PT409', NULL, 'Closed openings reject submissions');
SELECT throws_ok(
  $$SELECT api.submit_application(current_setting('researchdb.test_expired')::bigint, 'Test')$$,
  'PT409', NULL, 'Expired openings reject submissions');
SELECT lives_ok(
  $$SELECT api.submit_application(current_setting('researchdb.test_opening')::bigint, 'Persistent test statement')$$,
  'The student can submit through the deadline date');
SELECT is((SELECT status FROM api.my_applications WHERE opening_title = 'Persistence open'), 'submitted',
  'A subsequent read finds the saved application and its default status');
SELECT throws_ok(
  $$SELECT api.submit_application(current_setting('researchdb.test_opening')::bigint, 'Duplicate')$$,
  '23505', NULL, 'The unique key prevents duplicate applications');
SELECT ok(NOT has_any_column_privilege('researchdb.application', 'INSERT') AND
    NOT has_any_column_privilege('researchdb.application', 'UPDATE'),
  'The browser role has no general application write privileges');

SET LOCAL "request.jwt.claim.sub" = '10000000-0000-4000-8000-000000000003';
SELECT is((SELECT count(*) FROM api.my_applications WHERE opening_title = 'Persistence open'), 0::bigint,
  'Another student cannot read the submission');
SELECT is((SELECT count(*) FROM api.project_applications), 0::bigint, 'Students cannot use the applicant review view');

SET LOCAL "request.jwt.claim.sub" = '10000000-0000-4000-8000-000000000002';
SELECT is((SELECT role FROM api.viewer), 'professor', 'Linked professors get the professor workspace');
SELECT results_eq(
  $$SELECT applicant_name, statement_of_interest FROM api.project_applications WHERE opening_title = 'Persistence open'$$,
  $$VALUES ('Casey Demo'::text, 'Persistent test statement'::text)$$,
  'The assigned professor reads the application and applicant name');
SELECT throws_ok('SELECT api.submit_application(1, ''professor'')', '42501', NULL, 'A professor cannot submit as a student');

SET LOCAL "request.jwt.claim.sub" = '10000000-0000-4000-8000-000000000004';
SELECT is((SELECT count(*) FROM api.project_applications), 0::bigint, 'An unassigned professor sees no submissions');

RESET ROLE;
SELECT * FROM finish();
ROLLBACK;
