-- Session-local helpers shared by the web app and database verification.
-- They leave the persistent schema unchanged.
CREATE FUNCTION pg_temp.opening_accepts_applications(
 opening_status text, project_status text, deadline date, reference_date date
) RETURNS boolean LANGUAGE sql IMMUTABLE STRICT AS $$
 SELECT opening_status = 'open' AND project_status = 'active' AND deadline >= reference_date;
$$;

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
-- Existing applicants can be reviewed after an opening becomes unavailable.
CREATE FUNCTION pg_temp.qualification_matches(
 reference_date date, include_unavailable boolean DEFAULT false
) RETURNS TABLE (
 student_pid text, name text, opening_id bigint, opening_title text,
 eligible boolean, missing_required bigint, hours_fit boolean, total_criteria bigint,
 missing_required_items text[], missing_preferred_items text[], match_percent numeric,
 available boolean, qualifications jsonb
) LANGUAGE sql STABLE AS $$
WITH criteria AS (
 SELECT opening_id, 'skill' kind, skill_name criterion, requirement_type,
        min_proficiency FROM researchdb.required_skill
 UNION ALL
 SELECT opening_id, 'course', course_code, requirement_type, NULL::smallint
 FROM researchdb.required_course
), assessed AS (
 SELECT s.student_pid,s.name,o.opening_id,o.opening_title,
   s.weekly_available_hours>=o.hours_per_week AS hours_fit,
   pg_temp.opening_accepts_applications(
     o.opening_status,p.project_status,o.application_deadline,reference_date
   ) AS available,
   c.kind,c.criterion,c.requirement_type,c.min_proficiency,
   ss.proficiency_level,ss.years_of_experience,cc.semester,cc.grade,
   CASE WHEN c.kind='skill' THEN COALESCE(ss.proficiency_level>=c.min_proficiency,false)
        WHEN c.kind='course' THEN cc.course_code IS NOT NULL END AS met
 FROM researchdb.student s CROSS JOIN researchdb.research_opening o
 JOIN researchdb.research_project p ON p.project_id=o.project_id
 LEFT JOIN criteria c ON c.opening_id=o.opening_id
 LEFT JOIN researchdb.student_skill ss ON c.kind='skill' AND ss.student_pid=s.student_pid AND ss.skill_name=c.criterion
 LEFT JOIN researchdb.courses_completed cc ON c.kind='course' AND cc.student_pid=s.student_pid AND cc.course_code=c.criterion
), coverage AS (
 SELECT student_pid,name,opening_id,opening_title,hours_fit,available,
   count(criterion) AS total_criteria,
   count(*) FILTER (WHERE requirement_type='Required' AND NOT met) AS missing_required,
   ARRAY_AGG(criterion ORDER BY kind,criterion)
     FILTER (WHERE requirement_type='Required' AND NOT met) AS missing_required_items,
   ARRAY_AGG(criterion ORDER BY kind,criterion)
     FILTER (WHERE requirement_type='Preferred' AND NOT met) AS missing_preferred_items,
   jsonb_agg(jsonb_build_object(
     'kind',kind,'criterion',criterion,'type',requirement_type,'met',met,
     'minimum',min_proficiency,'proficiency',proficiency_level,'experience',years_of_experience,
     'semester',semester,'grade',grade
   ) ORDER BY kind,criterion) FILTER (WHERE criterion IS NOT NULL) AS qualifications,
   sum(CASE WHEN met THEN CASE WHEN requirement_type='Required' THEN 2 ELSE 1 END ELSE 0 END) AS earned,
   sum(CASE WHEN criterion IS NULL THEN 0 WHEN requirement_type='Required' THEN 2 ELSE 1 END) AS possible
 FROM assessed
 GROUP BY student_pid,name,opening_id,opening_title,hours_fit,available
)
SELECT student_pid,name,opening_id,opening_title,
 missing_required=0 AND hours_fit AS eligible,
 missing_required,hours_fit,total_criteria,
 COALESCE(missing_required_items,ARRAY[]::text[]) AS missing_required_items,
 COALESCE(missing_preferred_items,ARRAY[]::text[]) AS missing_preferred_items,
 CASE WHEN possible=0 THEN NULL ELSE round(100.0*earned/possible,1) END match_percent,
 available, COALESCE(qualifications,'[]'::jsonb) AS qualifications
FROM coverage
WHERE include_unavailable OR available;
$$;
