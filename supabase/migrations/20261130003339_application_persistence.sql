-- Adds Supabase account links, role-scoped reads, and persistent application submission.
CREATE SCHEMA api;
REVOKE ALL ON SCHEMA api FROM PUBLIC, anon, authenticated;
GRANT USAGE ON SCHEMA api, researchdb TO authenticated;

-- Provision links through trusted SQL. A deleted auth account loses access while
-- its academic record and applications remain available to authorized reviewers.
CREATE TABLE researchdb.application_account (
  auth_user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  student_pid text UNIQUE REFERENCES researchdb.student(student_pid),
  professor_id text UNIQUE REFERENCES researchdb.professor(professor_id),
  CHECK (num_nonnulls(student_pid, professor_id) = 1)
);
ALTER TABLE researchdb.application_account ENABLE ROW LEVEL SECURITY;

CREATE POLICY account_read_self ON researchdb.application_account
  FOR SELECT TO authenticated USING (auth_user_id = (SELECT auth.uid()));

GRANT SELECT (auth_user_id, student_pid, professor_id)
  ON researchdb.application_account TO authenticated;
GRANT SELECT (student_pid, name) ON researchdb.student TO authenticated;
GRANT SELECT (project_id, project_title, project_status)
  ON researchdb.research_project TO authenticated;
GRANT SELECT (opening_id, project_id, opening_title, description, opening_status,
              work_mode, hours_per_week, application_deadline)
  ON researchdb.research_opening TO authenticated;
GRANT SELECT (project_id, professor_id) ON researchdb.project_lead TO authenticated;
GRANT SELECT (application_id, student_pid, opening_id, statement_of_interest, status, applied_at)
  ON researchdb.application TO authenticated;

-- Opening/project metadata also supports historical applications. The exposed
-- openings view filters for openings currently accepting applications.
CREATE POLICY project_read_for_linked_account ON researchdb.research_project
  FOR SELECT TO authenticated USING (EXISTS (SELECT 1 FROM researchdb.application_account));
CREATE POLICY opening_read_for_linked_account ON researchdb.research_opening
  FOR SELECT TO authenticated USING (EXISTS (SELECT 1 FROM researchdb.application_account));

CREATE POLICY project_lead_read_self ON researchdb.project_lead
  FOR SELECT TO authenticated USING (
    professor_id = (SELECT professor_id FROM researchdb.application_account)
  );

-- Application history is visible to the submitting student and the project leads.
CREATE POLICY application_read_student_or_lead ON researchdb.application
  FOR SELECT TO authenticated USING (
    student_pid = (SELECT student_pid FROM researchdb.application_account)
    OR opening_id IN (
      SELECT o.opening_id
      FROM researchdb.research_opening o
      JOIN researchdb.project_lead l USING (project_id)
    )
  );

CREATE POLICY student_read_self_or_led_applicant ON researchdb.student
  FOR SELECT TO authenticated USING (
    student_pid = (SELECT student_pid FROM researchdb.application_account)
    OR EXISTS (
      SELECT 1
      FROM researchdb.application a
      JOIN researchdb.research_opening o USING (opening_id)
      JOIN researchdb.project_lead l USING (project_id)
      WHERE a.student_pid = student.student_pid
    )
  );

-- These views use the caller’s permissions so the table policies still apply.
-- Return bigint identifiers as text to preserve their precision in JavaScript.
CREATE VIEW api.viewer WITH (security_invoker = true) AS
  SELECT CASE WHEN student_pid IS NOT NULL THEN 'student' ELSE 'professor' END AS role
  FROM researchdb.application_account;

CREATE VIEW api.openings WITH (security_invoker = true) AS
  SELECT o.opening_id::text AS opening_id, o.opening_title, o.description, p.project_title,
         o.work_mode, o.hours_per_week, o.application_deadline
  FROM researchdb.research_opening o
  JOIN researchdb.research_project p USING (project_id)
  WHERE o.opening_status = 'open' AND p.project_status = 'active'
    AND o.application_deadline >= (CURRENT_TIMESTAMP AT TIME ZONE 'America/New_York')::date
    AND EXISTS (SELECT 1 FROM researchdb.application_account WHERE student_pid IS NOT NULL);

CREATE VIEW api.my_applications WITH (security_invoker = true) AS
  SELECT a.application_id::text AS application_id, a.opening_id::text AS opening_id,
         o.opening_title, p.project_title, a.status, a.applied_at
  FROM researchdb.application a
  JOIN researchdb.application_account v USING (student_pid)
  JOIN researchdb.research_opening o USING (opening_id)
  JOIN researchdb.research_project p USING (project_id);

CREATE VIEW api.project_applications WITH (security_invoker = true) AS
  SELECT a.application_id::text AS application_id, o.opening_title, p.project_title,
         s.name AS applicant_name, a.statement_of_interest, a.status, a.applied_at
  FROM researchdb.application a
  JOIN researchdb.student s USING (student_pid)
  JOIN researchdb.research_opening o USING (opening_id)
  JOIN researchdb.research_project p USING (project_id)
  WHERE EXISTS (SELECT 1 FROM researchdb.project_lead l WHERE l.project_id = o.project_id);

REVOKE ALL ON api.viewer, api.openings, api.my_applications, api.project_applications
  FROM PUBLIC, anon, authenticated;
