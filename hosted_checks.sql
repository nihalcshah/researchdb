-- Verifies the original baseline schema and seed data in the dedicated PostgreSQL demo. Invalid writes are caught
-- in PL/pgSQL subtransactions; no successful data changes are retained.
-- Explicit test IDs avoid advancing identity sequences during failure tests.
DO $$
BEGIN
 IF (SELECT count(*) FROM pg_tables WHERE schemaname='researchdb') <> 20 THEN
  RAISE EXCEPTION 'Expected 20 tables'; END IF;
 IF (SELECT count(*) FROM pg_tables WHERE schemaname='researchdb' AND rowsecurity) <> 20 THEN
  RAISE EXCEPTION 'Expected RLS on all tables'; END IF;
 IF EXISTS (SELECT FROM pg_policies WHERE schemaname='researchdb') THEN
  RAISE EXCEPTION 'Unexpected policy'; END IF;
 IF has_schema_privilege('anon','researchdb','USAGE') OR has_schema_privilege('authenticated','researchdb','USAGE') THEN
  RAISE EXCEPTION 'Unexpected client schema access'; END IF;
 IF EXISTS (SELECT FROM pg_tables WHERE schemaname='researchdb' AND
   (has_table_privilege('anon',format('%I.%I',schemaname,tablename),'SELECT,INSERT,UPDATE,DELETE') OR
    has_table_privilege('authenticated',format('%I.%I',schemaname,tablename),'SELECT,INSERT,UPDATE,DELETE'))) THEN
  RAISE EXCEPTION 'Unexpected client table grants'; END IF;
 BEGIN
  INSERT INTO researchdb.application(application_id,statement_of_interest,student_pid,opening_id)
    OVERRIDING SYSTEM VALUE VALUES (999999,'Temporary constraint test','demo-alex',1);
  RAISE EXCEPTION 'Duplicate application was accepted';
 EXCEPTION WHEN unique_violation THEN NULL; END;
 BEGIN
  INSERT INTO researchdb.application(application_id,statement_of_interest,student_pid,opening_id)
    OVERRIDING SYSTEM VALUE VALUES (999998,'Temporary constraint test','absent-demo-student',1);
  RAISE EXCEPTION 'Invalid student FK was accepted';
 EXCEPTION WHEN foreign_key_violation THEN NULL; END;
 BEGIN
  UPDATE researchdb.student_skill SET proficiency_level=6 WHERE student_pid='demo-alex';
  RAISE EXCEPTION 'Invalid proficiency was accepted';
 EXCEPTION WHEN check_violation THEN NULL; END;
 BEGIN
  UPDATE researchdb.student SET weekly_available_hours=169 WHERE student_pid='demo-alex';
  RAISE EXCEPTION 'Invalid hours were accepted';
 EXCEPTION WHEN check_violation THEN NULL; END;
 BEGIN
  UPDATE researchdb.application SET status='unknown' WHERE application_id=1;
  RAISE EXCEPTION 'Invalid status was accepted';
 EXCEPTION WHEN check_violation THEN NULL; END;
 BEGIN
  UPDATE researchdb.research_project SET end_date=start_date-1 WHERE project_id=1;
  RAISE EXCEPTION 'Invalid date order was accepted';
 EXCEPTION WHEN check_violation THEN NULL; END;
 IF (SELECT count(*) FROM researchdb.application)<>1 THEN
  RAISE EXCEPTION 'Unexpected application count'; END IF;
END $$;
SELECT 'passed' AS hosted_checks, 12 AS assertions,
 20 AS expected_tables, 1 AS expected_applications;
