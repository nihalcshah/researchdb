-- Run in admin SQL editor after schema.sql and seed.sql.
-- Draft formula: Required weight 2, Preferred weight 1. Thresholds must be met.
-- Eligibility requires ALL Required skills/courses plus sufficient available hours.
-- Scores describe qualification coverage, not acceptance probability.
-- Not a production view; no access policies or credentials are introduced.
-- BASELINE PLACEHOLDERS pending team discussion, not agreed product rules:
-- 2:1 weights are provisional. Required criteria are hard eligibility gates;
-- hours are also a hard gate, independently of the score. Availability is checked
-- per opening, not reduced by other commitments. No partial skill credit.
-- Course presence ignores grades: a stored F currently satisfies a course.
-- Interests, experience years and recruiting status do not influence ranking.
-- Zero criteria => NULL score, but hours-fit still makes eligibility true.
-- All pairs remain visible, including ineligible ones. The fixed date below is
-- for repeatable demos; a live query needs a date parameter/current date.
WITH criteria AS (
 SELECT opening_id, 'skill' kind, skill_name criterion, requirement_type,
        min_proficiency FROM researchdb.required_skill
 UNION ALL
 SELECT opening_id, 'course', course_code, requirement_type, NULL::smallint
 FROM researchdb.required_course
), coverage AS (
 SELECT s.student_pid,s.name,o.opening_id,o.opening_title,
   s.weekly_available_hours>=o.hours_per_week hours_fit,
   count(c.criterion) total_criteria,
   count(*) FILTER (WHERE c.requirement_type='Required' AND NOT (
    CASE WHEN c.kind='skill' THEN EXISTS (
      SELECT 1 FROM researchdb.student_skill ss WHERE ss.student_pid=s.student_pid
      AND ss.skill_name=c.criterion AND ss.proficiency_level>=c.min_proficiency)
    ELSE EXISTS (SELECT 1 FROM researchdb.courses_completed cc
      WHERE cc.student_pid=s.student_pid AND cc.course_code=c.criterion) END
   )) missing_required,
   sum(CASE WHEN c.criterion IS NULL THEN 0
     WHEN (CASE WHEN c.kind='skill' THEN EXISTS (
      SELECT 1 FROM researchdb.student_skill ss WHERE ss.student_pid=s.student_pid
      AND ss.skill_name=c.criterion AND ss.proficiency_level>=c.min_proficiency)
     ELSE EXISTS (SELECT 1 FROM researchdb.courses_completed cc
      WHERE cc.student_pid=s.student_pid AND cc.course_code=c.criterion) END)
     THEN CASE WHEN c.requirement_type='Required' THEN 2 ELSE 1 END ELSE 0 END) earned,
   sum(CASE WHEN c.criterion IS NULL THEN 0
       WHEN c.requirement_type='Required' THEN 2 ELSE 1 END) possible
 FROM researchdb.student s CROSS JOIN researchdb.research_opening o
 JOIN researchdb.research_project p ON p.project_id=o.project_id
 LEFT JOIN criteria c ON c.opening_id=o.opening_id
 WHERE o.opening_status='open' AND p.project_status='active'
   AND o.application_deadline>=DATE '2026-11-02' -- fixed demo date for repeatability
 GROUP BY s.student_pid,s.name,o.opening_id,o.opening_title,s.weekly_available_hours,o.hours_per_week
)
SELECT student_pid,name,opening_id,opening_title,
 missing_required=0 AND hours_fit AS eligible,
 missing_required,hours_fit,total_criteria,
 CASE WHEN possible=0 THEN NULL ELSE round(100.0*earned/possible,1) END match_percent
FROM coverage ORDER BY opening_id,eligible DESC,match_percent DESC NULLS LAST,student_pid;

-- Professor-side applicant review.
SELECT a.application_id,s.name,o.opening_title,a.status,a.applied_at
FROM researchdb.application a
JOIN researchdb.student s USING(student_pid)
JOIN researchdb.research_opening o USING(opening_id)
JOIN researchdb.project_lead l USING(project_id)
WHERE l.professor_id='demo-prof-1'
ORDER BY a.application_id;

-- Integrity/security summary: expect 20 tables, all with RLS, zero public policies.
SELECT count(*) AS table_count, bool_and(c.relrowsecurity) AS all_rls_enabled
FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
WHERE n.nspname='researchdb' AND c.relkind='r';