GRANT SELECT ON api.viewer, api.openings, api.my_applications, api.project_applications
  TO authenticated;

-- Only this private function's owner can insert. That role remains subject to
-- RLS and is separate from the table owner and from application login roles.
CREATE ROLE researchdb_application_writer NOLOGIN;
-- Pass a concrete role name to the Supabase PostgreSQL role hooks.
DO $$
BEGIN
  EXECUTE format('GRANT researchdb_application_writer TO %I WITH SET TRUE', current_user);
END;
$$;
GRANT USAGE ON SCHEMA researchdb TO researchdb_application_writer;

-- Supabase manages grants on auth. Give the writer access to the request's
-- verified subject through a private helper with no caller-controlled inputs.
CREATE FUNCTION researchdb.application_request_user_id()
RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT auth.uid();
$$;
REVOKE ALL ON FUNCTION researchdb.application_request_user_id() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION researchdb.application_request_user_id() TO researchdb_application_writer;

GRANT SELECT (auth_user_id, student_pid)
  ON researchdb.application_account TO researchdb_application_writer;
GRANT SELECT (project_id, project_status), UPDATE (project_status)
  ON researchdb.research_project TO researchdb_application_writer;
GRANT SELECT (opening_id, project_id, opening_status, application_deadline), UPDATE (opening_status)
  ON researchdb.research_opening TO researchdb_application_writer;
GRANT INSERT (student_pid, opening_id, statement_of_interest),
      SELECT (application_id, student_pid, opening_id)
  ON researchdb.application TO researchdb_application_writer;

CREATE POLICY writer_account_read_self ON researchdb.application_account
  FOR SELECT TO researchdb_application_writer USING (
    auth_user_id = (SELECT researchdb.application_request_user_id())
  );
CREATE POLICY writer_opening_read ON researchdb.research_opening
  FOR SELECT TO researchdb_application_writer USING (true);
CREATE POLICY writer_project_read ON researchdb.research_project
  FOR SELECT TO researchdb_application_writer USING (true);
-- Row locks require UPDATE privilege. These policies allow locking and disallow updates.
CREATE POLICY writer_opening_lock ON researchdb.research_opening
  FOR UPDATE TO researchdb_application_writer USING (true) WITH CHECK (false);
CREATE POLICY writer_project_lock ON researchdb.research_project
  FOR UPDATE TO researchdb_application_writer USING (true) WITH CHECK (false);
CREATE POLICY writer_application_insert_own ON researchdb.application
  FOR INSERT TO researchdb_application_writer WITH CHECK (
    student_pid = (SELECT student_pid FROM researchdb.application_account)
  );
CREATE POLICY writer_application_read_own ON researchdb.application
  FOR SELECT TO researchdb_application_writer USING (
    student_pid = (SELECT student_pid FROM researchdb.application_account)
  );

-- Resolve the student from the verified request and return the saved application ID.
CREATE FUNCTION researchdb.submit_application(p_opening_id bigint, p_statement text)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  caller_student text;
  opening_status text;
  project_status text;
  deadline date;
  saved_id bigint;
BEGIN
  SELECT account.student_pid INTO caller_student
  FROM researchdb.application_account account
  WHERE account.auth_user_id = researchdb.application_request_user_id();
  IF caller_student IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'A linked student account is required.';
  END IF;
  IF p_statement IS NULL OR p_statement !~ '[^[:space:]]' THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Enter a statement of interest.';
  END IF;

  -- Hold shared locks through the insert so the opening or project cannot close mid-submit.
  SELECT o.opening_status, p.project_status, o.application_deadline
    INTO opening_status, project_status, deadline
  FROM researchdb.research_opening o
  JOIN researchdb.research_project p USING (project_id)
  WHERE o.opening_id = p_opening_id
  FOR SHARE OF o, p;

  IF NOT FOUND OR opening_status <> 'open' OR project_status <> 'active'
     OR deadline < (clock_timestamp() AT TIME ZONE 'America/New_York')::date THEN
    RAISE EXCEPTION USING ERRCODE = 'PT409', MESSAGE = 'This opening is no longer accepting applications.';
  END IF;

  -- The unique key also rejects concurrent submissions from the same student.
  INSERT INTO researchdb.application (student_pid, opening_id, statement_of_interest)
    VALUES (caller_student, p_opening_id, btrim(p_statement))
    ON CONFLICT (student_pid, opening_id) DO NOTHING
    RETURNING application_id INTO saved_id;
  IF saved_id IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '23505', MESSAGE = 'You already applied to this opening.';
  END IF;
  RETURN saved_id::text;
END;
$$;

GRANT CREATE ON SCHEMA researchdb TO researchdb_application_writer;
ALTER FUNCTION researchdb.submit_application(bigint, text) OWNER TO researchdb_application_writer;
REVOKE CREATE ON SCHEMA researchdb FROM researchdb_application_writer;
REVOKE ALL ON FUNCTION researchdb.submit_application(bigint, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION researchdb.submit_application(bigint, text) TO authenticated;

CREATE FUNCTION api.submit_application(p_opening_id bigint, p_statement text)
RETURNS text LANGUAGE sql SECURITY INVOKER SET search_path = '' AS $$
  SELECT researchdb.submit_application(p_opening_id, p_statement);
$$;
REVOKE ALL ON FUNCTION api.submit_application(bigint, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION api.submit_application(bigint, text) TO authenticated;
