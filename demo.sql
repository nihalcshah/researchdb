-- Demonstrates matching, applicant review, and the baseline security summary.
-- Run after schema.sql and seed.sql. Load matching.sql in the same SQL session.
-- The fixed reference date keeps the fictional verification fixtures reproducible.
SELECT student_pid,name,opening_id,opening_title,eligible,missing_required,hours_fit,total_criteria,
       missing_required_items,missing_preferred_items,match_percent
FROM pg_temp.qualification_matches(DATE '2026-11-02')
ORDER BY opening_id,eligible DESC,match_percent DESC NULLS LAST,student_pid;

-- Professor-side applicant review.
SELECT a.application_id,s.name,o.opening_title,a.status,a.applied_at
FROM researchdb.application a
JOIN researchdb.student s USING(student_pid)
JOIN researchdb.research_opening o USING(opening_id)
JOIN researchdb.project_lead l USING(project_id)
WHERE l.professor_id='demo-prof-1'
ORDER BY a.application_id;

-- Check that the baseline has 20 tables and row-level security enabled on all of them.
SELECT count(*) AS table_count, bool_and(c.relrowsecurity) AS all_rls_enabled
FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
WHERE n.nspname='researchdb' AND c.relkind='r';
