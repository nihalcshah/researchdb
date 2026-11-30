-- ResearchDB initial schema draft, based on the team's October 14 design.
-- Apply once to a NEW, dedicated project only. No existing objects are dropped.
-- Admin SQL demonstration only: no client access or Auth policies are granted.
-- BASELINE PLACEHOLDERS: product choices below await team discussion, not approval.
-- Comments document existing behavior; they do not change the submitted model.
BEGIN;
CREATE SCHEMA researchdb;
REVOKE ALL ON SCHEMA researchdb FROM PUBLIC;
ALTER DEFAULT PRIVILEGES IN SCHEMA researchdb REVOKE ALL ON TABLES FROM PUBLIC;
ALTER DEFAULT PRIVILEGES IN SCHEMA researchdb REVOKE ALL ON SEQUENCES FROM PUBLIC;
ALTER DEFAULT PRIVILEGES IN SCHEMA researchdb REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;

CREATE TABLE researchdb.student (
 student_pid text PRIMARY KEY CHECK (btrim(student_pid) <> ''),
 name text NOT NULL CHECK (btrim(name) <> ''),
 email text NOT NULL UNIQUE CHECK (email = lower(email) AND position('@' in email)>1),
 academic_year text NOT NULL CHECK (btrim(academic_year) <> ''),
 weekly_available_hours numeric(5,2) NOT NULL CHECK (weekly_available_hours BETWEEN 0 AND 168),
 previous_experience text
);
-- BASELINE: recruiting/status vocabularies are provisional; no transition rules.
CREATE TABLE researchdb.professor (
 professor_id text PRIMARY KEY,
 name text NOT NULL,
 email text NOT NULL UNIQUE CHECK (email = lower(email) AND position('@' in email)>1),
 recruiting_status text NOT NULL CHECK (recruiting_status IN ('recruiting','not_recruiting')),
 office text,
 research_description text,
 department_name text NOT NULL
);
CREATE TABLE researchdb.research_area (area_name text PRIMARY KEY, description text);
CREATE TABLE researchdb.skill (name text PRIMARY KEY, category text NOT NULL);
CREATE TABLE researchdb.course (
 course_code text PRIMARY KEY, name text NOT NULL,
 credit numeric(4,1) NOT NULL CHECK (credit>0)
);
-- BASELINE: generated bigint numeric IDs; natural student/professor/catalog keys
-- remain text. Foreign-key deletes use default NO ACTION (no cascades).
CREATE TABLE researchdb.research_lab (
 lab_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 name text NOT NULL, description text, location text NOT NULL,
 website text, department_name text NOT NULL
);
CREATE TABLE researchdb.research_project (
 project_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 project_title text NOT NULL, description text,
 start_date date NOT NULL, end_date date,
 project_status text NOT NULL CHECK (project_status IN ('planned','active','completed','cancelled')),
 lab_id bigint NOT NULL REFERENCES researchdb.research_lab(lab_id),
 CHECK (end_date IS NULL OR end_date>start_date)
);
CREATE TABLE researchdb.research_opening (
 opening_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 opening_title text NOT NULL, description text NOT NULL,
 opening_status text NOT NULL CHECK (opening_status IN ('draft','open','closed','filled')),
 work_mode text NOT NULL CHECK (work_mode IN ('Remote','In-Person','Hybrid')),
 no_of_positions integer NOT NULL CHECK (no_of_positions>0),
 hours_per_week numeric(5,2) NOT NULL CHECK (hours_per_week>0 AND hours_per_week<=168),
 application_deadline date NOT NULL,
 project_id bigint NOT NULL REFERENCES researchdb.research_project(project_id)
);
-- BASELINE: allowed status words only, not a workflow. Deadline, capacity,
-- eligibility and actor authorization are not enforced by this table.
-- One application per student/opening for its lifetime, even if withdrawn or
-- rejected. Reapplication/history and timestamptz naming await team discussion.
CREATE TABLE researchdb.application (
 application_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 status text NOT NULL DEFAULT 'submitted' CHECK (status IN ('submitted','under_review','interview','accepted','rejected','withdrawn')),
 applied_at timestamptz NOT NULL DEFAULT current_timestamp,
 statement_of_interest text NOT NULL CHECK (btrim(statement_of_interest)<>''),
 student_pid text NOT NULL REFERENCES researchdb.student(student_pid),
 opening_id bigint NOT NULL REFERENCES researchdb.research_opening(opening_id),
 UNIQUE (student_pid, opening_id)
);
CREATE TABLE researchdb.student_major (
 student_pid text REFERENCES researchdb.student(student_pid), major text,
 PRIMARY KEY (student_pid,major)
);
CREATE TABLE researchdb.student_minor (
 student_pid text REFERENCES researchdb.student(student_pid), minor text,
 PRIMARY KEY (student_pid,minor)
);
CREATE TABLE researchdb.student_interest (
 student_pid text REFERENCES researchdb.student(student_pid),
 area_name text REFERENCES researchdb.research_area(area_name),
 interest_level smallint NOT NULL CHECK (interest_level BETWEEN 1 AND 5),
 PRIMARY KEY (student_pid,area_name)
);
CREATE TABLE researchdb.student_skill (
 student_pid text REFERENCES researchdb.student(student_pid),
 skill_name text REFERENCES researchdb.skill(name),
 years_of_experience numeric(5,2) NOT NULL CHECK (years_of_experience>=0),
 proficiency_level smallint NOT NULL CHECK (proficiency_level BETWEEN 1 AND 5),
 PRIMARY KEY (student_pid,skill_name)
);
-- BASELINE: one retained result per student/course, as in the submitted key.
-- Retakes/history and which grade to retain await team discussion. Grade is text;
-- matching currently checks record presence, so even an F would count.
CREATE TABLE researchdb.courses_completed (
 student_pid text REFERENCES researchdb.student(student_pid),
 course_code text REFERENCES researchdb.course(course_code),
 semester text NOT NULL, grade text NOT NULL,
 PRIMARY KEY (student_pid,course_code)
);
CREATE TABLE researchdb.professor_specialization (
 professor_id text REFERENCES researchdb.professor(professor_id),
 area_name text REFERENCES researchdb.research_area(area_name),
 PRIMARY KEY (professor_id,area_name)
);
CREATE TABLE researchdb.lab_manager (
 professor_id text REFERENCES researchdb.professor(professor_id),
 lab_id bigint REFERENCES researchdb.research_lab(lab_id),
 PRIMARY KEY (professor_id,lab_id)
);
CREATE TABLE researchdb.project_lead (
 professor_id text REFERENCES researchdb.professor(professor_id),
 project_id bigint REFERENCES researchdb.research_project(project_id),
 PRIMARY KEY (professor_id,project_id)
);
CREATE TABLE researchdb.project_research_area (
 project_id bigint REFERENCES researchdb.research_project(project_id),
 area_name text REFERENCES researchdb.research_area(area_name),
 PRIMARY KEY (project_id,area_name)
);
CREATE TABLE researchdb.required_skill (
 opening_id bigint REFERENCES researchdb.research_opening(opening_id),
 skill_name text REFERENCES researchdb.skill(name),
 requirement_type text NOT NULL CHECK (requirement_type IN ('Required','Preferred')),
 min_proficiency smallint NOT NULL CHECK (min_proficiency BETWEEN 1 AND 5),
 PRIMARY KEY (opening_id,skill_name)
);
CREATE TABLE researchdb.required_course (
 opening_id bigint REFERENCES researchdb.research_opening(opening_id),
 course_code text REFERENCES researchdb.course(course_code),
 requirement_type text NOT NULL CHECK (requirement_type IN ('Required','Preferred')),
 PRIMARY KEY (opening_id,course_code)
);

