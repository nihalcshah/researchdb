// Disposable PostgreSQL session with the same schema, seed, and matching SQL as verify.mjs.
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';

const read = name => readFileSync(new URL(`../${name}`, import.meta.url), 'utf8');

export const db = new PGlite();
await db.exec(read('schema.sql'));
await db.exec(read('seed.sql'));
await db.exec(read('matching.sql'));

export async function query(sql, params = []) {
  return (await db.query(sql, params)).rows;
}

export function professorMatches(professorId) {
  return query(`
    SELECT m.student_pid, m.name, m.eligible, m.match_percent
    FROM pg_temp.qualification_matches(CURRENT_DATE) m
    JOIN researchdb.research_opening o USING (opening_id)
    JOIN researchdb.project_lead l USING (project_id)
    WHERE l.professor_id = $1
    ORDER BY m.match_percent DESC NULLS LAST, m.opening_id, m.student_pid`, [professorId]);
}

// Keep the score and the opening details in the same database snapshot.
export function studentMatches(studentId) {
  return query(`
    SELECT m.*, o.application_deadline, o.hours_per_week, o.work_mode,
      p.project_title, l.name AS lab_name, l.department_name,
      ARRAY(SELECT area_name FROM researchdb.project_research_area WHERE project_id = p.project_id) AS areas
    FROM pg_temp.qualification_matches(CURRENT_DATE) m
    JOIN researchdb.research_opening o ON o.opening_id = m.opening_id
    JOIN researchdb.research_project p ON p.project_id = o.project_id
    JOIN researchdb.research_lab l ON l.lab_id = p.lab_id
    WHERE m.student_pid = $1
    ORDER BY m.opening_id`, [studentId]);
}

export function applicantReview(professorId, openingId) {
  return query(`
    SELECT a.application_id, o.opening_title, a.status, a.applied_at, a.statement_of_interest,
      s.name, s.academic_year,
      (SELECT string_agg(major, ', ' ORDER BY major) FROM researchdb.student_major
        WHERE student_pid = a.student_pid) AS majors,
      m.match_percent, m.eligible, m.hours_fit, m.missing_required_items, m.missing_preferred_items
    FROM researchdb.application a
    JOIN researchdb.student s USING (student_pid)
    JOIN researchdb.research_opening o USING (opening_id)
    JOIN researchdb.project_lead l ON l.project_id = o.project_id
    JOIN pg_temp.qualification_matches(CURRENT_DATE, include_unavailable => true) m
      ON m.student_pid = a.student_pid AND m.opening_id = a.opening_id
    WHERE l.professor_id = $1 AND ($2::bigint IS NULL OR a.opening_id = $2)
    ORDER BY a.application_id`, [professorId, openingId]);
}