-- Index the referencing side of foreign keys not already covered by a PK prefix.
CREATE INDEX ON researchdb.research_project(lab_id);
CREATE INDEX ON researchdb.research_opening(project_id);
CREATE INDEX ON researchdb.application(opening_id);
CREATE INDEX ON researchdb.student_interest(area_name);
CREATE INDEX ON researchdb.student_skill(skill_name);
CREATE INDEX ON researchdb.courses_completed(course_code);
CREATE INDEX ON researchdb.professor_specialization(area_name);
CREATE INDEX ON researchdb.lab_manager(lab_id);
CREATE INDEX ON researchdb.project_lead(project_id);
CREATE INDEX ON researchdb.project_research_area(area_name);
CREATE INDEX ON researchdb.required_skill(skill_name);
CREATE INDEX ON researchdb.required_course(course_code);

-- Default deny: RLS on all 20 tables; no user policies until ownership/Auth is designed.
-- BASELINE: admin-only SQL starter, not application authorization. No auth.users
-- links exist; do not expose this schema/API until ownership policies are reviewed.
DO $$
DECLARE t record; r text;
BEGIN
 FOR t IN SELECT tablename FROM pg_tables WHERE schemaname='researchdb' LOOP
  EXECUTE format('ALTER TABLE researchdb.%I ENABLE ROW LEVEL SECURITY', t.tablename);
 END LOOP;
 FOREACH r IN ARRAY ARRAY['anon','authenticated'] LOOP
  IF EXISTS (SELECT FROM pg_roles WHERE rolname=r) THEN
   EXECUTE format('REVOKE ALL ON SCHEMA researchdb FROM %I',r);
   EXECUTE format('REVOKE ALL ON ALL TABLES IN SCHEMA researchdb FROM %I',r);
   EXECUTE format('REVOKE ALL ON ALL SEQUENCES IN SCHEMA researchdb FROM %I',r);
   EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA researchdb REVOKE ALL ON TABLES FROM %I',r);
   EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA researchdb REVOKE ALL ON SEQUENCES FROM %I',r);
   EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA researchdb REVOKE EXECUTE ON FUNCTIONS FROM %I',r);
  END IF;
 END LOOP;
END $$;
COMMIT;
